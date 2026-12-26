"""Convert the staged bytes into a canonical source once, without changing S3."""

import hashlib
import uuid
from contextlib import closing
from threading import BoundedSemaphore

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import text
from sqlmodel import Session, select

from ..config import BUCKET_NAME
from ..db.models import StacksSource, Workspace
from ..schemas.stacks import SourceText, StacksSourceRead
from . import stacks, stacks_uploads
from .pdf_extract import InvalidPdf, ParserUnavailable, extract_pdf_text
from .workspace_access import WorkspaceNotFoundError

# Bound aggregate memory per API process, not just per document.
_import_slots = BoundedSemaphore(2)
_normalized_text = TypeAdapter(SourceText)


class StagedPdfMissing(Exception):
    pass


class ImportUnavailable(Exception):
    pass


def _snapshot(workspace_id: uuid.UUID, upload_id: uuid.UUID) -> bytes:
    try:
        obj = stacks_uploads.pdf_s3_client().get_object(
            Bucket=BUCKET_NAME, Key=stacks_uploads.staging_key(workspace_id, upload_id)
        )
        with closing(obj["Body"]) as stream:
            length = obj["ContentLength"]
            if not 1 <= length <= stacks_uploads.MAX_PDF_BYTES:
                raise InvalidPdf
            data = stream.read(length + 1)
            if len(data) != length:
                raise ImportUnavailable
            return data
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound"):
            raise StagedPdfMissing from exc
        raise ImportUnavailable from exc
    except (BotoCoreError, OSError) as exc:
        raise ImportUnavailable from exc


def complete(
    session: Session, workspace: Workspace, upload_id: uuid.UUID, title: str
) -> tuple[StacksSourceRead, bool]:
    workspace_id, owner_id = workspace.public_id, workspace.user_id
    source_id = uuid.uuid5(workspace_id, upload_id.hex)
    find = (
        select(StacksSource)
        .where(StacksSource.public_id == source_id, StacksSource.workspace_id == workspace.id)
        .with_for_update(read=True)
    )
    if (existing := session.exec(find).first()) is not None:
        return stacks.read_source(session, existing, workspace), False
    # Return the connection before doing network I/O or waiting on the parser.
    session.rollback()
    if not _import_slots.acquire(blocking=False):
        raise ImportUnavailable
    try:
        # A single GET is a snapshot even when the signed form is reused during import.
        data = _snapshot(workspace_id, upload_id)
        extracted = _normalized_text.validate_python(extract_pdf_text(data))
    except ValidationError as exc:
        raise InvalidPdf from exc
    except ParserUnavailable as exc:
        raise ImportUnavailable from exc
    finally:
        _import_slots.release()

    # The workspace may have vanished or changed owners during extraction.
    current = session.exec(
        select(Workspace)
        .where(
            Workspace.public_id == workspace_id,
            Workspace.user_id == owner_id,
        )
        .with_for_update(read=True)
    ).first()
    if current is None:
        raise WorkspaceNotFoundError
    workspace = current
    # Serialise only publication, not S3 or parsing, across all API workers.
    lock_key = int.from_bytes(source_id.bytes[:8], "big", signed=True)
    session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_key})
    if (existing := session.exec(find).first()) is not None:
        return stacks.read_source(session, existing, workspace), False
    assert workspace.id is not None
    source = StacksSource(
        public_id=source_id,
        workspace_id=workspace.id,
        kind="pdf",
        title=title,
        text=extracted,
        content_hash=hashlib.sha256(extracted.encode()).hexdigest(),
    )
    return stacks.save_source(session, workspace, source), True
