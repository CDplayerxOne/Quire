"""Docs made of blocks (SPEC §2). Logic lives in app/services/docs.py."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..db.models import Doc, Workspace
from ..schemas.docs import DocCreate, DocRead, DocSummary, DocUpdate, DocVersionRead
from ..services import docs
from ..services.workspace_access import (
    DocNotFoundError,
    WorkspaceNotFoundError,
    owned_doc,
    owned_workspace,
)

router = APIRouter(tags=["docs"])

UserId = Annotated[int, Depends(get_current_user_id)]

STALE_DETAIL = "This doc changed since you opened it. Reload to see the latest version."


def _workspace(session: SessionDep, user_id: int, workspace_id: uuid.UUID) -> Workspace:
    try:
        return owned_workspace(session, user_id, workspace_id)
    except WorkspaceNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found") from error


def _doc(session: SessionDep, user_id: int, doc_id: uuid.UUID) -> tuple[Doc, Workspace]:
    try:
        return owned_doc(session, user_id, doc_id)
    except DocNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Doc not found") from error


@router.get("/workspaces/{workspace_id}/docs", response_model=list[DocSummary])
def list_docs(workspace_id: uuid.UUID, session: SessionDep, user_id: UserId) -> list[DocSummary]:
    return docs.list_docs(session, _workspace(session, user_id, workspace_id))


@router.post(
    "/workspaces/{workspace_id}/docs",
    response_model=DocRead,
    status_code=status.HTTP_201_CREATED,
)
def create_doc(
    workspace_id: uuid.UUID, body: DocCreate, session: SessionDep, user_id: UserId
) -> DocRead:
    return docs.create_doc(session, _workspace(session, user_id, workspace_id), body)


@router.get("/docs/{doc_id}", response_model=DocRead)
def get_doc(doc_id: uuid.UUID, session: SessionDep, user_id: UserId) -> DocRead:
    return docs.read_doc(*_doc(session, user_id, doc_id))


@router.patch("/docs/{doc_id}", response_model=DocRead)
def update_doc(doc_id: uuid.UUID, body: DocUpdate, session: SessionDep, user_id: UserId) -> DocRead:
    doc, workspace = _doc(session, user_id, doc_id)
    try:
        return docs.update_doc(session, doc, workspace, body)
    except docs.StaleRevisionError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, STALE_DETAIL) from error
    except DocNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Doc not found") from error


@router.get("/docs/{doc_id}/history", response_model=list[DocVersionRead])
def get_history(doc_id: uuid.UUID, session: SessionDep, user_id: UserId) -> list[DocVersionRead]:
    doc, _ = _doc(session, user_id, doc_id)
    return docs.history(session, doc)


@router.delete("/docs/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_doc(doc_id: uuid.UUID, session: SessionDep, user_id: UserId) -> Response:
    doc, _ = _doc(session, user_id, doc_id)
    docs.delete_doc(session, doc)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
