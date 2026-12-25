"""Claude API clients built from a user's own key (bring your own key).

The backend never reads a server-wide Claude key: every client is built from
the key the user saved, passed explicitly so the SDK ignores ANTHROPIC_API_KEY,
ANTHROPIC_AUTH_TOKEN and any local profile. Routers get clients through the
`get_claude_client_factory` dependency, which tests override with fakes
(tests/claude_fakes.py).
"""

import json
import logging
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

import anthropic

from .. import claude_models
from . import ask_prompt, compose_prompt, doc_build_prompt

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


# What people see when generating fails. Fixed copy: never the API's own message,
# which can change and isn't written for them.
KEY_REJECTED_MESSAGE = "Claude didn't accept your API key. Update it in settings."
NO_PERMISSION_MESSAGE = (
    "Your API key can't use this model. Check its permissions in the Claude Console."
)
BILLING_MESSAGE = (
    "There's a billing problem with your Claude account. Fix it in the Claude Console, "
    "then try again."
)
RATE_LIMITED_MESSAGE = "Your API key hit its rate limit. Wait a minute and try again."
BUSY_MESSAGE = "Claude is busy right now. Try again in a moment."
UNREACHABLE_MESSAGE = "Couldn't reach Claude. Try again."
DECLINED_MESSAGE = "Claude declined to answer this. Try rewording it."
FAILED_MESSAGE = "Claude couldn't answer this request. Try again."


class ClaudeError(Exception):
    """Generating failed. `message` is fixed copy that is safe to show the user."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


# Server-side fallbacks: when a safety classifier declines a request, the API
# re-runs it on the model Anthropic recommends for that kind of refusal, in the
# same call. The re-run is billed to the user's key at that model's rates.
FALLBACK_BETA = "server-side-fallback-2026-07-01"

# A prompt-cache breakpoint: the prefix up to here is cached for five minutes.
EPHEMERAL = {"type": "ephemeral"}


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


def _error_type(error: anthropic.APIStatusError) -> str | None:
    """The API's error type, also for errors sent mid-stream (which arrive with HTTP 200)."""
    error_type = getattr(error, "type", None)
    if error_type:
        return str(error_type)
    body = error.body
    if isinstance(body, dict) and isinstance(body.get("error"), dict):
        value = body["error"].get("type")
        return str(value) if value else None
    return None


def _message_for(error: anthropic.APIError) -> str:
    if isinstance(error, anthropic.APIConnectionError):
        return UNREACHABLE_MESSAGE
    if not isinstance(error, anthropic.APIStatusError):
        return FAILED_MESSAGE
    error_type = _error_type(error)
    if isinstance(error, anthropic.AuthenticationError) or error_type == "authentication_error":
        return KEY_REJECTED_MESSAGE
    if isinstance(error, anthropic.PermissionDeniedError) or error_type == "permission_error":
        return NO_PERMISSION_MESSAGE
    if isinstance(error, anthropic.PaymentRequiredError) or error_type == "billing_error":
        return BILLING_MESSAGE
    if isinstance(error, anthropic.RateLimitError) or error_type == "rate_limit_error":
        return RATE_LIMITED_MESSAGE
    if error.status_code >= 500 or error_type in ("overloaded_error", "api_error"):
        return BUSY_MESSAGE
    return FAILED_MESSAGE


def _claude_error(error: anthropic.APIError, doing: str) -> ClaudeError:
    """Log what went wrong without the key, the prompt or the API's message, and map it."""
    if isinstance(error, anthropic.APIStatusError):
        logger.warning(
            "Claude failed while %s: %s %s (request %s)",
            doing,
            type(error).__name__,
            _error_type(error) or error.status_code,
            _request_id(error),
        )
    else:
        logger.warning("Claude failed while %s: %s", doing, type(error).__name__)
    return ClaudeError(_message_for(error))


