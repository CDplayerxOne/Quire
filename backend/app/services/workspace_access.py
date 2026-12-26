"""Who may use a workspace, its docs, its Stacks sources and its Compose sessions and changes.

Today only a workspace's owner may. Whether there will be workspace roles or
per-doc sharing is still open (SPEC §10), so every new route checks access
here and that answer changes in one place.

Anything the user can't use is reported as not found, so ids of other people's
workspaces, docs and sources can't be probed. (The older workspace routes in
routers/workspaces.py still answer 403.)
"""

import uuid

from sqlmodel import Session, select

from ..db.models import ComposeSession, Doc, ProposedChange, StacksSource, Workspace


class WorkspaceNotFoundError(Exception):
    pass


class DocNotFoundError(Exception):
    pass


class StacksSourceNotFoundError(Exception):
    pass


class ComposeSessionNotFoundError(Exception):
    pass


class ProposedChangeNotFoundError(Exception):
    pass


def owned_workspace(session: Session, user_id: int, workspace_id: uuid.UUID) -> Workspace:
    workspace = session.exec(
        select(Workspace).where(Workspace.public_id == workspace_id, Workspace.user_id == user_id)
    ).first()
    if workspace is None:
        raise WorkspaceNotFoundError
    return workspace


def owned_doc(session: Session, user_id: int, doc_id: uuid.UUID) -> tuple[Doc, Workspace]:
    row = session.exec(
        select(Doc, Workspace)
        .join(Workspace, Workspace.id == Doc.workspace_id)  # type: ignore[arg-type]
        .where(Doc.public_id == doc_id, Workspace.user_id == user_id)
    ).first()
    if row is None:
        raise DocNotFoundError
    return row


def owned_stacks_source(
    session: Session, user_id: int, source_id: uuid.UUID, *, for_update: bool
) -> tuple[StacksSource, Workspace]:
    row = session.exec(
        select(StacksSource, Workspace)
        .join(Workspace, Workspace.id == StacksSource.workspace_id)  # type: ignore[arg-type]
        .where(StacksSource.public_id == source_id, Workspace.user_id == user_id)
        # Coordinate readers and writers on this source, not the whole workspace.
        .with_for_update(read=not for_update, of=StacksSource)
    ).first()
    if row is None:
        raise StacksSourceNotFoundError
    return row


def owned_compose_session(session: Session, user_id: int, session_id: uuid.UUID) -> ComposeSession:
    compose_session = session.exec(
        select(ComposeSession)
        .join(Workspace, Workspace.id == ComposeSession.workspace_id)  # type: ignore[arg-type]
        .where(ComposeSession.public_id == session_id, Workspace.user_id == user_id)
    ).first()
    if compose_session is None:
        raise ComposeSessionNotFoundError
    return compose_session


def owned_proposed_change(
    session: Session, user_id: int, change_id: uuid.UUID, *, for_update: bool
) -> tuple[ProposedChange, Doc, Workspace]:
    statement = (
        select(ProposedChange, Doc, Workspace)
        .join(Doc, Doc.id == ProposedChange.doc_id)  # type: ignore[arg-type]
        .join(Workspace, Workspace.id == Doc.workspace_id)  # type: ignore[arg-type]
        .where(ProposedChange.public_id == change_id, Workspace.user_id == user_id)
    )
    if for_update:
        # Only the change: deciding it twice at once must wait, but readers of
        # the doc mustn't. The doc's revision check guards the doc itself.
        statement = statement.with_for_update(of=ProposedChange)
    row = session.exec(statement).first()
    if row is None:
        raise ProposedChangeNotFoundError
    return row
