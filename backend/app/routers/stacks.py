"""Sources in a workspace's Stacks (SPEC §2). Logic lives in app/services/stacks.py."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..db.models import StacksSource, Workspace
from ..schemas.stacks import (
    StacksSourceCreate,
    StacksSourceRead,
    StacksSourceSummary,
    StacksSourceUpdate,
)
from ..services import stacks
from ..services.workspace_access import (
    StacksSourceNotFoundError,
    WorkspaceNotFoundError,
    owned_stacks_source,
    owned_workspace,
)

router = APIRouter(tags=["stacks"])

UserId = Annotated[int, Depends(get_current_user_id)]


def _workspace(session: SessionDep, user_id: int, workspace_id: uuid.UUID) -> Workspace:
    try:
        return owned_workspace(session, user_id, workspace_id)
    except WorkspaceNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found") from error


def _source(
    session: SessionDep, user_id: int, source_id: uuid.UUID
) -> tuple[StacksSource, Workspace]:
    try:
        return owned_stacks_source(session, user_id, source_id)
    except StacksSourceNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Source not found") from error


@router.get("/workspaces/{workspace_id}/stacks", response_model=list[StacksSourceSummary])
def list_sources(
    workspace_id: uuid.UUID, session: SessionDep, user_id: UserId
) -> list[StacksSourceSummary]:
    return stacks.list_sources(session, _workspace(session, user_id, workspace_id))


@router.post(
    "/workspaces/{workspace_id}/stacks",
    response_model=StacksSourceRead,
    status_code=status.HTTP_201_CREATED,
)
def add_source(
    workspace_id: uuid.UUID, body: StacksSourceCreate, session: SessionDep, user_id: UserId
) -> StacksSourceRead:
    return stacks.add_source(session, _workspace(session, user_id, workspace_id), body)


@router.get("/stacks/{source_id}", response_model=StacksSourceRead)
def get_source(source_id: uuid.UUID, session: SessionDep, user_id: UserId) -> StacksSourceRead:
    return stacks.read_source(session, *_source(session, user_id, source_id))


@router.patch("/stacks/{source_id}", response_model=StacksSourceRead)
def update_source(
    source_id: uuid.UUID, body: StacksSourceUpdate, session: SessionDep, user_id: UserId
) -> StacksSourceRead:
    source, workspace = _source(session, user_id, source_id)
    try:
        return stacks.update_source(session, source, workspace, body)
    except StacksSourceNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Source not found") from error


@router.delete("/stacks/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_source(source_id: uuid.UUID, session: SessionDep, user_id: UserId) -> Response:
    source, _ = _source(session, user_id, source_id)
    stacks.delete_source(session, source)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
