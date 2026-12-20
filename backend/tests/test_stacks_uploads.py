"""Check the real boto3-generated PDF upload form offline, using test-only credentials."""

import base64
import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import boto3
import pytest

from app.services import stacks_uploads


@pytest.fixture
def test_credentials(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    session = boto3.Session(
        region_name="us-east-1",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    )
    monkeypatch.setattr(boto3, "DEFAULT_SESSION", session)
    monkeypatch.setattr(stacks_uploads, "AWS_REGION", "us-east-1")
    stacks_uploads.pdf_s3_client.cache_clear()
    yield
    stacks_uploads.pdf_s3_client.cache_clear()


def test_signed_form_only_accepts_the_staged_pdf(
    test_credentials: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stacks_uploads, "BUCKET_NAME", "quire-fixture")
    workspace = uuid.uuid4()
    before = datetime.now(UTC).timestamp()
    ticket = stacks_uploads.pdf_upload_ticket(workspace)
    after = datetime.now(UTC).timestamp()
    key = f"stacks-staging/{workspace}/{ticket.upload_id}.pdf"
    assert ticket.fields["x-amz-algorithm"] == "AWS4-HMAC-SHA256"
    assert ticket.fields["key"] == key
    assert ticket.fields["Content-Type"] == "application/pdf"
    policy = json.loads(base64.b64decode(ticket.fields["policy"]))
    assert {"bucket": "quire-fixture"} in policy["conditions"]
    assert {"key": key} in policy["conditions"]
    assert {"Content-Type": "application/pdf"} in policy["conditions"]
    assert ["content-length-range", 1, 20 * 1024 * 1024] in policy["conditions"]
    expiry = datetime.fromisoformat(policy["expiration"]).timestamp()
    assert before + 299 <= expiry <= after + 300
    assert ticket.max_bytes == 20 * 1024 * 1024 and ticket.expires_in_seconds == 300
    assert stacks_uploads.pdf_upload_ticket(workspace).upload_id != ticket.upload_id
