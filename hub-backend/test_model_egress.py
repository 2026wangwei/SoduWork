"""Offline destination-policy checks for Hub-managed personal model requests."""
import socket
import unittest
from unittest.mock import patch

from httpcore import AsyncMockStream
from httpcore._backends.auto import AutoBackend

from app.config import get_settings
from app.services import model_catalog, model_egress as egress, model_transport


BASE = "https://models.example/v1"
PUBLIC_V4 = "8.8.8.8"
PUBLIC_V6 = "2001:4860:4860::8888"


def records(*addresses):
    return [(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM,
             socket.IPPROTO_TCP, "", (ip, 443)) for ip in addresses]


class ModelEgressTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.settings = get_settings()
        self.enterContext(patch.object(self.settings, "personal_model_trusted_bases", ""))
        self.enterContext(patch.object(self.settings, "hub_public_url", ""))
        self.dns = self.enterContext(patch.object(socket, "getaddrinfo", return_value=[]))
        self.connect = self.enterContext(patch.object(AutoBackend, "connect_tcp"))
        self.addAsyncCleanup(model_transport.shutdown)

    def test_validate_before_persistence_without_dns(self):
        self.assertEqual(egress.validate_base("  " + BASE + "  "), BASE)
        maximum = BASE.ljust(400, "x")
        self.assertEqual(egress.validate_base(maximum), maximum)
        for value in (None, 123, "", maximum + "x", "file:///example", "https://",
                      "https://user@models.example/v1", "https://models.example:0",
                      BASE + "?query", BASE + "#fragment", BASE + "\n/extra",
                      "http://localhost/v1", "http://127.0.0.1/v1", "https://[::1]/v1"):
            with self.subTest(value=value), self.assertRaises(egress.DestinationDenied):
                egress.validate_base(value)
        self.dns.assert_not_called()

    def test_international_domains_use_the_same_wire_identity(self):
        domain = "https://例子.example/v1"
        wire = "https://xn--fsqu00a.example/v1"
        for url in (domain, wire):
            self.assertEqual(egress.validate_base(url), url)
        self.settings.hub_public_url = domain
        with self.assertRaises(egress.DestinationDenied):
            egress.validate_base(wire)

    async def test_resolution_failure_is_distinct_from_a_policy_denial(self):
        from app.api.ai_proxy import _proxy_error

        self.dns.side_effect = socket.gaierror("private DNS diagnostic")
        with self.assertRaises(egress.ResolutionFailed) as failure:
            await egress.resolve_addresses("models.example", 443)
        response = _proxy_error(model_transport.ModelDestinationError(failure.exception))
        self.assertEqual(response.status_code, 503)
        self.assertIn(b"model.destination.unresolved", response.body)
        self.assertNotIn(b"private DNS diagnostic", response.body)
        self.connect.assert_not_awaited()

    def test_deployment_exception_matches_only_the_approved_service(self):
        trusted = "http://127.0.0.1:8000/v1"
        self.settings.personal_model_trusted_bases = "http://127.0.0.1:8001/v1, " + trusted + "/"
        self.assertEqual(egress.validate_base(trusted), trusted)
        for other in (trusted + "0", trusted.replace("8000", "8002"),
                      trusted.replace("http:", "https:"), trusted.replace("v1", "other")):
            with self.subTest(other=other), self.assertRaises(egress.DestinationDenied):
                egress.validate_base(other)

    def test_approved_service_remains_scoped_to_its_path_and_revocable(self):
        trusted = "http://127.0.0.1:8000/v1"
        self.settings.personal_model_trusted_bases = trusted
        self.assertEqual(egress.destination(trusted, "/models"), (trusted + "/models", False))
        self.assertEqual(egress.destination(BASE, "/models"), (BASE + "/models", True))
        for path in ("models", "//other.example", "/../other"):
            with self.subTest(path=path), self.assertRaises(egress.DestinationDenied):
                egress.destination(trusted, path)
        self.settings.personal_model_trusted_bases = ""
        with self.assertRaises(egress.DestinationDenied):
            egress.destination(trusted, "/models")

    async def test_all_addresses_checked_including_mixed_families(self):
        self.dns.return_value = records(PUBLIC_V4, PUBLIC_V6, PUBLIC_V4)
        self.assertEqual(await egress.resolve_addresses("models.example", 443), (PUBLIC_V4, PUBLIC_V6))
        for values in ((), ("127.0.0.1",), ("::1",), ("192.0.2.1",), ("224.0.0.1",),
                       ("169.254.1.1",), ("100.64.0.1",), ("fc00::1",),
                       (PUBLIC_V4, "fe80::1"), ("10.0.0.1", PUBLIC_V6)):
            self.dns.return_value = records(*values)
            with self.subTest(values=values), self.assertRaises(egress.DestinationDenied):
                await egress.resolve_addresses("models.example", 443)
        self.dns.side_effect = socket.gaierror("fixture DNS failure")
        with self.assertRaises(egress.DestinationDenied):
            await egress.resolve_addresses("models.example", 443)

    async def test_hub_alias_rejected_even_with_public_ip(self):
        self.settings.hub_public_url = "https://hub.example"
        self.dns.return_value = records(PUBLIC_V4)
        with self.assertRaises(egress.DestinationDenied):
            await egress.resolve_addresses("alias.example", 443)

    async def test_denied_probe_never_sends_or_discloses_credentials(self):
        self.dns.return_value = records(PUBLIC_V4, "::1")
        result = await model_catalog.probe_personal(BASE, "fixture-key", "chat")
        self.assertFalse(result["ok"])
        self.assertNotIn("fixture-key", str(result))
        self.connect.assert_not_awaited()

    async def test_validated_ip_is_used_for_tcp_while_tls_and_http_use_service_name(self):
        self.dns.return_value = records(PUBLIC_V4)
        stream = AsyncMockStream([b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"])
        self.connect.return_value = stream
        with (patch.object(stream, "start_tls", wraps=stream.start_tls) as tls,
              patch.object(stream, "write", wraps=stream.write) as write):
            result = await model_catalog.probe_personal(BASE, "fixture-key", "chat")
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.connect.await_args.args[:2], (PUBLIC_V4, 443))
        self.assertEqual(tls.await_args.kwargs["server_hostname"], "models.example")
        self.assertIn(b"host: models.example\r\n", write.await_args_list[0].args[0].lower())
        self.dns.assert_called_once()

    async def test_probe_does_not_follow_redirects_or_disclose_upstream_details(self):
        self.dns.return_value = records(PUBLIC_V4)
        self.connect.return_value = AsyncMockStream([
            b"HTTP/1.1 302 Found\r\nLocation: https://elsewhere.example\r\n"
            b"Content-Length: 23\r\n\r\nupstream private detail"])
        result = await model_catalog.probe_personal(BASE, "fixture-key", "chat")
        self.assertFalse(result["ok"])
        self.assertNotIn("upstream private detail", str(result))
        self.connect.assert_awaited_once()

    async def test_chat_fallback_rechecks_destination_before_reconnecting(self):
        self.dns.side_effect = [records(PUBLIC_V4), records("::1")]
        self.connect.return_value = AsyncMockStream([
            b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"])
        result = await model_catalog.probe_personal(BASE, "fixture-key", "chat")
        self.assertFalse(result["ok"])
        self.assertEqual(self.dns.call_count, 2)
        self.connect.assert_awaited_once()

    async def test_personal_pool_reuses_verified_socket_and_isolates_managed_connections(self):
        self.dns.return_value = records(PUBLIC_V4)
        self.connect.return_value = AsyncMockStream([b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"] * 2)
        managed = model_transport._client()
        for _ in range(2):
            client, url = model_transport.personal_request(BASE, "/models")
            self.assertIsNot(client, managed)
            self.assertEqual((await client.get(url)).status_code, 200)
        self.connect.assert_awaited_once()
        self.dns.assert_called_once()
        await model_transport.shutdown()
        self.assertTrue(client.is_closed)
        self.assertTrue(managed.is_closed)

    async def test_transport_failure_keeps_probe_error_safe(self):
        self.dns.return_value = records(PUBLIC_V4)
        self.connect.side_effect = OSError("fixture-key and private network detail")
        result = await model_catalog.probe_personal(BASE, "fixture-key", "chat")
        self.assertFalse(result["ok"])
        self.assertTrue(result["detail"])
        self.assertNotIn("fixture-key", str(result))
        self.assertNotIn("private network detail", str(result))
        self.connect.assert_awaited_once()
