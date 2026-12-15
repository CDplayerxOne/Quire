"""Claude API clients built from a user's own key (bring your own key).

The backend never reads a server-wide Claude key: every client is built from
the key the user saved, passed explicitly so the SDK ignores ANTHROPIC_API_KEY,
ANTHROPIC_AUTH_TOKEN and any local profile. Routers get clients through the
`get_claude_client_factory` dependency, which tests override with fakes
(tests/claude_fakes.py).
"""

import logging
from collections.abc import Callable

import anthropic

logger = logging.getLogger(__name__)

# Checking a key on save should fail fast rather than hold the request open.
KEY_CHECK_TIMEOUT = 10.0

ClaudeClientFactory = Callable[[str], anthropic.Anthropic]


class ClaudeKeyRejectedError(Exception):
    """Claude didn't accept the key (401), or the key may not use the API (403)."""


class ClaudeUnavailableError(Exception):
    """Claude couldn't be reached, or answered with a server error, so the key wasn't checked."""


class ClaudeBillingError(Exception):
    """Claude answered 402: the account behind the key has a billing problem to fix."""


def make_client(
    api_key: str, *, http_client: anthropic.DefaultHttpxClient | None = None
) -> anthropic.Anthropic:
    """A client that sends this key and no other credential.

    Pass http_client only to swap the transport (tests); it should be an
    anthropic.DefaultHttpxClient so the SDK's timeouts and limits still apply.
    """
    if not api_key:
        # An empty key would let the SDK fall back to the environment's credentials.
        raise ValueError("make_client needs the user's API key")
    return anthropic.Anthropic(api_key=api_key, http_client=http_client)


def get_claude_client_factory() -> ClaudeClientFactory:
    """FastAPI dependency: how routers build a client from a user's key."""
    return make_client


def _request_id(error: anthropic.APIError) -> str | None:
    return getattr(error, "request_id", None)


def check_api_key(client: anthropic.Anthropic) -> None:
    """Make the cheapest authenticated call to see whether Claude accepts the client's key.

    Returns if the key works, or if Claude rate-limited it (which means it was
    recognised). Raises ClaudeKeyRejectedError, ClaudeBillingError or
    ClaudeUnavailableError otherwise. Errors and logs never include the key: the SDK's exceptions
    carry the request, headers and all, so they are not chained.
    """
    try:
        client.with_options(max_retries=0, timeout=KEY_CHECK_TIMEOUT).models.list(limit=1)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
        logger.info(
            "Claude rejected an API key (%s, request %s)", error.status_code, _request_id(error)
        )
        raise ClaudeKeyRejectedError() from None
    except anthropic.PaymentRequiredError as error:
        logger.info(
            "Claude reported a billing problem for an API key (request %s)", _request_id(error)
        )
        raise ClaudeBillingError() from None
    except anthropic.RateLimitError as error:
        logger.info("Claude rate-limited an API key check (request %s)", _request_id(error))
        return
    except anthropic.APIStatusError as error:
        logger.warning(
            "Claude answered an API key check with %s (request %s)",
            error.status_code,
            _request_id(error),
        )
        raise ClaudeUnavailableError() from None
    except anthropic.APIConnectionError as error:
        logger.warning("Couldn't reach Claude to check an API key (%s)", type(error).__name__)
        raise ClaudeUnavailableError() from None
