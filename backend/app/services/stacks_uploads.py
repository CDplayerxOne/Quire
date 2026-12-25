"""Issue a bounded S3 form for staging a PDF. This does not ingest a source."""

import uuid
from functools import lru_cache

import boto3
from botocore.client import BaseClient
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from ..config import AWS_REGION, BUCKET_NAME
from ..schemas.stacks import StacksUploadTicket

MAX_PDF_BYTES = 20 * 1024 * 1024
TICKET_TTL_SECONDS = 300
PDF_CONTENT_TYPE = "application/pdf"


class UploadSigningError(Exception):
    pass


@lru_cache(maxsize=1)
def pdf_s3_client() -> BaseClient:
    # Some regions otherwise default a presigned POST to legacy Signature V2.
    return boto3.client("s3", region_name=AWS_REGION, config=Config(signature_version="s3v4"))


def staging_key(workspace_id: uuid.UUID, upload_id: uuid.UUID) -> str:
    return f"stacks-staging/{workspace_id}/{upload_id}.pdf"


def pdf_upload_ticket(workspace_id: uuid.UUID) -> StacksUploadTicket:
    upload_id = uuid.uuid4()
    key = staging_key(workspace_id, upload_id)
    try:
        form = pdf_s3_client().generate_presigned_post(
            Bucket=BUCKET_NAME,
            Key=key,
            Fields={"Content-Type": PDF_CONTENT_TYPE},
            Conditions=[
                {"Content-Type": PDF_CONTENT_TYPE},
                ["content-length-range", 1, MAX_PDF_BYTES],
            ],
            ExpiresIn=TICKET_TTL_SECONDS,
        )
    except (BotoCoreError, ClientError) as error:
        raise UploadSigningError from error
    return StacksUploadTicket(
        upload_id=upload_id,
        url=form["url"],
        fields=form["fields"],
        expires_in_seconds=TICKET_TTL_SECONDS,
        max_bytes=MAX_PDF_BYTES,
    )
