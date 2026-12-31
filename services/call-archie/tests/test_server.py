"""Who gets in, and the off switch."""

import fastapi
import pytest
from call_archie import server
from fastapi.testclient import TestClient

PASSCODE = "a-long-enough-test-passcode"


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """The server with a passcode set."""
    monkeypatch.setenv("CALL_ARCHIE_PASSCODE", PASSCODE)
    return TestClient(server.create_app(), base_url="https://testserver")


def closed_with(client: TestClient) -> int:
    """The code the call socket closes with."""
    with client.websocket_connect("/ws", headers={"origin": "https://testserver"}) as socket:
        with pytest.raises(fastapi.WebSocketDisconnect) as closed:
            socket.receive_text()
    return closed.value.code


def test_a_wrong_passcode_gets_no_cookie_and_no_call(client: TestClient) -> None:
    """Guessing gets nothing."""
    assert client.post("/login", json={"passcode": "guess"}).status_code == 401
    assert client.get("/me").status_code == 401
    assert closed_with(client) == server.CLOSE_NOT_SIGNED_IN


def test_a_forged_cookie_is_refused(client: TestClient) -> None:
    """An unsigned cookie is not a sign-in."""
    client.cookies.set("call_archie", "9999999999.abcdef")
    assert closed_with(client) == server.CLOSE_NOT_SIGNED_IN


def test_the_passcode_signs_in(client: TestClient) -> None:
    """The right passcode gets a cookie that works."""
    assert client.post("/login", json={"passcode": PASSCODE}).status_code == 200
    assert client.get("/me").status_code == 204


def test_switched_off_serves_no_page_and_takes_no_call(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """The off switch wins over a valid cookie."""
    client.post("/login", json={"passcode": PASSCODE})
    monkeypatch.setenv("CALL_ARCHIE_ENABLED", "false")
    assert client.get("/").status_code == 503
    assert closed_with(client) == server.CLOSE_SWITCHED_OFF


def test_saved_calls_are_only_read_signed_in(client: TestClient) -> None:
    """What was said is behind the passcode."""
    assert client.get("/calls").status_code == 401
    assert client.get("/calls/anything").status_code == 401
    assert client.get("/calls/anything/audio?start=0&end=1").status_code == 401
