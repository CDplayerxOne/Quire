from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, SecretStr

from ..auth import get_current_user
from ..db.database import SessionDep
from ..db.models import User
from ..services import api_keys
from ..services.api_keys import KeyBox, get_key_box
from ..services.claude import (
    ClaudeBillingError,
    ClaudeClientFactory,
    ClaudeKeyRejectedError,
    ClaudeUnavailableError,
    check_api_key,
    get_claude_client_factory,
)


class NoEchoRoute(APIRoute):
    """A route whose 422 validation errors never repeat what was sent.

    FastAPI's default 422 body includes each error's input, which for an API
    key body would send the key back and into any log of responses.
    """

    def get_route_handler(self) -> Callable[[Request], Awaitable[Response]]:
        handler = super().get_route_handler()

        async def route(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as error:
                errors = [
                    {k: v for k, v in item.items() if k not in ("input", "ctx")}
                    for item in error.errors()
                ]
                raise RequestValidationError(errors) from None

        return route


router = APIRouter(tags=["me"], route_class=NoEchoRoute)

REJECTED_DETAIL = (
    "Claude didn't accept this key. Copy it again from the Claude Console and paste it here."
)
UNREACHABLE_DETAIL = "Couldn't reach Claude to check the key. Try again."
BILLING_DETAIL = (
    "There's a billing problem with this key's Claude account. Fix it in the Claude Console, "
    "then save the key again."
)


class Me(BaseModel):
    id: int
    email: str
    username: str | None


@router.get("/me", response_model=Me)
def read_me(user: Annotated[User, Depends(get_current_user)]) -> Me:
    assert user.id is not None
    return Me(id=user.id, email=user.email, username=user.username)


class ApiKeyIn(BaseModel):
    # Length and format are checked in the service, with a fixed message, so
    # no validation error can quote the key (see NoEchoRoute).
    model_config = ConfigDict(hide_input_in_errors=True, extra="forbid")

    api_key: SecretStr


class ApiKeyStatus(BaseModel):
    provider: str
    saved: bool
    last_four: str | None
    updated_at: datetime | None


def _status_out(key_status: api_keys.KeyStatus) -> ApiKeyStatus:
    return ApiKeyStatus(
        provider=key_status.provider,
        saved=key_status.saved,
        last_four=key_status.last_four,
        updated_at=key_status.updated_at,
    )


def _user_id(user: User) -> int:
    assert user.id is not None
    return user.id


@router.put("/me/api-keys/anthropic", response_model=ApiKeyStatus)
def save_anthropic_key(
    body: ApiKeyIn,
    user: Annotated[User, Depends(get_current_user)],
    session: SessionDep,
    box: Annotated[KeyBox, Depends(get_key_box)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
) -> ApiKeyStatus:
    """Check the key with Claude, then save it encrypted. The key is never sent back."""
    try:
        key = api_keys.normalize_api_key(body.api_key.get_secret_value())
    except api_keys.BadlyFormedKeyError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from None
    try:
        # Closing the client closes its connections; it is used for this one call.
        with make_client(key) as client:
            check_api_key(client)
    except ClaudeKeyRejectedError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=REJECTED_DETAIL) from None
    except ClaudeBillingError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=BILLING_DETAIL) from None
    except ClaudeUnavailableError:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail=UNREACHABLE_DETAIL
        ) from None
    user_id = _user_id(user)
    api_keys.save_key(session, box, user_id, api_keys.ANTHROPIC, key)
    return _status_out(api_keys.key_status(session, user_id, api_keys.ANTHROPIC))


@router.get("/me/api-keys/anthropic", response_model=ApiKeyStatus)
def read_anthropic_key_status(
    user: Annotated[User, Depends(get_current_user)], session: SessionDep
) -> ApiKeyStatus:
    """Whether a key is saved, and its last four characters. Never the key."""
    return _status_out(api_keys.key_status(session, _user_id(user), api_keys.ANTHROPIC))


@router.delete("/me/api-keys/anthropic", status_code=status.HTTP_204_NO_CONTENT)
def delete_anthropic_key(
    user: Annotated[User, Depends(get_current_user)], session: SessionDep
) -> Response:
    api_keys.delete_key(session, _user_id(user), api_keys.ANTHROPIC)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
