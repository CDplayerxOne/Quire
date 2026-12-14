"""Maps a verified Better Auth token to a row in the backend's user table."""

from typing import Any

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from ..db.models import User


class MissingEmailError(Exception):
    """A new user can't be created from a token without an email claim."""


class EmailLinkedElsewhereError(Exception):
    """The email's row already belongs to a different Better Auth user."""


def user_for_claims(session: Session, claims: dict[str, Any]) -> User:
    auth_user_id: str = claims["sub"]

    user = _by_auth_user_id(session, auth_user_id)
    if user is not None:
        return user

    email = claims.get("email")
    if not isinstance(email, str) or not email:
        raise MissingEmailError
    name = claims.get("name")
    username = name if isinstance(name, str) and name else None

    existing = session.exec(select(User).where(func.lower(User.email) == email.lower())).first()
    if existing is not None:
        # Only rows nobody has claimed yet (from before Better Auth) are linked.
        # This trusts the token's email: Google sign-in is the only way in, and
        # the token doesn't yet say whether Google verified the address.
        if existing.auth_user_id is not None:
            raise EmailLinkedElsewhereError
        existing.auth_user_id = auth_user_id
        user = existing
    else:
        user = User(email=email, username=username, auth_user_id=auth_user_id)
    session.add(user)

    try:
        session.commit()
    except IntegrityError:
        # Two first requests raced; the other one created or linked the row.
        session.rollback()
        user = _by_auth_user_id(session, auth_user_id)
        if user is None:
            raise
        return user
    session.refresh(user)
    return user


def _by_auth_user_id(session: Session, auth_user_id: str) -> User | None:
    return session.exec(select(User).where(User.auth_user_id == auth_user_id)).first()
