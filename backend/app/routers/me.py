from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from ..auth import get_current_user
from ..db.models import User

router = APIRouter(tags=["me"])


class Me(BaseModel):
    id: int
    email: str
    username: str | None


@router.get("/me", response_model=Me)
def read_me(user: Annotated[User, Depends(get_current_user)]) -> Me:
    assert user.id is not None
    return Me(id=user.id, email=user.email, username=user.username)
