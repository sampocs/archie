"""The guarded client and the image loader's per-URL rules; `httpx.MockTransport` stands in for the network only."""

from __future__ import annotations

import collections.abc
import socket

import httpx
import pytest
from archie_worker import public_fetch
from archie_worker.handlers import load_images

PUBLIC_IP = "1.1.1.1"
CHUNK_BYTES = 65_536


def _client(handler: collections.abc.Callable[[httpx.Request], httpx.Response]) -> httpx.Client:
    return public_fetch.public_client(timeout_seconds=1, headers={}, transport=httpx.MockTransport(handler))


def _ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, stream=httpx.ByteStream(b"gif"))


def _resolving_to(monkeypatch: pytest.MonkeyPatch, *addresses: str) -> None:
    infos = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0)) for address in addresses]
    monkeypatch.setattr(public_fetch.socket, "getaddrinfo", lambda *args, **kwargs: infos)


@pytest.mark.parametrize(
    "url",
    [
        "https://127.0.0.1/",
        "https://10.0.0.1/",
        "https://169.254.169.254/latest/meta-data",
        "https://[::1]/",
        "https://[64:ff9b::7f00:1]/",
        "https://[::127.0.0.1]/",
        f"http://{PUBLIC_IP}/pixel.gif",
    ],
)
def test_a_private_address_or_a_plain_http_url_is_refused_before_any_request_is_sent(url: str) -> None:
    """Loopback, private, link-local (cloud metadata) and IPv6 loopback literals, and http even to a public IP."""
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200)

    with _client(handler) as client, pytest.raises(public_fetch.RefusedAddressError):
        client.get(url)

    assert sent == []


def test_a_redirect_from_a_public_address_to_a_private_one_is_refused_on_the_second_hop() -> None:
    """The first hop is allowed and answered; the hop it redirects to is never requested."""
    seen_hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_hosts.append(request.url.host)
        return httpx.Response(302, headers={"Location": "https://10.0.0.1/internal"})

    with _client(handler) as client:
        first = client.send(client.build_request("GET", f"https://{PUBLIC_IP}/pixel.gif"))
        assert first.next_request is not None
        with pytest.raises(public_fetch.RefusedAddressError):
            client.send(first.next_request)

    assert seen_hosts == [PUBLIC_IP]


def test_a_public_address_is_loaded() -> None:
    """The guard lets a global address through, so the refusals above are about the address."""
    with _client(_ok) as client:
        assert client.get(f"https://{PUBLIC_IP}/pixel.gif").content == b"gif"


def test_a_host_is_refused_when_any_address_it_resolves_to_is_private(monkeypatch: pytest.MonkeyPatch) -> None:
    """One private answer among public ones is enough to refuse, since the connection might pick it."""
    _resolving_to(monkeypatch, PUBLIC_IP, "192.168.1.5")

    with _client(_ok) as client, pytest.raises(public_fetch.RefusedAddressError):
        client.get("https://mixed.example/pixel.gif")


