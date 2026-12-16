"""Each user's own API keys for AI providers, stored encrypted.

Keys are encrypted with Fernet (AES-128-CBC with an HMAC) under the server's
keys in API_KEY_ENCRYPTION_KEYS, a comma-separated list with the newest first.
New ciphertexts use the first key; any listed key can read, which is how keys
are rotated (see backend/README.md). Fernet can't bind a ciphertext to its row
(no associated data), so someone who can write to the table could swap two
users' ciphertexts. Anyone with that access can already do far worse, so this
is accepted.

A key is never logged, returned to the client or stored in plain text. Only its
last four characters are kept readable, so people can tell which key is saved.
"""

import functools
import logging
import os
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert
from sqlmodel import Session, col, delete, select

from ..db.models import UserApiKey

logger = logging.getLogger(__name__)

ENCRYPTION_KEYS_ENV = "API_KEY_ENCRYPTION_KEYS"

# Provider names as stored in user_api_key.provider.
ANTHROPIC = "anthropic"

NOT_CONFIGURED_DETAIL = "Saving API keys isn't set up on this server."
UNDECRYPTABLE_DETAIL = "Your saved key can't be read. Save it again."
BADLY_FORMED_DETAIL = (
    "That doesn't look like a Claude API key. Copy it again from the Claude Console "
    "and paste it here."
)

# Generous bounds: they only catch pasting the wrong thing, not check the key.
MIN_KEY_LENGTH = 20
MAX_KEY_LENGTH = 300


class EncryptionNotConfiguredError(Exception):
    """API_KEY_ENCRYPTION_KEYS is missing or holds something that isn't a Fernet key."""


class UndecryptableKeyError(Exception):
    """A saved key can't be decrypted with any configured key (for example, one was dropped)."""

    def __init__(self) -> None:
        super().__init__(UNDECRYPTABLE_DETAIL)


class BadlyFormedKeyError(ValueError):
    """The text pasted can't be an API key. The message never repeats it."""

    def __init__(self) -> None:
        super().__init__(BADLY_FORMED_DETAIL)


class KeyNotSavedError(Exception):
    """The user hasn't saved a key for this provider."""


class KeyBox:
    """Encrypts and decrypts saved API keys with the server's Fernet keys."""

    def __init__(self, keys: Sequence[bytes | str]) -> None:
        if not keys:
            raise EncryptionNotConfiguredError("no encryption keys")
        try:
            self._fernet = MultiFernet([Fernet(key) for key in keys])
        except (ValueError, TypeError):
            # Dropping Fernet's own error keeps the key's value out of tracebacks.
            raise EncryptionNotConfiguredError("an encryption key is not a Fernet key") from None

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> "KeyBox":
        keys = [part.strip() for part in env.get(ENCRYPTION_KEYS_ENV, "").split(",")]
        return cls([key for key in keys if key])

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode()).decode()

    def decrypt(self, ciphertext: str) -> str:
        try:
            return self._fernet.decrypt(ciphertext.encode()).decode()
        except InvalidToken:
            raise UndecryptableKeyError() from None

    def rotate(self, ciphertext: str) -> str:
        """Re-encrypt with the newest key. Raises UndecryptableKeyError if no key reads it."""
        try:
            return self._fernet.rotate(ciphertext.encode()).decode()
        except InvalidToken:
            raise UndecryptableKeyError() from None


@functools.cache
def key_box_from_env() -> KeyBox:
    """The server's KeyBox, built on first use. A failure isn't cached."""
    return KeyBox.from_env(os.environ)


def get_key_box() -> KeyBox:
    """FastAPI dependency: the server's KeyBox, or 503 if it isn't configured."""
    try:
        return key_box_from_env()
    except EncryptionNotConfiguredError as error:
        # Say which setting is wrong, never what it holds.
        logger.error("%s is missing or invalid: %s", ENCRYPTION_KEYS_ENV, error)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_CONFIGURED_DETAIL
        ) from None


def get_key_box_if_configured() -> KeyBox | None:
    """FastAPI dependency for optional AI work: the server's KeyBox, or None if it isn't set up.

    For work that can be skipped (a chat title) without failing the request.
    """
    try:
        return key_box_from_env()
    except EncryptionNotConfiguredError as error:
        logger.warning("%s is missing or invalid: %s", ENCRYPTION_KEYS_ENV, error)
        return None


