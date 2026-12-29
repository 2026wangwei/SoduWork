"""Actual HTTP config/catalog/dispatch parity on isolated SQLite; no provider calls."""
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

os.environ['DATABASE_URL'] = 'sqlite+aiosqlite:///:memory:'

import httpx
from fastapi import FastAPI, HTTPException
from app.api import agents, ai_proxy
from app.config import get_settings
from app.db import get_session
from app.models import Client, ModelDef, ModelProvider, User
from app.services import cloud_turn_selection, device_auth, model_catalog, task_execution_model
from test_model_runtime import IsolatedDatabase


class AgentDefaultsTests(IsolatedDatabase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.agents = ['pi', 'opencode', 'qwen', 'codex-harness', 'dsh']
        async with self.engine.begin() as connection:
            await connection.run_sync(User.__table__.create)
        async with self.sessions() as session, session.begin():
            session.add_all([
                User(id='fixture-user', username='fixture-user'),
                Client(id='fixture', user_ref='fixture-user', auth_state='active',
                       agent_models={cli: cli + '-model' for cli in self.agents}),
                ModelProvider(id='fixture', name='Fixture', api_key='fixture-company-key',
                              base_url='http://fixture.invalid/v1'),
                *[ModelDef(id='fixture:' + name, provider_id='fixture', name=name,
                           config={'imageRouting': 'native', 'maxOutputTokens': 8192})
                  for name in ['explicit-model', *[cli + '-model' for cli in self.agents]]],
            ])
        app = FastAPI()
        app.include_router(ai_proxy.router)
        async def isolated_session():
            async with self.sessions() as session:
                yield session
        app.dependency_overrides[get_session] = isolated_session
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://fixture')
        async with self.sessions() as session:
            token, _ = device_auth.issue_session(await session.get(Client, 'fixture'))
        self.headers = {'Authorization': 'Device ' + token}

    async def asyncTearDown(self):
        await self.http.aclose()
        await super().asyncTearDown()

    async def config(self, **params):
        response = await self.http.get('/api/v1/ai-proxy/config', params=params, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_cloud_turn_uses_the_selected_provider_credential_for_a_duplicate_name(self):
        async with self.sessions() as session, session.begin():
            session.add(ModelProvider(id='second', name='Fixture', api_key='fixture-second-key',
                                      base_url='http://fixture.invalid/v1'))
            session.add(ModelDef(id='second:explicit-model', provider_id='second', name='explicit-model'))
        async with self.sessions() as session:
            client = await session.get(Client, 'fixture')
            for provider, key in [('second', 'fixture-second-key'), ('fixture', 'fixture-company-key')]:
                ctx, _ = await task_execution_model.prepare(session, client, {'cfg': {}, 'localCfg': {}},
                    {'id': 'local:pi'}, 'explicit-model', provider_id=provider)
                for config in (ctx['cfg'], ctx['localCfg']):
                    llm = config['llm']
                    self.assertEqual((llm['model'], llm['quotaProvider'], llm['key']), ('explicit-model', provider, key))
            with self.assertRaises(task_execution_model.ManagedModelUnavailable):
                await task_execution_model.prepare(session, client, {'cfg': {}}, {'id': 'local:pi'},
                                                   'explicit-model', provider_id='removed')

    async def test_personal_runner_dispatch_and_setup_use_bound_hub_tickets(self):
        provider = 'custom-fixture'
        upstream = 'https://personal.invalid/v1'
        async with self.sessions.begin() as session:
            client = await session.get(Client, 'fixture')
            client.config = {'modelProviders': [
                {'id': provider, 'personal': True, 'baseUrl': upstream}]}
            client.models = [{'providerId': provider, 'name': 'explicit-model'},
                             {'providerId': provider, 'name': 'probe-model'}]
            client.model_keys = {provider: 'fixture-private-key'}

        async def verify(route, model, *, stream=False, stale=False):
            self.assertEqual(route['base'], 'https://hub.invalid/service' + ai_proxy.PROXY_PATH)
            self.assertNotIn(upstream, str(route))
            self.assertNotIn('fixture-private-key', str(route))
            self.assertNotIn('fixture-new-key', str(route))
            body = b'data: {"choices":[]}\n\ndata: [DONE]\n\n' if stream else b'{"choices":[]}'
            output = httpx.Response(200, content=body)
            response = SimpleNamespace(read=output.aread, chunks=output.aiter_bytes, aclose=output.aclose)
            with patch.object(ai_proxy.model_transport, 'open_response', return_value=response) as send:
                result = await self.http.post(
                    ai_proxy.PROXY_PATH + '/chat/completions',
                    headers={'Authorization': 'Bearer ' + route['key']},
                    json={'model': model, 'messages': [{'role': 'user', 'content': 'hello'}], 'stream': stream})
            if stale:
                self.assertEqual(result.status_code, 409, result.text)
                send.assert_not_awaited()
                return
            self.assertEqual(result.status_code, 200, result.text)
            self.assertIn(body, result.content)
            send.assert_awaited_once()
            resolved = send.await_args.args[0]
            self.assertEqual(resolved['base'], upstream)
            self.assertEqual(resolved['provider'], provider)
            self.assertEqual(resolved['quotaScope'], 'personal')
            self.assertTrue(resolved['personalProvider'])

        with patch.object(get_settings(), 'hub_public_url', 'https://hub.invalid/service/'):
            async with self.sessions() as session:
                owner = await session.get(Client, 'fixture')
                ctx, _ = await task_execution_model.prepare(
                    session, None, {'cfg': {}, 'localCfg': {}}, {'id': 'runner:device:pi'},
                    'explicit-model', credential_client=owner, provider_id=provider)
                setup = await agents._setup_model(session, owner, 'pi', 'probe-model')
            await verify(ctx['cfg']['llm'], 'explicit-model')
            self.assertEqual(ctx['cfg']['llm'], ctx['localCfg']['llm'])
            await verify(setup, 'probe-model')

            async with self.sessions.begin() as session:
                owner = await session.get(Client, 'fixture')
                owner.model_keys = {provider: 'fixture-new-key'}
            await verify(ctx['cfg']['llm'], 'explicit-model', stale=True)
            # A follow-up from another device keeps the original credential owner.
            handoff = SimpleNamespace(
                task_id='task', phase='committed', owner_user_id='fixture-user',
                owner_client_id='fixture', source={}, receipt={},
                options={'agentId': 'pi', 'model': 'explicit-model', 'providerId': provider,
                         'targetSnapshot': {'runnerId': 'device'}})
            other = SimpleNamespace(id='other-device', user_ref='fixture-user')
            with (patch('app.services.cloud_execution_sync.require_account_cloud_task'),
                  patch('app.services.conversation_handoffs.committed_destination',
                        return_value={'id': 'runner:device:pi'})):
                async with self.sessions() as session:
                    updated = await cloud_turn_selection.prepare(session, other, ctx, handoff)
            await verify(updated['cfg']['llm'], 'explicit-model', stream=True)
            self.assertEqual(updated['cfg']['llm'], updated['localCfg']['llm'])

    async def test_personal_runner_never_falls_back_to_direct_when_proxy_unavailable(self):
        model = {'personalProvider': True, 'kind': 'openai-compat', 'model': 'test'}
        with (patch.object(get_settings(), 'hub_public_url', ''),
              patch.object(model_catalog, 'resolve_for_agent', return_value=model)):
            with self.assertRaises(HTTPException) as blocked:
                await agents._setup_model(None, None, 'pi', 'test')
            self.assertEqual(blocked.exception.status_code, 422)
        with self.assertRaises(task_execution_model.ManagedModelUnavailable):
            task_execution_model.runner_model(None, 'pi', {**model, 'kind': 'anthropic'})

    async def test_every_gateway_matches_controlled_dispatch_and_preserves_capabilities(self):
        for cli in self.agents:
            config = await self.config(agent=cli)
            self.assertTrue(config['ok'], config)
            self.assertEqual(config['model'], cli + '-model')
            self.assertEqual(config['input'], ['text', 'image'])
            self.assertEqual(config['maxOutputTokens'], 8192)
            self.assertNotEqual(config['key'], 'fixture-company-key')
            async with self.sessions() as session:
                context, _ = await task_execution_model.prepare(session,
                    await session.get(Client, 'fixture'), {'cfg': {}}, {'id': 'runner:machine:' + cli})
                self.assertEqual(context['cfg']['llm']['model'], config['model'])
        self.assertEqual((await self.config())['model'], 'pi-model')
        self.assertEqual((await self.config(agent='local:qwen'))['model'], 'qwen-model')

    async def test_explicit_override_and_missing_preferences_never_silently_swap_models(self):
        async with self.sessions() as session, session.begin():
            client = await session.get(Client, 'fixture')
            client.agent_models = {**client.agent_models, 'qwen': 'removed-model'}
        missing = await self.config(agent='qwen')
        self.assertFalse(missing['ok']); self.assertIn('removed-model', missing['reason'])
        chosen = await self.config(agent='qwen', model='explicit-model')
        self.assertTrue(chosen['ok']); self.assertEqual(chosen['model'], 'explicit-model')
        missing = await self.config(agent='pi', model='removed-explicit')
        self.assertFalse(missing['ok']); self.assertIn('removed-explicit', missing['reason'])

    async def test_account_and_unknown_runtimes_cannot_receive_gateway_defaults(self):
        for agent in ['codex', 'claude', 'unknown', 'custom-arbitrary', 'custom-acp-extra']:
            result = await self.config(agent=agent)
            self.assertFalse(result['ok']); self.assertNotIn('key', result)

    async def test_custom_acp_selector_uses_the_actual_default_not_another_agent_preference(self):
        async with self.sessions() as session, session.begin():
            client = await session.get(Client, 'fixture')
            client.agent_models = {**client.agent_models, 'pi': 'removed-pi-model',
                                   'custom-acp': 'removed-custom-preference'}
        async with self.sessions() as session:
            expected = (await model_catalog.usable(session, await session.get(Client, 'fixture')))[0]['name']
        result = await self.config(agent='custom-acp')
        self.assertTrue(result['ok'], result)
        self.assertEqual(result['model'], expected)
        self.assertNotEqual(result['key'], 'fixture-company-key')
        async with self.sessions() as session:
            owner = await device_auth.client_from_proxy_ticket(session, result['key'])
            self.assertEqual(owner.id, 'fixture')
        chosen = await self.config(agent='custom-acp', model='explicit-model')
        self.assertTrue(chosen['ok']); self.assertEqual(chosen['model'], 'explicit-model')
        unavailable = await self.config(agent='custom-acp', model='private-or-removed')
        self.assertFalse(unavailable['ok']); self.assertNotIn('key', unavailable)

    async def test_custom_acp_selector_still_requires_live_device_authorization(self):
        response = await self.http.get('/api/v1/ai-proxy/config', params={'agent': 'custom-acp'})
        self.assertEqual(response.status_code, 401)
        async with self.sessions() as session, session.begin():
            (await session.get(Client, 'fixture')).auth_state = 'revoked'
        response = await self.http.get('/api/v1/ai-proxy/config', params={'agent': 'custom-acp'}, headers=self.headers)
        self.assertIn(response.status_code, (401, 403))


if __name__ == '__main__':
    unittest.main()
