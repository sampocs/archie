"""The browser's way in: a long passcode that sets a signed cookie for a week."""

import hashlib
import hmac
import time

COOKIE = "call_archie"
WEEK_SECS = 7 * 24 * 60 * 60
# Shorter than this and the page stays shut, so a placeholder can't guard real calls.
MIN_PASSCODE_CHARS = 20


def passcode_matches(*, given: str, passcode: str) -> bool:
    """Whether `given` is the passcode."""
    return len(passcode) >= MIN_PASSCODE_CHARS and hmac.compare_digest(given.encode(), passcode.encode())


def issue(passcode: str) -> str:
    """A cookie value that stays good for a week, or until the passcode changes."""
    expires = str(int(time.time()) + WEEK_SECS)
    return f"{expires}.{_sign(expires, passcode=passcode)}"


def is_valid(cookie: str | None, *, passcode: str) -> bool:
    """Whether `cookie` was issued under this passcode and has not expired."""
    if not cookie or len(passcode) < MIN_PASSCODE_CHARS:
        return False
    expires, _, signature = cookie.partition(".")
    if not hmac.compare_digest(signature.encode(), _sign(expires, passcode=passcode).encode()):
        return False
    return int(expires) > time.time()


def _sign(expires: str, *, passcode: str) -> str:
    return hmac.new(passcode.encode(), expires.encode(), hashlib.sha256).hexdigest()
