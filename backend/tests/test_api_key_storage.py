"""Saved API keys in Postgres: encrypted at rest, one per user and provider."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from cryptography.fernet import Fernet
from sqlalchemy import Engine, text
from sqlmodel import Session, SQLModel, delete

from app.db.migration_filters import include_object
from app.db.models import User, UserApiKey
from app.services.api_keys import (
    ANTHROPIC,
    KeyBox,
    KeyNotSavedError,
    UndecryptableKeyError,
    delete_key,
    key_status,
    load_key,
    rotate_all,
    save_key,
)

pytestmark = pytest.mark.integration

FIRST_KEY = "sk-ant-api03-first-key-not-real-0123456789AbCd"
SECOND_KEY = "sk-ant-api03-second-key-not-real-9876543210WxYz"


@pytest.fixture
def box() -> KeyBox:
    return KeyBox([Fernet.generate_key()])


@pytest.fixture
def user_id(db_engine: Engine) -> Iterator[int]:
    """A fresh user; deleting it afterwards also removes its keys (ON DELETE CASCADE)."""
    tag = uuid.uuid4().hex[:12]
    with Session(db_engine) as session:
        user = User(email=f"keys-{tag}@example.com", auth_user_id=f"ba-keys-{tag}")
        session.add(user)
        session.commit()
        assert user.id is not None
        user_id = user.id
    yield user_id
    with Session(db_engine) as session:
        session.exec(delete(User).where(User.id == user_id))  # type: ignore[arg-type]
        session.commit()


def raw_rows(engine: Engine, user_id: int) -> list[dict[str, Any]]:
    with engine.connect() as connection:
        result = connection.execute(
            text("SELECT * FROM user_api_key WHERE user_id = :user_id"), {"user_id": user_id}
        )
        return [dict(row._mapping) for row in result]


def test_saved_key_is_encrypted_and_reads_back(
    db_engine: Engine, box: KeyBox, user_id: int
) -> None:
    with Session(db_engine) as session:
        save_key(session, box, user_id, ANTHROPIC, FIRST_KEY)

    [row] = raw_rows(db_engine, user_id)
    assert row["provider"] == "anthropic"
    assert row["last_four"] == "AbCd"
    assert FIRST_KEY not in str(row)
    assert row["created_at"].tzinfo is not None
    with Session(db_engine) as session:
        assert load_key(session, box, user_id, ANTHROPIC) == FIRST_KEY
        status = key_status(session, user_id, ANTHROPIC)
    assert status.saved is True
    assert status.last_four == "AbCd"
    assert status.updated_at == row["updated_at"]


def test_saving_again_replaces_the_key(db_engine: Engine, box: KeyBox, user_id: int) -> None:
    with Session(db_engine) as session:
        save_key(session, box, user_id, ANTHROPIC, FIRST_KEY)
    [first] = raw_rows(db_engine, user_id)

    with Session(db_engine) as session:
        save_key(session, box, user_id, ANTHROPIC, SECOND_KEY)

    [second] = raw_rows(db_engine, user_id)
    assert second["id"] == first["id"]
    assert second["created_at"] == first["created_at"]
    assert second["updated_at"] >= first["updated_at"]
    assert second["last_four"] == "WxYz"
    with Session(db_engine) as session:
        assert load_key(session, box, user_id, ANTHROPIC) == SECOND_KEY


def test_missing_key(db_engine: Engine, box: KeyBox, user_id: int) -> None:
    with Session(db_engine) as session:
        status = key_status(session, user_id, ANTHROPIC)
        assert (status.saved, status.last_four, status.updated_at) == (False, None, None)
        with pytest.raises(KeyNotSavedError):
            load_key(session, box, user_id, ANTHROPIC)


def test_delete_is_idempotent(db_engine: Engine, box: KeyBox, user_id: int) -> None:
    with Session(db_engine) as session:
        save_key(session, box, user_id, ANTHROPIC, FIRST_KEY)
        delete_key(session, user_id, ANTHROPIC)
        delete_key(session, user_id, ANTHROPIC)

    assert raw_rows(db_engine, user_id) == []


def test_key_saved_under_a_dropped_encryption_key_cannot_be_read(
    db_engine: Engine, box: KeyBox, user_id: int
) -> None:
    with Session(db_engine) as session:
        save_key(session, box, user_id, ANTHROPIC, FIRST_KEY)
        with pytest.raises(UndecryptableKeyError):
            load_key(session, KeyBox([Fernet.generate_key()]), user_id, ANTHROPIC)


def test_rotate_all_moves_keys_to_the_newest_encryption_key(
    db_engine: Engine, user_id: int
) -> None:
    old, new = Fernet.generate_key(), Fernet.generate_key()
    with Session(db_engine) as session:
        save_key(session, KeyBox([old]), user_id, ANTHROPIC, FIRST_KEY)

    with Session(db_engine) as session:
        result = rotate_all(session, KeyBox([new, old]))

    assert result.rotated >= 1
    with Session(db_engine) as session:
        assert load_key(session, KeyBox([new]), user_id, ANTHROPIC) == FIRST_KEY


def test_rotate_all_reports_rows_it_cannot_read(db_engine: Engine, user_id: int) -> None:
    with Session(db_engine) as session:
        save_key(session, KeyBox([Fernet.generate_key()]), user_id, ANTHROPIC, FIRST_KEY)
    [row] = raw_rows(db_engine, user_id)

    with Session(db_engine) as session:
        result = rotate_all(session, KeyBox([Fernet.generate_key()]))

    assert row["id"] in result.unreadable
    assert raw_rows(db_engine, user_id)[0]["ciphertext"] == row["ciphertext"]


def test_deleting_the_user_deletes_its_keys(db_engine: Engine, box: KeyBox) -> None:
    with Session(db_engine) as session:
        user = User(email=f"cascade-{uuid.uuid4().hex[:12]}@example.com")
        session.add(user)
        session.commit()
        assert user.id is not None
        user_id = user.id
        save_key(session, box, user_id, ANTHROPIC, FIRST_KEY)

    with Session(db_engine) as session:
        session.exec(delete(User).where(User.id == user_id))  # type: ignore[arg-type]
        session.commit()

    assert raw_rows(db_engine, user_id) == []


def test_user_api_key_table_matches_the_model(db_engine: Engine) -> None:
    def only_user_api_key(obj: Any, name: str | None, type_: str, *args: Any) -> bool:
        table = name if type_ == "table" else getattr(getattr(obj, "table", None), "name", None)
        return table == UserApiKey.__tablename__ and include_object(obj, name, type_, *args)

    with db_engine.connect() as connection:
        context = MigrationContext.configure(
            connection, opts={"include_object": only_user_api_key, "compare_type": True}
        )
        diffs = compare_metadata(context, SQLModel.metadata)

    assert diffs == []
