"""Issuer-only and public-client deployments with synthetic metadata servers."""
import json
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from app.services import connector_oauth as oauth, managed_bindings as policies, managed_oauth as protocol
from test_managed_bindings import ResourceFixture


class ClientMetadata(ResourceFixture):
    path = "/api/v1/mcp-servers/oauth/managed-client.json"

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.cfg.connector_self_service_enabled = False
        self.item.pop("personalHeader")
        self.item.update(flow=policies.USER, issuerRef="company", clientRegistration="metadata", scopes=["items.read"])
        self.issuer.update(discovery="mcp")
        self.server = {
            "issuer": self.issuer["issuer"], "authorization_endpoint": self.issuer["authorizationUrl"],
            "token_endpoint": self.issuer["tokenUrl"], "revocation_endpoint": self.issuer["revocationUrl"],
            "registration_endpoint": "https://other.example/register",
            "client_id_metadata_document_supported": True, "token_endpoint_auth_methods_supported": ["none"],
            "authorization_response_iss_parameter_supported": True, "code_challenge_methods_supported": ["S256"],
            "response_types_supported": ["code"],
        }
        resource = {"resource": self.item["url"], "authorization_servers": [self.issuer["issuer"]]}

        def metadata(url, *, metadata):
            self.assertIs(metadata, True)
            return {"https://resource.example/.well-known/oauth-protected-resource/mcp": resource,
                    "https://accounts.example/.well-known/oauth-authorization-server": dict(self.server)}[url]

        self.request = self.enterContext(patch.object(protocol, "_request", side_effect=metadata))
        self.deploy()

    def deploy(self, version=2, **changes):
        Path(self.cfg.connector_bindings_file).write_text(json.dumps({
            "schemaVersion": version, "authorizationServers": {"company": self.issuer},
            "bindings": [{**self.item, **changes}]}))

    async def test_document_is_public_but_only_uses_deployment_origin(self):
        self.assertEqual(policies.check_deployment(), 1)
        with patch.object(policies, "secret", side_effect=AssertionError("No secret access")):
            reply = await self.http.get(self.path, params={"redirect_uri": "https://other.example"},
                                        headers={"Host": "other.example", "X-Forwarded-Host": "other.example"})
        self.assertEqual(reply.status_code, 200)
        self.assertEqual(reply.headers["content-type"], "application/json")
        self.assertEqual(reply.json(), {
            "client_id": self.cfg.hub_public_url + self.path, "client_name": "SoduWork",
            "redirect_uris": [self.cfg.hub_public_url + "/api/v1/mcp-servers/oauth/callback"],
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
            "token_endpoint_auth_method": "none", "token_endpoint_auth_methods_supported": ["none"]})
        self.assertEqual((await self.http.get("/api/v1/mcp-servers/oauth/client.json")).status_code, 404)
        published = Path(self.cfg.connector_bindings_file)
        data = json.loads(published.read_text())
        data["bindings"].insert(0, {**self.item, "id": "other", "issuerRef": "missing"})
        published.write_text(json.dumps(data))
        self.assertEqual((await self.http.get(self.path)).json(), reply.json())
        self.deploy(clientId="public-app", clientRegistration="registered")
        self.assertEqual((await self.http.get(self.path)).status_code, 404)
        self.request.assert_not_awaited()

    async def test_client_identity_requires_opt_in_and_public_pkce(self):
        for changes in ({"version": 1}, {"clientId": "other"}, {"clientSecretRef": "DEMO"},
                        {"flow": policies.SERVICE}, {"tokenAuth": "client_secret_basic", "clientSecretRef": "DEMO"},
                        {"transport": "httpsApi", "tools": [{**self.tool, "path": "/items"}]},
                        {"clientRegistration": "auto"}, {"clientRegistration": "registered"}):
            self.deploy(**changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                policies.check_deployment()
        for mode in ("oidc", "auto", "none"):
            self.issuer.update(discovery=mode)
            self.deploy()
            with self.assertRaises(ValueError):
                policies.check_deployment()
        self.issuer.update(discovery="mcp")
        self.deploy()
        for url in ("http://localhost", "https://hub.example?x", "https://user@hub.example"):
            self.cfg.hub_public_url = url
            with self.assertRaises(ValueError):
                policies.check_deployment()
            self.assertEqual((await self.http.get(self.path)).status_code, 404)
        self.request.assert_not_awaited()

    async def test_pins_do_not_bypass_capability_or_allow_dynamic_registration(self):
        original = self.server.copy()
        for value in (False, "true", 1, None):
            self.server = {**original, "client_id_metadata_document_supported": value}
            self.assertFalse((await self.providers())[0]["available"])
        for methods in (["client_secret_basic"], [], "none", None):
            self.server = {**original, "token_endpoint_auth_methods_supported": methods}
            self.assertFalse((await self.providers())[0]["available"])
        self.server = original
        self.server.pop("client_id_metadata_document_supported")
        self.assertFalse((await self.providers())[0]["available"])
        self.deploy(clientRegistration="registered", clientId="existing-client")
        self.assertEqual((await self.providers())[0]["clientId"], "existing-client")
        self.exchange.assert_not_awaited()

    async def test_start_and_callback_each_recheck_registration(self):
        entry, = await self.providers()
        server = {"revision": entry["revision"]}
        body = {"provider": entry["id"], "connectorId": "one", "server": server}
        for extra in ({"clientId": "other"}, {"clientRegistration": "registered"}, {}):
            if not extra:
                self.server["client_id_metadata_document_supported"] = False
            denied = await self.req("POST", "/mcp-servers/oauth/start", "alice",
                                    json={**body, "server": {**server, **extra}})
            self.assertEqual(denied.status_code, 400, denied.text)
            self.assertNotIn("authorizationUrl", denied.text)
        self.server["client_id_metadata_document_supported"] = True
        started = await self.begin()
        query = parse_qs(urlsplit(started["authorizationUrl"]).query)
        self.assertEqual(query["client_id"], [self.cfg.hub_public_url + self.path])
        self.assertEqual(query["redirect_uri"], [entry["redirectUri"]])
        self.server["client_id_metadata_document_supported"] = False
        self.assertEqual((await self.callback(started))["state"], "needs_auth")
        self.exchange.assert_not_awaited()

    async def test_renewal_and_revocation_keep_same_public_client(self):
        claims = await self.connect()
        expected = self.cfg.hub_public_url + self.path
        self.assertEqual(self.exchange.call_args.args[0]["clientId"], expected)
        with patch.object(oauth, "now", return_value=oauth.now() + 2000):
            await self.call(claims, page=1)
        app, _, grant = self.exchange.call_args.args
        self.assertEqual(app["clientId"], expected)
        self.assertEqual(grant["grant_type"], "refresh_token")
        result = await self.req("DELETE", "/mcp-servers/one", "alice")
        self.assertTrue(result.json()["upstreamRevoked"])
        self.assertEqual(self.revoked.call_args.args[0]["clientId"], expected)
        with self.assertRaises(ValueError):
            await self.call(claims)


class Discovery(ResourceFixture):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.base = "https://accounts.example/realms/staff"
        self.issuer = {"issuer": self.base}
        self.use_api()
        self.metadata = {
            "issuer": self.base,
            "authorization_endpoint": self.base + "/protocol/openid-connect/auth",
            "token_endpoint": self.base + "/protocol/openid-connect/token",
            "revocation_endpoint": self.base + "/protocol/openid-connect/revoke",
            "code_challenge_methods_supported": ["S256"],
            "response_types_supported": ["code"],
            "authorization_response_iss_parameter_supported": True,
        }
        self.request = self.enterContext(patch.object(protocol, "_request", return_value=self.metadata))

    async def test_offline_loading_and_issuer_only_login(self):
        self.assertEqual(policies.check_deployment(), 1)
        view = (await self.req("GET", "/mcp-servers?conversation=true", "alice")).json()
        self.assertEqual(set(view["managedBindings"][0]), {"id", "actor", "label", "environment"})
        self.assertFalse(await self.providers("bob"))
        self.request.assert_not_awaited()
        entry, = await self.providers()
        self.assertTrue(entry["available"])
        self.assertEqual(entry["authorizationUrl"], self.metadata["authorization_endpoint"])
        self.assertNotIn("tokenUrl", entry)
        self.request.assert_awaited_once_with(self.base + "/.well-known/openid-configuration", metadata=True)
        started = await self.begin()
        self.assertEqual(urlsplit(started["authorizationUrl"]).path, "/realms/staff/protocol/openid-connect/auth")
        self.assertEqual((await self.callback(started, self.base))["state"], "connected")
        app, url, _ = self.exchange.call_args.args
        self.assertEqual(url, self.metadata["token_endpoint"])
        self.assertEqual(app["revocationUrl"], self.metadata["revocation_endpoint"])
        self.assertTrue(all(call.kwargs == {"metadata": True} for call in self.request.await_args_list))

    async def test_auto_falls_back_only_on_missing_document(self):
        self.request.side_effect = [oauth.AuthorizationUnavailable("offline"), protocol._NotFound(), self.metadata]
        unavailable, = await self.providers()
        self.assertFalse(unavailable["available"])
        self.assertEqual(unavailable["url"], self.item["url"])
        self.assertEqual(self.request.await_count, 1)
        self.assertTrue((await self.providers())[0]["available"])
        self.request.assert_awaited_with("https://accounts.example/.well-known/oauth-authorization-server/realms/staff",
                                         metadata=True)

    async def test_discovery_cannot_cross_tenants_or_weaken_pins(self):
        for override in (
                {"token_endpoint": "https://other.example/realms/staff/token"},
                {"authorization_endpoint": self.base + "-other/auth"},
                {"revocation_endpoint": self.base + "/../other/revoke"},
                {"token_endpoint": self.base + "/%252e%252e/other"},
                {"issuer": self.base + "-other"},
                {"code_challenge_methods_supported": ["plain"]},
                {"authorization_response_iss_parameter_supported": False}):
            with self.subTest(override=override):
                self.request.return_value = {**self.metadata, **override}
                entry, = await self.providers()
                self.assertFalse(entry["available"])
                self.assertNotIn("revision", entry)
        self.request.return_value = self.metadata
        self.issuer["authorizationUrl"] = self.base + "/pinned"
        self.publish()
        self.assertFalse((await self.providers())[0]["available"])
        self.issuer["discovery"] = "none"
        self.publish()
        with self.assertRaises(ValueError):
            policies.check_deployment()
        self.exchange.assert_not_called()

    async def test_rotation_between_authorization_and_callback_stops_exchange(self):
        started = await self.begin()
        self.request.return_value = {**self.metadata, "token_endpoint": self.base + "/new/token"}
        self.assertNotEqual((await self.callback(started, self.base))["state"], "connected")
        self.exchange.assert_not_called()

    async def test_mcp_resource_must_name_the_approved_issuer(self):
        self.issuer["discovery"] = "mcp"
        self.publish()
        protected = {"resource": self.item["url"], "authorization_servers": [self.base]}
        self.request.side_effect = [{**protected, "authorization_servers": ["https://other.example"]},
                                    protected, self.metadata]
        self.assertFalse((await self.providers())[0]["available"])
        self.assertTrue((await self.providers())[0]["available"])
        self.assertEqual(self.request.await_count, 3)

    async def test_service_flow_requires_only_registered_token_endpoint(self):
        self.item.update(flow=policies.SERVICE, clientSecretRef="DEMO", tokenAuth="client_secret_basic")
        self.tool.update(scope="resource", fixed={})
        self.publish()
        self.request.return_value = {"issuer": self.base, "token_endpoint": self.base + "/client",
                                     "grant_types_supported": ["client_credentials"]}
        self.assertEqual((await self.begin())["state"], "connected")
        self.assertEqual(self.exchange.call_args.args[1], self.base + "/client")

    async def test_oidc_userinfo_receives_no_business_headers(self):
        self.item.pop("identityUrl")
        self.item.pop("identityPath")
        self.item.update(identitySource="oidc", scopes=["openid", "items.read"])
        self.metadata.update(userinfo_endpoint=self.base + "/protocol/openid-connect/userinfo",
                             token_endpoint_auth_methods_supported=["client_secret_basic", "client_secret_post"])
        self.publish()
        self.assertEqual(policies.check_deployment(), 1)
        with patch.object(protocol, "get_json", return_value={"sub": "user-123"}) as get:
            started = await self.begin()
            result = await self.callback(started, self.base)
            self.assertEqual(result["state"], "connected", result)
            get.assert_awaited_once_with(self.metadata["userinfo_endpoint"], {"Authorization": "Bearer synthetic-access"})
            self.assertNotIn("clientSecret", self.exchange.call_args.args[0])
        # An identity source cannot be supplied by a draft or mixed with the resource's identity URL.
        self.item.update(identityUrl="https://resource.example/me", identityPath=["id"])
        self.publish()
        with self.assertRaises(ValueError):
            policies.check_deployment()
        self.item.pop("identityUrl")
        self.item.pop("identityPath")
        self.item.update(scopes=["items.read"])
        self.publish()
        with self.assertRaises(ValueError):
            policies.check_deployment()

    async def test_no_cross_realm_userinfo_or_confidential_auth_downgrade(self):
        self.item.pop("identityUrl")
        self.item.pop("identityPath")
        self.item.update(identitySource="oidc", scopes=["openid", "items.read"])
        self.publish()
        self.metadata.update(userinfo_endpoint="https://accounts.example/realms/untrusted/userinfo")
        self.assertFalse((await self.providers())[0]["available"])
        self.metadata.update(userinfo_endpoint=self.base + "/userinfo",
                             token_endpoint_auth_methods_supported=["client_secret_post"])
        self.item.update(clientSecretRef="DEMO", tokenAuth="client_secret_basic")
        self.publish()
        self.assertFalse((await self.providers())[0]["available"])
        self.exchange.assert_not_called()
