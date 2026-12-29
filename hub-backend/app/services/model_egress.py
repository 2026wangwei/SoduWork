"""Destination policy for personal providers executed by the Hub."""
from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
from urllib.parse import urlsplit

import httpx
from pydantic import HttpUrl

from ..config import get_settings
from .pinned_http import _unsafe_address


class DestinationDenied(ValueError):
    """A safe message that never includes a URL or credentials."""


class ResolutionFailed(DestinationDenied):
    """A lookup failure blocks the request but can be retried."""


_INVALID = "请填写有效的 HTTP(S) 模型服务地址，不含账号、查询参数或片段，最多 400 个字符"
_DENIED = "个人模型服务地址不在允许的访问范围内，请使用公网服务或联系管理员"
_UNRESOLVED = "无法验证模型服务地址，请检查域名解析后重试"


def _hub_host() -> str:
    try:
        return httpx.URL(get_settings().hub_public_url).raw_host.decode("ascii").rstrip(".").lower()
    except (ValueError, httpx.InvalidURL):
        raise DestinationDenied(_DENIED) from None


def _literal(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


_PRIVATE_RANGES = tuple(ipaddress.ip_network(network) for network in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7",
))


def _trusted(base: str) -> bool:
    # Only exact IP-literal service bases may opt in. Never trust DNS names,
    # provider IDs, model funding scope or a client-supplied approval flag.
    approved = get_settings().personal_model_trusted_bases.split(",")
    return any(base.rstrip("/") == value.strip().rstrip("/") for value in approved)


def validate_base(value: object) -> str:
    """Validate both writes and historical values, without DNS on the save path."""
    base = value.strip() if isinstance(value, str) else ""
    if (not base.startswith(("http://", "https://")) or len(base) > 400
            or re.search(r"[\s\x00-\x1f\x7f\\?#]", base)
            or re.search(r"/(?:\.|%2e){1,2}(?:/|$)", base, re.I)):
        raise DestinationDenied(_INVALID)
    try:
        parsed = urlsplit(base)
        wire = httpx.URL(base)
        normalized = HttpUrl(base)
        host = wire.raw_host.decode("ascii").lower().rstrip(".")
        if (not host or not parsed.hostname or parsed.port == 0 or parsed.netloc.endswith(":")
                or "@" in parsed.netloc or "%" in parsed.netloc
                or host != (normalized.host or "").strip("[]").lower().rstrip(".")):
            raise ValueError
    except (ValueError, httpx.InvalidURL):
        raise DestinationDenied(_INVALID) from None
    if host in {_hub_host(), "localhost", "metadata", "metadata.google.internal",
                "host.docker.internal"} or host.endswith(".localhost"):
        raise DestinationDenied(_DENIED)
    literal = _literal(host)
    if literal is not None and _unsafe_address(host):
        eligible = literal.is_loopback or any(literal in network for network in _PRIVATE_RANGES)
        if not eligible or not _trusted(base):
            raise DestinationDenied(_DENIED)
    return base


def destination(base: str, path: str) -> tuple[str, bool]:
    """Return a URL and whether it requires the public-only connection pool."""
    base = validate_base(base)
    if not path.startswith("/") or path.startswith("//") or re.search(r"[\x00-\x1f\x7f\\#]", path):
        raise DestinationDenied(_INVALID)
    host = httpx.URL(base).host
    # For an approved non-public endpoint require a literal host and keep
    # user-configured media paths inside the operator's fixed service prefix.
    private = _literal(host) is not None and _unsafe_address(host)
    if private and re.search(r"(?:^|/)\.{1,2}(?:/|$)|%(?:2e|2f|5c|25)", path.split("?", 1)[0], re.I):
        raise DestinationDenied(_DENIED)
    return base.rstrip("/") + path, not private


async def _addresses(host: str, port: int) -> tuple[str, ...]:
    literal = _literal(host)
    if literal is not None:
        return (str(literal),)
    try:
        records = await asyncio.to_thread(socket.getaddrinfo, host, port, socket.AF_UNSPEC, socket.SOCK_STREAM)
        addresses = tuple(dict.fromkeys(str(ipaddress.ip_address(row[4][0])) for row in records))
    except (OSError, ValueError, TypeError, IndexError, KeyError):
        raise ResolutionFailed(_UNRESOLVED) from None
    if not addresses:
        raise ResolutionFailed(_UNRESOLVED)
    return addresses


async def resolve_addresses(host: str, port: int) -> tuple[str, ...]:
    """Called on each new TCP connection, including reconnects after keepalive."""
    addresses = await _addresses(host, port)
    if any(_unsafe_address(ip) for ip in addresses):
        raise DestinationDenied(_DENIED)
    hub = _hub_host()
    if hub and not set(addresses).isdisjoint(await _addresses(hub, port)):
        raise DestinationDenied(_DENIED)
    return addresses
