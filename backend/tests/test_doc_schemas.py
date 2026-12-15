"""What a doc's blocks may hold, checked at the API boundary (no database)."""

import uuid
from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.docs import (
    MAX_BLOCKS,
    MAX_MARKDOWN,
    DocCreate,
    DocUpdate,
    ImageBlock,
    TextBlock,
    WidgetBlock,
)


def create(**fields: Any) -> DocCreate:
    return DocCreate.model_validate({"title": "Notes", **fields})


def test_each_block_type_round_trips() -> None:
    blocks = [
        {"id": str(uuid.uuid4()), "type": "text", "markdown": "# Hello\n\nSome *text*."},
        {
            "id": str(uuid.uuid4()),
            "type": "image",
            "src": "https://example.com/a.png",
            "alt": "A chart",
        },
        {
            "id": str(uuid.uuid4()),
            "type": "widget",
            "widget": "checklist",
            "props": {"items": ["a", "b"], "done": [True, False], "n": 2, "x": None},
        },
    ]

    doc = create(blocks=blocks)

    assert [type(block) for block in doc.blocks] == [TextBlock, ImageBlock, WidgetBlock]
    assert doc.model_dump(mode="json")["blocks"] == blocks


def test_a_block_without_an_id_gets_one() -> None:
    doc = create(blocks=[{"type": "text", "markdown": "a"}, {"type": "text", "markdown": "b"}])

    first, second = doc.blocks
    assert isinstance(first.id, uuid.UUID)
    assert first.id != second.id


def test_defaults() -> None:
    doc = create(
        blocks=[
            {"type": "image", "src": "https://example.com/a.png"},
            {"type": "widget", "widget": "quiz"},
        ]
    )

    image, widget = doc.blocks
    assert isinstance(image, ImageBlock) and image.alt == ""
    assert isinstance(widget, WidgetBlock) and widget.props == {}
    assert create().blocks == []


def test_title_is_stripped() -> None:
    assert create(title="  Notes  ").title == "Notes"


@pytest.mark.parametrize("title", ["", "   ", "x" * 201])
def test_title_must_be_1_to_200_characters(title: str) -> None:
    with pytest.raises(ValidationError):
        create(title=title)


@pytest.mark.parametrize(
    "block",
    [
        {"type": "table", "rows": []},
        {"markdown": "no type"},
        {"type": "text", "markdown": "a", "colour": "red"},
        {"type": "image", "src": "https://example.com/a.png", "width": 10},
        {"type": "widget", "widget": "quiz", "html": "<script></script>"},
    ],
    ids=["unknown-type", "missing-type", "extra-text", "extra-image", "extra-widget"],
)
def test_unknown_types_and_extra_fields_are_rejected(block: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        create(blocks=[block])


def test_extra_doc_fields_are_rejected() -> None:
    with pytest.raises(ValidationError):
        create(owner="someone")
    with pytest.raises(ValidationError):
        DocUpdate.model_validate({"title": "x", "workspace_id": 1})


def test_block_ids_are_unique_within_a_doc() -> None:
    same = str(uuid.uuid4())
    with pytest.raises(ValidationError, match="Each block needs its own id"):
        create(
            blocks=[
                {"id": same, "type": "text", "markdown": "a"},
                {"id": same, "type": "image", "src": "https://example.com/a.png"},
            ]
        )


def test_markdown_length_is_limited() -> None:
    assert create(blocks=[{"type": "text", "markdown": "x" * MAX_MARKDOWN}])
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "text", "markdown": "x" * (MAX_MARKDOWN + 1)}])


def test_block_count_is_limited() -> None:
    assert len(create(blocks=[{"type": "text"}] * MAX_BLOCKS).blocks) == MAX_BLOCKS
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "text"}] * (MAX_BLOCKS + 1))


@pytest.mark.parametrize(
    "src",
    ["http://example.com/a.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "/a.png", ""],
)
def test_image_src_must_be_https(src: str) -> None:
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "image", "src": src}])


@pytest.mark.parametrize("widget", ["Quiz", "1quiz", "quiz_box", "-quiz", "quiz box", "", "a" * 65])
def test_widget_slug_is_lowercase_letters_digits_and_hyphens(widget: str) -> None:
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "widget", "widget": widget}])


def test_widget_slug_accepts_hyphens_and_digits() -> None:
    [block] = create(blocks=[{"type": "widget", "widget": "bar-chart-2"}]).blocks
    assert isinstance(block, WidgetBlock) and block.widget == "bar-chart-2"


def test_update_takes_title_blocks_and_revision() -> None:
    update = DocUpdate.model_validate({"title": " New ", "blocks": [], "revision": 3})

    assert update.title == "New"
    assert update.blocks == []
    assert update.revision == 3


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"revision": 2},
        {"title": None},
        {"blocks": None},
        {"title": "  "},
        {"title": "x", "revision": 0},
    ],
    ids=["empty", "revision-only", "null-title", "null-blocks", "blank-title", "revision-0"],
)
def test_update_must_change_something_valid(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        DocUpdate.model_validate(body)


NUL = "\x00"


@pytest.mark.parametrize(
    "fields",
    [
        {"title": f"No{NUL}tes"},
        {"blocks": [{"type": "text", "markdown": f"a{NUL}b"}]},
        {"blocks": [{"type": "image", "src": "https://example.com/a.png", "alt": NUL}]},
        {"blocks": [{"type": "widget", "widget": "quiz", "props": {"q": f"why{NUL}"}}]},
        {"blocks": [{"type": "widget", "widget": "quiz", "props": {f"k{NUL}": 1}}]},
        {"blocks": [{"type": "widget", "widget": "quiz", "props": {"a": [{"b": [NUL]}]}}]},
    ],
    ids=["title", "markdown", "alt", "props-value", "props-key", "props-nested"],
)
def test_nul_characters_are_rejected(fields: dict[str, Any]) -> None:
    # Postgres can't store U+0000 in text or JSONB, so it must fail here, not there.
    with pytest.raises(ValidationError, match="NUL"):
        create(**fields)


@pytest.mark.parametrize("number", [float("nan"), float("inf"), float("-inf")])
def test_widget_props_numbers_must_be_finite(number: float) -> None:
    # JSON has no NaN or Infinity, so JSONB can't store them.
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "widget", "widget": "chart", "props": {"values": [1, number]}}])


def test_image_src_length_is_limited() -> None:
    assert create(blocks=[{"type": "image", "src": "https://example.com/" + "a" * 2000}])
    with pytest.raises(ValidationError):
        create(blocks=[{"type": "image", "src": "https://example.com/" + "a" * 2100}])
