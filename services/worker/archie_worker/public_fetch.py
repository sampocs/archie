"""An HTTP client that only talks to the public internet over https.

Image URLs come from outside mail, so a hostile sender could point one at this machine's private network or a cloud
metadata address. The client refuses every request it sends, the first and each redirect hop the caller follows by
hand (it never follows redirects itself, so a redirect body is never read), unless the scheme is https and every
address the host resolves to is global. The check runs when the request is built, so DNS rebinding between
that lookup and the connection could slip past; that is accepted because only allowed senders trigger fetches and
the responses are discarded.
"""

from __future__ import annotations

import ipaddress
import socket
from collections.abc import Mapping

import httpx

_HTTPS_SCHEME = "https"


class RefusedAddressError(httpx.HTTPError):
    """The request's scheme or resolved address is not one the guarded client may reach."""


def public_client(
    *,
    timeout_seconds: float,
    headers: Mapping[str, str],
    transport: httpx.BaseTransport | None = None,
) -> httpx.Client:
    """A client that raises `RefusedAddressError` for any non-public request and never follows redirects itself.

    The caller loops over `response.next_request`, so the guard runs on each hop and no redirect body is read.
    `transport` stands in for the network in tests; the guard runs in front of it either way.
    """
    return httpx.Client(
        timeout=timeout_seconds,
        follow_redirects=False,
        headers=headers,
        transport=transport,
        event_hooks={"request": [_refuse_non_public]},
    )


_NAT64_NETWORK = ipaddress.IPv6Network("64:ff9b::/96")
_IPV4_COMPATIBLE_NETWORK = ipaddress.IPv6Network("::/96")


def _refuse_non_public(request: httpx.Request) -> None:
    if request.url.scheme != _HTTPS_SCHEME:
        raise RefusedAddressError(f"Refused a {request.url.scheme} request: only https is loaded")

    host = request.url.host
    if not host:
        raise RefusedAddressError("Refused a request with no host")

    if not all(_is_public(address) for address in _resolve(host)):
        raise RefusedAddressError(f"Refused {host}: it does not resolve to a public address")


def _is_public(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Global; a NAT64 (`64:ff9b::/96`) or IPv4-compatible (`::/96`) address is judged by its embedded IPv4."""
    embeds_ipv4 = isinstance(address, ipaddress.IPv6Address) and (
        address in _NAT64_NETWORK or address in _IPV4_COMPATIBLE_NETWORK
    )
    if embeds_ipv4:
        return ipaddress.IPv4Address(address.packed[-4:]).is_global

    return address.is_global


def _resolve(host: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    """The addresses `host` names: itself when an IP literal (no lookup needed), else everything it resolves to."""
    try:
        return [ipaddress.ip_address(host)]
    except ValueError:
        pass

    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        # UnicodeError: the idna codec rejects a label over 63 characters, which httpx itself accepts.
        raise RefusedAddressError(f"Refused {host}: it does not resolve") from error
    return [ipaddress.ip_address(info[4][0]) for info in infos]
