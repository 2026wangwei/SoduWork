"""Shared HTTPX transport for validated provider and media destinations."""
from __future__ import annotations

import asyncio
import ipaddress
from collections.abc import Awaitable, Callable

import httpcore
import httpx
from httpcore._backends.auto import AutoBackend

Addresses = tuple[str, ...] | Callable[[str, int], Awaitable[tuple[str, ...]]]


def _unsafe_address(value: str) -> bool:
    try:
        address = ipaddress.ip_address(str(value).split("%", 1)[0])
    except ValueError:
        return True
    # ``is_private`` covers RFC1918 and the current Python definitions for
    # unique-local IPv6.  ``not is_global`` additionally rejects shared,
    # documentation and other non-routable ranges which are equally unsafe for
    # a provider result fetch.
    return bool(
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_reserved
        or address.is_unspecified
        or address.is_multicast
        or not address.is_global
    )


class _PinnedNetworkBackend(httpcore.AsyncNetworkBackend):
    """httpcore backend that connects only to the already validated IPs."""

    def __init__(self, addresses: Addresses):
        self._addresses = addresses
        self._backend = AutoBackend()

    async def connect_tcp(self, host, port, timeout=None, local_address=None,
                          socket_options=None):
        # Keep DNS and address fallback within the caller's connection budget.
        try:
            async with asyncio.timeout(timeout):
                addresses = await self._addresses(host, port) if callable(self._addresses) else self._addresses
                return await self._connect(addresses, port, timeout, local_address, socket_options)
        except TimeoutError as exc:
            raise httpcore.ConnectTimeout("Provider connection timed out") from exc

    async def _connect(self, addresses, port, timeout, local_address, socket_options):
        last_error = None
        for address in addresses:
            try:
                return await self._backend.connect_tcp(
                    address, port, timeout=timeout, local_address=local_address,
                    socket_options=socket_options)
            except Exception as exc:  # pragma: no cover - backend-specific errors
                last_error = exc
        if last_error is not None:
            raise last_error
        raise OSError("no validated network address")

    async def connect_unix_socket(self, path, timeout=None, socket_options=None):
        return await self._backend.connect_unix_socket(
            path, timeout=timeout, socket_options=socket_options)

    async def sleep(self, seconds):
        return await self._backend.sleep(seconds)


class _PinnedHTTPTransport(httpx.AsyncHTTPTransport):
    """HTTPX transport retaining the hostname for TLS while pinning TCP IPs."""

    def __init__(self, addresses: Addresses, *, limits: httpx.Limits | None = None):
        super().__init__(
            trust_env=False,
            retries=0,
            limits=limits or httpx.Limits(max_connections=1, max_keepalive_connections=0),
        )
        # AsyncHTTPTransport intentionally keeps this as a private httpcore
        # pool.  Replacing only the network backend preserves the original URL
        # (and therefore Host/SNI/certificate validation) while preventing a
        # second resolver call that could be rebound to an internal address.
        self._pool._network_backend = _PinnedNetworkBackend(addresses)