def stream_reply(client: anthropic.Anthropic, prompt: str) -> Iterator[str]:
    """Stream Claude's reply to a chat prompt, as text deltas in order.

    Raises ClaudeError (with copy for the user) if the request fails, the stream
    breaks off, or Claude declines to answer. Text already yielded before a
    failure is not a complete reply and shouldn't be kept.
    """
    settings = claude_models.CHAT_REPLY
    try:
        with client.beta.messages.stream(
            model=settings.model,
            max_tokens=settings.max_tokens,
            output_config={"effort": settings.effort},
            messages=[{"role": "user", "content": prompt}],
            betas=[FALLBACK_BETA],
            fallbacks="default",
        ) as stream:
            yield from stream.text_stream
            final = stream.get_final_message()
    except anthropic.APIError as error:
        # Not chained: the SDK's exceptions carry the request, key included.
        raise _claude_error(error, "streaming a reply") from None
    if final.stop_reason == "refusal":
        category = final.stop_details.category if final.stop_details else None
        logger.info("Claude declined a chat reply (category %s)", category)
        raise ClaudeError(DECLINED_MESSAGE)


TITLE_INSTRUCTIONS = (
    "Write a short title, five words at most, for a chat that starts with the "
    "message below. Reply with the title only: no quotes and no full stop.\n\n"
    "<message>\n{prompt}\n</message>"
)
MAX_TITLE_LENGTH = 100


def _tidy_title(text: str) -> str:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return ""
    return lines[0].strip("\"'\u201c\u201d").strip()[:MAX_TITLE_LENGTH]


def write_title(client: anthropic.Anthropic, prompt: str) -> str | None:
    """A short title for a chat that starts with this prompt.

    None if Claude declined, ran out of tokens or wrote nothing, so the chat
    keeps its name. Raises ClaudeError if the request fails.
    """
    settings = claude_models.CHAT_TITLE
    try:
        message = client.messages.create(
            model=settings.model,
            max_tokens=settings.max_tokens,
            output_config={"effort": settings.effort},
            messages=[{"role": "user", "content": TITLE_INSTRUCTIONS.format(prompt=prompt)}],
        )
    except anthropic.APIError as error:
        raise _claude_error(error, "writing a chat title") from None
    if message.stop_reason != "end_turn":
        logger.info("No chat title: Claude stopped with %s", message.stop_reason)
        return None
    text = "".join(block.text for block in message.content if block.type == "text")
    return _tidy_title(text) or None


ASK_UNUSABLE = "Ask couldn't finish this answer. Try asking a shorter question."

# ("thinking", None) and ("writing", None) when Claude's phase changes, and
# ("text", delta) for each piece of answer text as it arrives.
AskEvent = Callable[[str, str | None], None]


class AskStopped(Exception):
    """The reader left, so the answer was abandoned and the stream closed."""


@dataclass(frozen=True)
class AskReply:
    """Claude's final content for an Ask question, citations and all, and who wrote it."""

    # The text blocks carry the citations; they're untrusted model output.
    content: list[Any]
    # A server-side fallback may have answered instead of ASK.model.
    model: str


