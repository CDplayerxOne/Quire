"""Creating, reading, replacing and deleting docs, and reading their history.

Access checks are the caller's.
"""

from typing import Any

from sqlalchemy import func, update
from sqlmodel import Session, col, select

from ..db.models import Doc, DocVersion, Workspace
from ..schemas.docs import Block, DocCreate, DocRead, DocSummary, DocUpdate, DocVersionRead
from .workspace_access import DocNotFoundError


class StaleRevisionError(Exception):
    """The doc changed after the revision the client sent."""


def _blocks_json(blocks: list[Block]) -> list[dict[str, Any]]:
    # Always a new list, so SQLAlchemy sees the JSONB column change.
    return [block.model_dump(mode="json") for block in blocks]


def _read(doc: Doc, workspace: Workspace) -> DocRead:
    assert workspace.public_id is not None
    return DocRead.model_validate(
        {
            "id": doc.public_id,
            "workspace_id": workspace.public_id,
            "title": doc.title,
            "blocks": doc.blocks,
            "revision": doc.revision,
            "created_at": doc.created_at,
            "updated_at": doc.updated_at,
        }
    )


def list_docs(session: Session, workspace: Workspace) -> list[DocSummary]:
    docs = session.exec(
        select(Doc)
        .where(Doc.workspace_id == workspace.id)
        .order_by(col(Doc.updated_at).desc(), col(Doc.id).desc())
    ).all()
    return [
        DocSummary(
            id=doc.public_id,
            title=doc.title,
            revision=doc.revision,
            created_at=doc.created_at,  # type: ignore[arg-type]
            updated_at=doc.updated_at,  # type: ignore[arg-type]
        )
        for doc in docs
    ]


def create_doc(session: Session, workspace: Workspace, body: DocCreate) -> DocRead:
    assert workspace.id is not None
    doc = Doc(workspace_id=workspace.id, title=body.title, blocks=_blocks_json(body.blocks))
    session.add(doc)
    session.commit()
    session.refresh(doc)
    return _read(doc, workspace)


def read_doc(doc: Doc, workspace: Workspace) -> DocRead:
    return _read(doc, workspace)


def update_if_current(
    session: Session, doc_id: int, values: dict[str, Any], revision: int | None
) -> bool:
    """Write `values` to the doc and move it to the next revision, without committing.

    One conditional UPDATE, so two clients that both sent revision N can't
    both succeed: the second finds the row at N + 1 and changes nothing.
    With `revision` None the caller accepts last-write-wins, so don't compare.
    False means no row changed: the doc is gone or has moved on.
    """
    statement = update(Doc).where(col(Doc.id) == doc_id)
    if revision is not None:
        statement = statement.where(col(Doc.revision) == revision)
    statement = statement.values(**values, revision=Doc.revision + 1, updated_at=func.now())
    return session.execute(statement.returning(col(Doc.id))).first() is not None


def update_doc(session: Session, doc: Doc, workspace: Workspace, body: DocUpdate) -> DocRead:
    values: dict[str, Any] = {}
    if body.title is not None:
        values["title"] = body.title
    if body.blocks is not None:
        values["blocks"] = _blocks_json(body.blocks)

    doc_id = doc.id
    assert doc_id is not None
    if not update_if_current(session, doc_id, values, body.revision):
        session.rollback()
        # Either the doc was deleted after it was loaded, or it moved on.
        # (The rollback expired `doc`, so look the row up rather than touch it.)
        if session.exec(select(Doc.id).where(Doc.id == doc_id)).first() is None:
            raise DocNotFoundError
        raise StaleRevisionError
    session.commit()
    session.refresh(doc)
    return _read(doc, workspace)


def delete_doc(session: Session, doc: Doc) -> None:
    session.delete(doc)
    session.commit()


def history(session: Session, doc: Doc) -> list[DocVersionRead]:
    """The doc's history, newest first. Today it holds accepted Compose changes only."""
    versions = session.exec(
        select(DocVersion)
        .where(DocVersion.doc_id == doc.id)
        .order_by(col(DocVersion.revision).desc())
    ).all()
    return [
        DocVersionRead.model_validate(
            {
                "id": version.public_id,
                "revision": version.revision,
                "kind": version.kind,
                "prompt": version.prompt,
                "summary": version.summary,
                "created_at": version.created_at,
            }
        )
        for version in versions
    ]
