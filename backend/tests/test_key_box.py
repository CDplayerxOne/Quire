"""Saved API keys are encrypted with keys from API_KEY_ENCRYPTION_KEYS."""

import logging
from collections.abc import Iterator

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException

from app.services.api_keys import (
    EncryptionNotConfiguredError,
    KeyBox,
    UndecryptableKeyError,
    get_key_box,
    key_box_from_env,
)

SECRET = "sk-ant-api03-not-a-real-key-0123456789abcdef"


@pytest.fixture(autouse=True)
def fresh_key_box() -> Iterator[None]:
    key_box_from_env.cache_clear()
    yield
    key_box_from_env.cache_clear()


def test_round_trip() -> None:
    box = KeyBox([Fernet.generate_key()])

    assert box.decrypt(box.encrypt(SECRET)) == SECRET


def test_ciphertext_does_not_contain_the_key() -> None:
    box = KeyBox([Fernet.generate_key()])

    ciphertext = box.encrypt(SECRET)

    assert SECRET not in ciphertext
    assert SECRET[-8:] not in ciphertext


def test_rotation_reencrypts_with_the_newest_key() -> None:
    old, new = Fernet.generate_key(), Fernet.generate_key()
    ciphertext = KeyBox([old]).encrypt(SECRET)

    rotated = KeyBox([new, old]).rotate(ciphertext)

    # Once rotated, the old key can be dropped from the list.
    assert KeyBox([new]).decrypt(rotated) == SECRET
    # An unrotated ciphertext still reads while the old key is listed second.
    assert KeyBox([new, old]).decrypt(ciphertext) == SECRET


def test_wrong_key_cannot_decrypt() -> None:
    ciphertext = KeyBox([Fernet.generate_key()]).encrypt(SECRET)

    with pytest.raises(UndecryptableKeyError) as raised:
        KeyBox([Fernet.generate_key()]).decrypt(ciphertext)

    assert str(raised.value) == "Your saved key can't be read. Save it again."


def test_keys_come_from_the_environment_newest_first(monkeypatch: pytest.MonkeyPatch) -> None:
    old, new = Fernet.generate_key(), Fernet.generate_key()
    ciphertext = KeyBox([old]).encrypt(SECRET)
    monkeypatch.setenv("API_KEY_ENCRYPTION_KEYS", f" {new.decode()} , {old.decode()} ")

    box = get_key_box()

    assert box.decrypt(ciphertext) == SECRET
    assert KeyBox([new]).decrypt(box.encrypt(SECRET)) == SECRET


@pytest.mark.parametrize(
    "value",
    [None, "", " , ", "not-a-fernet-key", f"{Fernet.generate_key().decode()},short"],
    ids=["missing", "empty", "only-commas", "invalid", "one-invalid"],
)
def test_missing_or_invalid_environment_is_a_503(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, value: str | None
) -> None:
    if value is None:
        monkeypatch.delenv("API_KEY_ENCRYPTION_KEYS", raising=False)
    else:
        monkeypatch.setenv("API_KEY_ENCRYPTION_KEYS", value)
    caplog.set_level(logging.DEBUG)

    with pytest.raises(HTTPException) as raised:
        get_key_box()

    assert raised.value.status_code == 503
    assert raised.value.detail == "Saving API keys isn't set up on this server."
    assert "API_KEY_ENCRYPTION_KEYS" in caplog.text
    if value:
        for part in value.split(","):
            if part.strip():
                assert part.strip() not in caplog.text


def test_key_box_rejects_an_empty_key_list() -> None:
    with pytest.raises(EncryptionNotConfiguredError):
        KeyBox([])
