"""What a Stacks source may hold, checked at the API boundary (no database)."""

from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.stacks import MAX_SOURCE_TEXT, StacksSourceCreate, StacksSourceUpdate


def create(**fields: Any) -> StacksSourceCreate:
    return StacksSourceCreate.model_validate(
        {"kind": "text", "title": "Notes", "text": "Some text.", **fields}
    )


def test_create_accepts_a_text_source_and_normalizes_it() -> None:
    source = create(title="  Notes  ", text="Cafe\u0301\r\nline two\n\n  ")

    assert source.kind == "text"
    assert source.title == "Notes"
    assert source.text == "Café\nline two"


def test_text_may_be_as_long_as_the_limit() -> None:
    assert len(create(text="x" * MAX_SOURCE_TEXT).text) == MAX_SOURCE_TEXT


@pytest.mark.parametrize(
    "fields",
    [
        {"kind": "pdf"},
        {"kind": None},
        {"extra": "field"},
        {"text": "a\x00b"},
        {"title": "a\x00b"},
        {"text": ""},
        {"text": " \n\t\r\n "},
        {"text": "x" * (MAX_SOURCE_TEXT + 1)},
        {"title": ""},
        {"title": "   "},
        {"title": "x" * 201},
    ],
)
def test_create_refuses_bad_fields(fields: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        create(**fields)


@pytest.mark.parametrize("missing", ["kind", "title", "text"])
def test_create_needs_every_field(missing: str) -> None:
    body = {"kind": "text", "title": "Notes", "text": "Some text."}
    del body[missing]

    with pytest.raises(ValidationError):
        StacksSourceCreate.model_validate(body)


def test_update_takes_a_title_text_or_both() -> None:
    assert StacksSourceUpdate.model_validate({"title": " New "}).title == "New"
    assert StacksSourceUpdate.model_validate({"text": "a\r\nb "}).text == "a\nb"
    both = StacksSourceUpdate.model_validate({"title": "T", "text": "x"})
    assert (both.title, both.text) == ("T", "x")


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"title": None},
        {"text": None},
        {"title": "T", "text": None},
        {"text": "   "},
        {"kind": "text", "title": "T"},
    ],
)
def test_update_refuses_empty_null_and_unknown_fields(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        StacksSourceUpdate.model_validate(body)
