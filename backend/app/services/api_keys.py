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

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import HTTPException, status

logger = logging.getLogger(__name__)

ENCRYPTION_KEYS_ENV = "API_KEY_ENCRYPTION_KEYS"

NOT_CONFIGURED_DETAIL = "Saving API keys isn't set up on this server."
UNDECRYPTABLE_DETAIL = "Your saved key can't be read. Save it again."


class EncryptionNotConfiguredError(Exception):
    """API_KEY_ENCRYPTION_KEYS is missing or holds something that isn't a Fernet key."""


class UndecryptableKeyError(Exception):
    """A saved key can't be decrypted with any configured key (for example, one was dropped)."""

    def __init__(self) -> None:
        super().__init__(UNDECRYPTABLE_DETAIL)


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