def normalize_api_key(raw: str) -> str:
    """The key as pasted, without surrounding whitespace, if it could be a key at all."""
    key = raw.strip()
    # Visible ASCII only: the key goes into a header, and a character a header
    # can't carry makes the HTTP library fail with the header, key and all, in
    # its error (which the SDK logs at DEBUG).
    if not MIN_KEY_LENGTH <= len(key) <= MAX_KEY_LENGTH or not all("!" <= c <= "~" for c in key):
        raise BadlyFormedKeyError()
    return key


@dataclass(frozen=True)
class KeyStatus:
    """What the client may know about a saved key: whether there is one, never the key."""

    provider: str
    saved: bool
    last_four: str | None = None
    updated_at: datetime | None = None


@dataclass
class RotationResult:
    rotated: int = 0
    # Ids of rows no configured key can read. They are left as they are.
    unreadable: list[int] = field(default_factory=list)


def _row(session: Session, user_id: int, provider: str) -> UserApiKey | None:
    statement = select(UserApiKey).where(
        UserApiKey.user_id == user_id, UserApiKey.provider == provider
    )
    return session.exec(statement).first()


def save_key(session: Session, box: KeyBox, user_id: int, provider: str, api_key: str) -> None:
    """Save the user's key for this provider, replacing any key saved before."""
    ciphertext = box.encrypt(api_key)
    last_four = api_key[-4:]
    # One statement, so two saves at once can't both insert.
    statement = (
        insert(UserApiKey)
        .values(user_id=user_id, provider=provider, ciphertext=ciphertext, last_four=last_four)
        .on_conflict_do_update(
            constraint="uq_user_api_key_user_id_provider",
            set_={"ciphertext": ciphertext, "last_four": last_four, "updated_at": func.now()},
        )
    )
    session.exec(statement)  # type: ignore[call-overload]
    session.commit()


def key_status(session: Session, user_id: int, provider: str) -> KeyStatus:
    row = _row(session, user_id, provider)
    if row is None:
        return KeyStatus(provider=provider, saved=False)
    return KeyStatus(
        provider=provider, saved=True, last_four=row.last_four, updated_at=row.updated_at
    )


def delete_key(session: Session, user_id: int, provider: str) -> None:
    """Delete the user's key for this provider. Deleting a missing key is not an error."""
    session.exec(
        delete(UserApiKey).where(
            col(UserApiKey.user_id) == user_id, col(UserApiKey.provider) == provider
        )
    )
    session.commit()


def load_key(session: Session, box: KeyBox, user_id: int, provider: str) -> str:
    """The user's key in plain text, to build a client with. Never return it to the client.

    Raises KeyNotSavedError if there is none, and UndecryptableKeyError if no
    configured encryption key can read it.
    """
    row = _row(session, user_id, provider)
    if row is None:
        raise KeyNotSavedError()
    return box.decrypt(row.ciphertext)


def rotate_all(session: Session, box: KeyBox) -> RotationResult:
    """Re-encrypt every saved key with the box's newest key (step 2 of rotation in the README)."""
    result = RotationResult()
    for row in session.exec(select(UserApiKey).order_by(col(UserApiKey.id))):
        try:
            row.ciphertext = box.rotate(row.ciphertext)
        except UndecryptableKeyError:
            assert row.id is not None
            result.unreadable.append(row.id)
            continue
        session.add(row)
        result.rotated += 1
    session.commit()
    return result


def main() -> None:
    """`python -m app.services.api_keys rotate`: re-encrypt every key with the newest key."""
    import sys

    from ..db.database import engine

    if sys.argv[1:] != ["rotate"]:
        sys.exit("usage: python -m app.services.api_keys rotate")
    with Session(engine) as session:
        result = rotate_all(session, key_box_from_env())
    print(f"Re-encrypted {result.rotated} saved keys.")
    if result.unreadable:
        print(f"Couldn't read {len(result.unreadable)} keys (ids {result.unreadable}).")
        sys.exit(1)


if __name__ == "__main__":
    main()
