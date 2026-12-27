"""Send a message request once more on Opus 5.5 when Opus 5.6 refuses a zero-retention key.

Opus 5.6 needs Anthropic to keep requests for 30 days. Claude answers every
Opus 5.6 request from an organization or workspace under zero data retention
with a 400 `invalid_request_error`, whatever the request holds. People bring
their own key, so some keys will be like that; without this they'd get "Claude
couldn't answer this request" from every feature.

`RetentionFallbackMiddleware` sits on every client `make_client` builds, so
chat and Compose (and the Ask and doc build calls built on the same client) get
it without code of their own. It
changes only the model, so the request keeps its prompt, settings, betas and
timeout, and the reply names the model that wrote it (Compose records that).

There's no memory of which keys need the fallback, so such a key's requests
each try Opus 5.6 first; a refused request is quick and isn't billed. When the
SDK retries the Opus 5.5 request (a 429 or 5xx), it runs this again from the top.
"""

import json
import logging
from typing import Any

import anthropic

from .. import claude_models

logger = logging.getLogger(__name__)

MESSAGES_PATH = "/v1/messages"

# The refusal has no error code of its own yet: only its message tells it apart
# from other 400s. If the wording ever changes, the fallback stops and people
# see the usual "couldn't answer" copy, which is no worse than without it. If
# another 400 mentions data retention, the cost is one extra refused request.
RETENTION_PHRASE = "data retention"


def is_retention_refusal(status_code: int, body: object) -> bool:
    """Whether a response is Claude refusing a model because data retention is off."""
    if status_code != 400 or not isinstance(body, dict):
        return False
    error = body.get("error")
    if not isinstance(error, dict) or error.get("type") != "invalid_request_error":
        return False
    message = error.get("message")
    return isinstance(message, str) and RETENTION_PHRASE in message.lower()


def _read_json(response: Any) -> object:
    # Reading keeps the body, so the SDK can still raise its error from it. A body
    # that can't be read or parsed isn't this refusal, and the SDK reports it as usual.
    try:
        return json.loads(response.read())
    except Exception:
        return None


class RetentionFallbackMiddleware(anthropic.Middleware):
    """On that refusal, send the same message request again on the model's fallback, once."""

    def handle(
        self, request: anthropic.APIRequest, call_next: anthropic.CallNext
    ) -> anthropic.APIResponse[Any]:
        response = call_next(request)
        if response.status_code != 400:
            return response
        body = request.json
        if request.method.lower() != "post" or request.path != MESSAGES_PATH:
            return response
        if not isinstance(body, dict):
            return response
        model = body.get("model")
        fallback = claude_models.RETENTION_FALLBACKS.get(model) if isinstance(model, str) else None
        if fallback is None:
            return response
        if not is_retention_refusal(response.status_code, _read_json(response.http_response)):
            return response

        logger.info(
            "Claude needs data retention for %s, so sending the request again on %s (request %s)",
            model,
            fallback,
            response.http_response.headers.get("request-id"),
        )
        response.http_response.close()
        return call_next(request.copy(body={**body, "model": fallback}))
