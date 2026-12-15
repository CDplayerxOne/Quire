"""Creating, reading, replacing and deleting docs. Access checks are the caller's."""

from typing import Any

from sqlalchemy import func, update
from sqlmodel import Session, col, select

from ..db.models import Doc, Workspace
from ..schemas.docs import Block, DocCreate, DocRead, DocSummary, DocUpdate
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


def update_doc(session: Session, doc: Doc, workspace: Workspace, body: DocUpdate) -> DocRead:
    values: dict[str, Any] = {"revision": Doc.revision + 1, "updated_at": func.now()}
    if body.title is not None:
        values["title"] = body.title
    if body.blocks is not None:
        values["blocks"] = _blocks_json(body.blocks)

    # One conditional UPDATE, so two clients that both sent revision N can't
    # both succeed: the second finds the row at N + 1 and changes nothing.
    # Without a revision the client accepts last-write-wins, so don't compare.
    doc_id = doc.id
    statement = update(Doc).where(col(Doc.id) == doc_id)
    if body.revision is not None:
        statement = statement.where(col(Doc.revision) == body.revision)
    changed = session.execute(statement.values(**values).returning(col(Doc.id))).first()
    if changed is None:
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