def test_a_host_whose_addresses_are_all_public_is_loaded(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every resolved address global: allowed."""
    _resolving_to(monkeypatch, PUBLIC_IP, "8.8.8.8")

    with _client(_ok) as client:
        assert client.get("https://cdn.example/pixel.gif").status_code == 200


def test_a_host_that_does_not_resolve_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """A failed lookup is a refusal the loader skips, not a raw socket error."""

    def fail(*args: object, **kwargs: object) -> None:
        raise socket.gaierror("no such host")

    monkeypatch.setattr(public_fetch.socket, "getaddrinfo", fail)

    with _client(_ok) as client, pytest.raises(public_fetch.RefusedAddressError):
        client.get("https://gone.invalid/pixel.gif")


def test_a_failing_url_is_skipped_and_the_others_still_load() -> None:
    """A 404, a refused address and a good URL: only the good one counts, and nothing raises."""
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request.url.path)
        return httpx.Response(404 if request.url.path == "/missing.gif" else 200, stream=httpx.ByteStream(b"gif"))

    with _client(handler) as client:
        results = [
            load_images._load(client, url=url)
            for url in (
                f"https://{PUBLIC_IP}/missing.gif",
                "https://127.0.0.1/x.gif",
                f"https://{PUBLIC_IP}/ok.gif",
            )
        ]

    assert results == [False, False, True]
    assert requested == ["/missing.gif", "/ok.gif"]


def test_a_redirect_loop_gives_up_after_the_hop_limit_and_is_skipped() -> None:
    """More than `_MAX_REDIRECTS` redirects is a failed URL, not an error."""
    hops: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hops.append(str(request.url))
        return httpx.Response(302, headers={"Location": f"https://{PUBLIC_IP}/hop{len(hops)}"})

    with _client(handler) as client:
        assert load_images._load(client, url=f"https://{PUBLIC_IP}/start") is False

    assert len(hops) == load_images._MAX_REDIRECTS + 1


def test_a_huge_image_is_read_only_up_to_the_byte_limit() -> None:
    """The stream is abandoned at 256 KB rather than downloaded whole."""
    served = 0

    def chunks() -> collections.abc.Iterator[bytes]:
        nonlocal served
        for _ in range(1000):
            served += 1
            yield b"x" * CHUNK_BYTES

    with _client(lambda request: httpx.Response(200, content=chunks())) as client:
        assert load_images._load(client, url=f"https://{PUBLIC_IP}/big.png") is True

    assert served * CHUNK_BYTES < load_images.MAX_IMAGE_BYTES + 2 * CHUNK_BYTES


def test_a_host_with_an_over_long_label_is_skipped_without_a_request(monkeypatch: pytest.MonkeyPatch) -> None:
    """The idna codec raises UnicodeError for a 64-character label; the loader must treat it as a failed URL."""

    def encode_like_getaddrinfo(host: str, *args: object, **kwargs: object) -> None:
        # The suite's network guard replaces getaddrinfo; the real one fails in exactly this encode, before any lookup.
        host.encode("idna")

    monkeypatch.setattr(public_fetch.socket, "getaddrinfo", encode_like_getaddrinfo)
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200)

    with _client(handler) as client:
        assert load_images._load(client, url="https://" + "a" * 64 + ".example/x.gif") is False

    assert sent == []


def test_a_url_that_drips_bytes_past_its_deadline_is_abandoned(monkeypatch: pytest.MonkeyPatch) -> None:
    """httpx's timeout is per read, so the loader's own wall-clock deadline ends a slow-drip response."""
    now = [0.0]
    monkeypatch.setattr(load_images.time, "monotonic", lambda: now[0])
    served = 0

    def chunks() -> collections.abc.Iterator[bytes]:
        nonlocal served
        for _ in range(1000):
            served += 1
            now[0] += load_images._URL_DEADLINE_SECONDS / 2
            yield b"x"

    with _client(lambda request: httpx.Response(200, content=chunks())) as client:
        assert load_images._load(client, url=f"https://{PUBLIC_IP}/slow.gif") is False

    assert served == 3


def test_the_job_budget_skips_the_remaining_urls(monkeypatch: pytest.MonkeyPatch) -> None:
    """Once the first URL has used the whole budget, the others are never requested and the count is the loaded ones."""
    now = [0.0]
    monkeypatch.setattr(load_images.time, "monotonic", lambda: now[0])
    requested: list[str] = []

    def spend_the_budget() -> collections.abc.Iterator[bytes]:
        yield b"gif"
        now[0] += load_images._JOB_BUDGET_SECONDS

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request.url.path)
        return httpx.Response(200, content=spend_the_budget())

    urls = [f"https://{PUBLIC_IP}/{name}.gif" for name in ("a", "b", "c")]
    with _client(handler) as client:
        assert load_images._load_all(client, urls=urls) == 1

    assert requested == ["/a.gif"]


def test_a_redirect_body_is_never_read() -> None:
    """The 302's body is a generator that counts chunks; following by hand drops it unread, then the target loads."""
    redirect_chunks_served = 0

    def redirect_body() -> collections.abc.Iterator[bytes]:
        nonlocal redirect_chunks_served
        for _ in range(1000):
            redirect_chunks_served += 1
            yield b"x" * CHUNK_BYTES

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ok.gif":
            return httpx.Response(200, stream=httpx.ByteStream(b"gif"))
        return httpx.Response(302, headers={"Location": f"https://{PUBLIC_IP}/ok.gif"}, content=redirect_body())

    with _client(handler) as client:
        assert load_images._load(client, url=f"https://{PUBLIC_IP}/start.gif") is True

    assert redirect_chunks_served == 0


@pytest.mark.parametrize("url", ["https://xn--/a.gif", "https://xn--a/x.gif"])
def test_a_src_with_a_bad_punycode_label_is_skipped_without_raising(url: str) -> None:
    """httpx raises IDNAError (a ValueError) for these while building the request; the URL fails, not the job."""
    with _client(lambda request: httpx.Response(200, content=b"gif")) as client:
        assert load_images._load(client, url=url) is False


def test_a_redirect_to_a_bad_punycode_label_is_skipped_without_raising() -> None:
    """The same IDNAError raised while httpx builds the next hop from a redirect's Location."""
    with _client(lambda request: httpx.Response(302, headers={"Location": "https://xn--/"})) as client:
        assert load_images._load(client, url=f"https://{PUBLIC_IP}/start") is False


def test_a_src_with_an_invalid_ipv6_bracket_is_skipped_without_raising(monkeypatch: pytest.MonkeyPatch) -> None:
    """`urlsplit` raises ValueError for this; computing the host for the log must not fail the job."""

    def fail(*args: object, **kwargs: object) -> None:
        raise socket.gaierror("no such host")

    # httpx percent-encodes the bracket into a hostname, which the guard then fails to resolve.
    monkeypatch.setattr(public_fetch.socket, "getaddrinfo", fail)

    with _client(_ok) as client:
        assert load_images._load(client, url="https://[x/a.gif") is False
