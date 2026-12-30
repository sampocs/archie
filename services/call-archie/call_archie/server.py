"""The web endpoints: the test page, its login, and the call's websocket."""

import logging
import sys
import urllib.parse
from pathlib import Path

import fastapi
import loguru
import pydantic
import uvicorn
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from call_archie import auth, call, config, memory

PAGE = Path(__file__).resolve().parent.parent / "page"
OFF_MESSAGE = "Call Archie is switched off"
# Websocket close codes the page turns into words.
CLOSE_SWITCHED_OFF = 4000
CLOSE_NOT_SIGNED_IN = 4001
CLOSE_BUSY = 4002

logger = logging.getLogger("call_archie.server")


class Login(pydantic.BaseModel):
    """The passcode form."""

    passcode: str


class SavedCallOut(pydantic.BaseModel):
    """A saved call, as listed."""

    model_config = pydantic.ConfigDict(from_attributes=True)

    id: str
    started_at: str
    ended_at: str | None


class SavedEventOut(pydantic.BaseModel):
    """One saved event."""

    model_config = pydantic.ConfigDict(from_attributes=True)

    t: float
    kind: str
    data: dict[str, object]


def create_app() -> fastapi.FastAPI:
    """Build the app; settings are read on each request so tests can change them."""
    app = fastapi.FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.on_a_call = False

    @app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/")
    def page() -> fastapi.Response:
        if not config.get_settings().enabled:
            return PlainTextResponse(OFF_MESSAGE, status_code=503)
        return FileResponse(PAGE / "index.html")

    @app.get("/me")
    def me(request: fastapi.Request) -> fastapi.Response:
        signed_in = auth.is_valid(request.cookies.get(auth.COOKIE), passcode=config.get_settings().passcode)
        return fastapi.Response(status_code=204 if signed_in else 401)

    @app.get("/calls")
    def calls(request: fastapi.Request) -> list[SavedCallOut]:
        rows = memory.saved_calls(_signed_in(request).data_dir)
        return [SavedCallOut.model_validate(row) for row in rows]

    @app.get("/calls/{call_id}")
    def one_call(call_id: str, request: fastapi.Request) -> list[SavedEventOut]:
        rows = memory.saved_events(_signed_in(request).data_dir, call_id=call_id)
        return [SavedEventOut.model_validate(row) for row in rows]

    @app.get("/calls/{call_id}/audio")
    def audio(call_id: str, start: float, end: float, request: fastapi.Request) -> fastapi.Response:
        wav = memory.clip(_signed_in(request).data_dir, call_id=call_id, start=start, end=end)
        if wav is None:
            raise fastapi.HTTPException(status_code=404, detail="No audio for that stretch")
        return fastapi.Response(wav, media_type="audio/wav")

    @app.post("/login")
    def login(form: Login, response: fastapi.Response) -> dict[str, bool]:
        passcode = config.get_settings().passcode
        if not auth.passcode_matches(given=form.passcode, passcode=passcode):
            raise fastapi.HTTPException(status_code=401, detail="Wrong passcode")
        response.set_cookie(
            auth.COOKIE,
            auth.issue(passcode),
            max_age=auth.WEEK_SECS,
            httponly=True,
            samesite="strict",
            secure=not config.get_settings().insecure_cookie,
        )
        return {"ok": True}

    @app.websocket("/ws")
    async def talk(websocket: fastapi.WebSocket) -> None:
        settings = config.get_settings()
        await websocket.accept()
        if not settings.enabled:
            await websocket.close(code=CLOSE_SWITCHED_OFF)
            return
        cookie = websocket.cookies.get(auth.COOKIE)
        if not auth.is_valid(cookie, passcode=settings.passcode) or not _same_origin(websocket):
            await websocket.close(code=CLOSE_NOT_SIGNED_IN)
            return
        if app.state.on_a_call:
            await websocket.close(code=CLOSE_BUSY)
            return

        app.state.on_a_call = True
        try:
            await call.run(websocket, settings)
        finally:
            app.state.on_a_call = False

    app.mount("/page", StaticFiles(directory=PAGE), name="page")
    return app


def main() -> None:
    """Serve on $PORT."""
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    # Pipecat's debug lines, and some of its warnings, quote what was said; logs must never hold that.
    loguru.logger.remove()
    loguru.logger.add(sys.stderr, level="ERROR")
    uvicorn.run(create_app(), host="0.0.0.0", port=config.get_settings().port)


def _signed_in(request: fastapi.Request) -> config.Settings:
    """The settings, for a request allowed to read what was said on calls."""
    settings = config.get_settings()
    if not auth.is_valid(request.cookies.get(auth.COOKIE), passcode=settings.passcode):
        raise fastapi.HTTPException(status_code=401, detail="Sign in first")
    return settings


def _same_origin(websocket: fastapi.WebSocket) -> bool:
    origin = websocket.headers.get("origin", "")
    return urllib.parse.urlsplit(origin).netloc == websocket.headers.get("host")
