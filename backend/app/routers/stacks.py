"""Sources in a workspace's Stacks (SPEC §2). Logic lives in app/services/stacks.py."""

import uuid
from typing import Annotated

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status

# Absolute, so it stays clear of the relative imports below that other branches edit.
from app.services.stacks_index import get_embedding_transport, index_source

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..db.models import StacksSource, Workspace
from ..schemas.stacks import (
    CompletePdfUpload,
    StacksSourceCreate,
    StacksSourceRead,
    StacksSourceSummary,
    StacksSourceUpdate,
    StacksUploadRequest,
    StacksUploadTicket,
)
from ..services import stacks, stacks_import, stacks_uploads
from ..services.pdf_extract import InvalidPdf
from ..services.workspace_access import (
    StacksSourceNotFoundError,
    WorkspaceNotFoundError,
    owned_stacks_source,
    owned_workspace,
)

router = APIRouter(tags=["stacks"])

UserId = Annotated[int, Depends(get_current_user_id)]
EmbeddingTransport = Annotated[httpx.BaseTransport | None, Depends(get_embedding_transport)]


def _workspace(session: SessionDep, user_id: int, workspace_id: uuid.UUID) -> Workspace:
    try:
        return owned_workspace(session, user_id, workspace_id)
    except WorkspaceNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found") from error


def _source(
    session: SessionDep, user_id: int, source_id: uuid.UUID, *, for_update: bool
) -> tuple[StacksSource, Workspace]:
    try:
        return owned_stacks_source(session, user_id, source_id, for_update=for_update)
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
    workspace_id: uuid.UUID,
    body: StacksSourceCreate,
    session: SessionDep,
    user_id: UserId,
    background_tasks: BackgroundTasks,
    transport: EmbeddingTransport,
) -> StacksSourceRead:
    created = stacks.add_source(session, _workspace(session, user_id, workspace_id), body)
    background_tasks.add_task(index_source, stacks.internal_id(session, created.id), transport)
    return created


@router.get("/stacks/{source_id}", response_model=StacksSourceRead)
def get_source(source_id: uuid.UUID, session: SessionDep, user_id: UserId) -> StacksSourceRead:
    return stacks.read_source(session, *_source(session, user_id, source_id, for_update=False))


@router.patch("/stacks/{source_id}", response_model=StacksSourceRead)
def update_source(
    source_id: uuid.UUID,
    body: StacksSourceUpdate,
    session: SessionDep,
    user_id: UserId,
    background_tasks: BackgroundTasks,
    transport: EmbeddingTransport,
) -> StacksSourceRead:
    source, workspace = _source(session, user_id, source_id, for_update=True)
    assert source.id is not None
    # Only new text needs indexing; a title change mustn't start a second task.
    before = source.content_hash
    updated = stacks.update_source(session, source, workspace, body)
    if updated.content_hash != before:
        background_tasks.add_task(index_source, source.id, transport)
    return updated


@router.delete("/stacks/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_source(source_id: uuid.UUID, session: SessionDep, user_id: UserId) -> Response:
    source, _ = _source(session, user_id, source_id, for_update=True)
    stacks.delete_source(session, source)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/stacks/{source_id}/index",
    response_model=StacksSourceRead,
    status_code=status.HTTP_202_ACCEPTED,
)
def index_again(
    source_id: uuid.UUID,
    session: SessionDep,
    user_id: UserId,
    background_tasks: BackgroundTasks,
    transport: EmbeddingTransport,
) -> StacksSourceRead:
    """Embed whatever chunks still lack a current vector, in the background."""
    source, workspace = _source(session, user_id, source_id, for_update=True)
    assert source.id is not None
    result = stacks.mark_pending(session, source, workspace)
    background_tasks.add_task(index_source, source.id, transport)
    return result


@router.post("/workspaces/{workspace_id}/stacks/uploads", response_model=StacksUploadTicket)
def start_upload(
    workspace_id: uuid.UUID,
    body: StacksUploadRequest,
    session: SessionDep,
    user_id: UserId,
    response: Response,
) -> StacksUploadTicket:
    """Get a temporary S3 POST form; uploading does not create a source yet."""
    _workspace(session, user_id, workspace_id)
    response.headers["Cache-Control"] = "no-store"
    try:
        return stacks_uploads.pdf_upload_ticket(workspace_id)
    except stacks_uploads.UploadSigningError as error:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Upload signing unavailable"
        ) from error


@router.post(
    "/workspaces/{workspace_id}/stacks/uploads/{upload_id}/complete",
    response_model=StacksSourceRead,
    status_code=201,
    responses={200: {"model": StacksSourceRead}},
)
def complete_upload(
    workspace_id: uuid.UUID,
    upload_id: uuid.UUID,
    body: CompletePdfUpload,
    session: SessionDep,
    user_id: UserId,
    response: Response,
    background_tasks: BackgroundTasks,
    transport: EmbeddingTransport,
) -> StacksSourceRead:
    workspace = _workspace(session, user_id, workspace_id)
    try:
        source, created = stacks_import.complete(session, workspace, upload_id, body.title)
    except WorkspaceNotFoundError as error:
        raise HTTPException(404, "Workspace not found") from error
    except stacks_import.StagedPdfMissing as error:
        raise HTTPException(404, "Staged PDF not found") from error
    except InvalidPdf as error:
        raise HTTPException(
            422, "Cannot import this PDF. Try a smaller PDF with readable text."
        ) from error
    except stacks_import.ImportUnavailable as error:
        raise HTTPException(503, "PDF import unavailable. Try again later.") from error
    # A retry that finds the existing source starts no second task; Index again covers it.
    # A retry also still holds complete()'s share lock on the row until this request's
    # session closes, after background tasks run, so a task here would wait on it forever.
    if created:
        background_tasks.add_task(index_source, stacks.internal_id(session, source.id), transport)
    response.status_code = 201 if created else 200
    return source