def _ask_messages(
    documents: list[dict[str, Any]],
    doc_json: str,
    question_text: str,
    history: list[tuple[str, str]],
    found_documents: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """The thread as messages: the sources, the doc and the first question, then the turns.

    Earlier answers go back as plain assistant text with no citations. Cache
    breakpoints sit on the last document (in `documents`), the doc and the
    last earlier answer: three of the four allowed. Found documents go in the
    current question's message, just before it, after every breakpoint.
    """
    found = found_documents or []
    first = history[0][0] if history else question_text
    messages: list[dict[str, Any]] = [
        {
            "role": "user",
            "content": [
                *documents,
                {"type": "text", "text": doc_json, "cache_control": EPHEMERAL},
                *([] if history else found),
                {"type": "text", "text": first},
            ],
        }
    ]
    for index, (_, answer) in enumerate(history):
        reply: dict[str, Any] = {"type": "text", "text": answer}
        last = index == len(history) - 1
        if last:
            reply["cache_control"] = EPHEMERAL
        messages.append({"role": "assistant", "content": [reply]})
        following = history[index + 1][0] if not last else question_text
        messages.append(
            {
                "role": "user",
                "content": [*(found if last else []), {"type": "text", "text": following}],
            }
        )
    return messages


def answer_question(
    client: anthropic.Anthropic,
    *,
    documents: list[dict[str, Any]],
    doc_json: str,
    question_text: str,
    history: list[tuple[str, str]],
    on_event: AskEvent,
    should_stop: Callable[[], bool],
    found_documents: list[dict[str, Any]] | None = None,
) -> AskReply:
    """Answer a question about the open doc, citing the documents (the picked sources).

    `found_documents` (what search found) go in the current question's turn,
    after the cached parts; citations number them after `documents`.

    `history` holds the thread's earlier turns as (question text, answer).
    Citations can't be combined with structured outputs, so the answer is
    free text; its citations are read from the final message, not from the
    streamed deltas.

    `should_stop` is checked between streamed events. Once it's true the
    stream is closed, so no more is generated, and AskStopped is raised.
    Raises ClaudeError with copy for the user if the request fails, Claude
    declines, or the answer was cut off or has no text.
    """
    settings = claude_models.ASK
    stopped = False
    try:
        with client.with_options(timeout=claude_models.ASK_TIMEOUT).beta.messages.stream(
            model=settings.model,
            max_tokens=settings.max_tokens,
            output_config={"effort": settings.effort},
            system=[{"type": "text", "text": ask_prompt.INSTRUCTIONS}],
            messages=_ask_messages(documents, doc_json, question_text, history, found_documents),
            betas=[FALLBACK_BETA],
            fallbacks="default",
        ) as stream:
            for event in stream:
                if should_stop():
                    stopped = True
                    break
                if event.type == "content_block_start":
                    if event.content_block.type == "thinking":
                        on_event("thinking", None)
                    elif event.content_block.type == "text":
                        on_event("writing", None)
                elif event.type == "content_block_delta" and event.delta.type == "text_delta":
                    on_event("text", event.delta.text)
            # Leaving the block closes the HTTP stream.
            final = None if stopped else stream.get_final_message()
            request_id = stream.request_id
    except anthropic.APIError as error:
        # Not chained: the SDK's exceptions carry the request, key included.
        raise _claude_error(error, "answering a question") from None
    if final is None:
        raise AskStopped

    if final.stop_reason == "refusal":
        category = final.stop_details.category if final.stop_details else None
        logger.info("Claude declined to answer (category %s, request %s)", category, request_id)
        raise ClaudeError(DECLINED_MESSAGE)
    if final.stop_reason != "end_turn":
        logger.warning(
            "Ask got no usable answer: stopped with %s (request %s)",
            final.stop_reason,
            request_id,
        )
        raise ClaudeError(ASK_UNUSABLE)
    if not any(block.type == "text" and block.text.strip() for block in final.content):
        # The thread sends answers back with its next question, and Claude
        # rejects a blank text block, so a blank answer would break the thread.
        logger.warning("Ask got an answer with no text (request %s)", request_id)
        raise ClaudeError(FAILED_MESSAGE)
    return AskReply(content=list(final.content), model=_model_that_answered(final))


COMPOSE_UNUSABLE = "Compose couldn't propose a change this time. Try again."


@dataclass(frozen=True)
class ComposeReply:
    """Claude's unvalidated output for Compose, and the model that wrote it."""

    output: dict[str, Any]
    # A server-side fallback may have answered instead of COMPOSE.model.
    model: str


def _model_that_answered(message: Any) -> str:
    # After a fallback, the last fallback block names the model that wrote what follows it.
    hops = [block.to.model for block in message.content if block.type == "fallback"]
    return str(hops[-1] if hops else message.model)


# A change in Compose's JSON starts with its "kind" key. Inside a JSON string a
# quote is escaped, so this only matches a real key in valid JSON.
_CHANGE_KEY = re.compile(r'[{,]\s*"kind"\s*:')
# How far back a key split across two deltas can start. Structured output
# writes at most a space between these tokens; longer runs only miss a count.
_KEY_OVERLAP = 32

ComposeProgress = Callable[[str, int], None]


class _ChangeCounter:
    """Counts changes as Compose's JSON streams by, each key once (for display only)."""

    def __init__(self) -> None:
        self.text = ""
        self.count = 0
        self._scan_from = 0

    def add(self, delta: str) -> int:
        self.text += delta
        last_end = self._scan_from
        for match in _CHANGE_KEY.finditer(self.text, self._scan_from):
            self.count += 1
            last_end = match.end()
        # Rescan the tail, where a key may still be arriving, but never a counted one.
        self._scan_from = max(last_end, len(self.text) - _KEY_OVERLAP)
        return self.count


def _report_progress(stream: Any, on_progress: ComposeProgress) -> None:
    """Report Claude's phase and how many changes it has started, as events arrive."""
    counter = _ChangeCounter()
    last: tuple[str, int] | None = None

    def report(step: str, changes: int) -> None:
        nonlocal last
        if last != (step, changes):
            last = (step, changes)
            on_progress(step, changes)

    for event in stream:
        if event.type == "content_block_start":
            if event.content_block.type == "thinking":
                report("thinking", counter.count)
            elif event.content_block.type == "text":
                report("writing", counter.count)
        elif event.type == "content_block_delta" and event.delta.type == "text_delta":
            report("writing", counter.add(event.delta.text))


def _json_object(text: str) -> dict[str, Any] | None:
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _compose_output(content: list[Any]) -> dict[str, Any] | None:
    """The JSON object in Compose's reply, also after a fallback mid-output.

    Structured output is one text block. A fallback that took over mid-output
    keeps the partial, adds a `fallback` block and continues, so the text
    blocks are first read together. If that isn't JSON, the fallback model
    started again: only the text after the last fallback block is read.
    """
    texts = [block.text for block in content if block.type == "text"]
    if not texts:
        return None
    joined = _json_object("".join(texts))
    if joined is not None:
        return joined
    hops = [index for index, block in enumerate(content) if block.type == "fallback"]
    if hops:
        after = "".join(block.text for block in content[hops[-1] + 1 :] if block.type == "text")
        return _json_object(after)
    return _json_object(texts[-1])


def compose_changes(
    client: anthropic.Anthropic,
    *,
    sources_json: str | None,
    doc_json: str,
    prompt: str,
    found_json: str | None = None,
    on_progress: ComposeProgress | None = None,
) -> ComposeReply:
    """Ask Claude for changes to the open doc, as the JSON that OUTPUT_SCHEMA describes.

    The fixed instructions come first, then the picked sources and then the doc,
    each cached, so a second prompt about the same doc and sources reads them
    from the cache. Only what search found (found_json) and the prompt follow
    the last breakpoint, so search never changes the cached prefix. The result
    is unvalidated model output: treat it as data.

    With `on_progress`, it's called as the reply streams: ("thinking", 0)
    when Claude starts thinking, ("writing", n) when it starts writing and
    each time it starts another change. It's for display; the count is never
    stored.

    Raises ClaudeError with copy for the user if the request fails, Claude
    declines, or the reply isn't usable JSON (cut off at max_tokens, schema
    enforcement failed, or anything but an object).
    """
    settings = claude_models.COMPOSE
    system: list[dict[str, Any]] = [{"type": "text", "text": compose_prompt.INSTRUCTIONS}]
    if sources_json is not None:
        system.append({"type": "text", "text": sources_json, "cache_control": EPHEMERAL})
    content: list[dict[str, Any]] = [{"type": "text", "text": doc_json, "cache_control": EPHEMERAL}]
    if found_json is not None:
        content.append({"type": "text", "text": found_json})
    content.append({"type": "text", "text": prompt})
    try:
        with client.with_options(timeout=claude_models.COMPOSE_TIMEOUT).beta.messages.stream(
            model=settings.model,
            max_tokens=settings.max_tokens,
            output_config={
                "effort": settings.effort,
                "format": {"type": "json_schema", "schema": compose_prompt.OUTPUT_SCHEMA},
            },
            system=system,
            messages=[{"role": "user", "content": content}],
            betas=[FALLBACK_BETA],
            fallbacks="default",
        ) as stream:
            if on_progress is not None:
                # The stream builds its final message while it's iterated.
                _report_progress(stream, on_progress)
            final = stream.get_final_message()
            request_id = stream.request_id
    except anthropic.APIError as error:
        # Not chained: the SDK's exceptions carry the request, key included.
        raise _claude_error(error, "composing changes") from None

    if final.stop_reason == "refusal":
        category = final.stop_details.category if final.stop_details else None
        logger.info("Claude declined to compose (category %s, request %s)", category, request_id)
        raise ClaudeError(DECLINED_MESSAGE)
    if final.stop_reason != "end_turn":
        logger.warning(
            "Compose got no usable output: stopped with %s (request %s)",
            final.stop_reason,
            request_id,
        )
        raise ClaudeError(COMPOSE_UNUSABLE)

    output = _compose_output(list(final.content))
    if output is None:
        logger.warning("Compose got output that isn't a JSON object (request %s)", request_id)
        raise ClaudeError(COMPOSE_UNUSABLE)
    return ComposeReply(output=output, model=_model_that_answered(final))


BUILD_TOO_LONG = (
    "The doc got too long to write in one go. Ask for a shorter doc, or build it in parts."
)
BUILD_UNUSABLE = "Compose couldn't write this doc. Try again."

# ("thinking", None) and ("writing", None) as Claude moves on, then
# ("text", delta) for each piece of the doc as it streams.
DocBuildEvent = Callable[[str, str | None], None]


@dataclass(frozen=True)
class BuiltDoc:
    """The doc's whole markdown as Claude wrote it (unvalidated), and the model that wrote it."""

    text: str
    model: str


def _relay_doc(stream: Any, on_event: DocBuildEvent) -> None:
    phase: str | None = None
    for event in stream:
        if event.type == "content_block_start":
            kind = event.content_block.type
            if kind in ("thinking", "text") and phase != "writing" and phase != kind:
                phase = "writing" if kind == "text" else "thinking"
                on_event(phase, None)
        elif event.type == "content_block_delta" and event.delta.type == "text_delta":
            if event.delta.text:
                on_event("text", event.delta.text)


def write_doc(
    client: anthropic.Anthropic,
    *,
    sources_json: str | None,
    brief_json: str,
    on_event: DocBuildEvent | None = None,
) -> BuiltDoc:
    """Ask Claude to write a new doc as markdown from a brief and the picked sources.

    The instructions come first, then the sources (cached), then the brief.
    The text is every text block of the final message joined in order: after
    a mid-output fallback, the fallback model's continuation follows the
    declined model's partial, as the streamed deltas did.

    Raises ClaudeError with copy for the user if the request fails, Claude
    declines, the doc runs past max_tokens (BUILD_TOO_LONG), or it stops for
    any other reason (BUILD_UNUSABLE).
    """
    settings = claude_models.DOC_BUILD
    system: list[dict[str, Any]] = [{"type": "text", "text": doc_build_prompt.INSTRUCTIONS}]
    if sources_json is not None:
        system.append({"type": "text", "text": sources_json, "cache_control": EPHEMERAL})
    try:
        with client.with_options(timeout=claude_models.DOC_BUILD_TIMEOUT).beta.messages.stream(
            model=settings.model,
            max_tokens=settings.max_tokens,
            output_config={"effort": settings.effort},
            system=system,
            messages=[{"role": "user", "content": [{"type": "text", "text": brief_json}]}],
            betas=[FALLBACK_BETA],
            fallbacks="default",
        ) as stream:
            if on_event is not None:
                # The stream builds its final message while it's iterated.
                _relay_doc(stream, on_event)
            final = stream.get_final_message()
            request_id = stream.request_id
    except anthropic.APIError as error:
        # Not chained: the SDK's exceptions carry the request, key included.
        raise _claude_error(error, "building a doc") from None

    if final.stop_reason == "refusal":
        category = final.stop_details.category if final.stop_details else None
        logger.info(
            "Claude declined to build a doc (category %s, request %s)", category, request_id
        )
        raise ClaudeError(DECLINED_MESSAGE)
    if final.stop_reason != "end_turn":
        logger.warning("The doc build stopped with %s (request %s)", final.stop_reason, request_id)
        if final.stop_reason == "max_tokens":
            raise ClaudeError(BUILD_TOO_LONG)
        raise ClaudeError(BUILD_UNUSABLE)
    text = "".join(block.text for block in final.content if block.type == "text")
    return BuiltDoc(text=text, model=_model_that_answered(final))
