"""Resolve direct-task models after the actual Agent seat has been selected."""
from __future__ import annotations

from . import agent_execution_options, ai_exec, ai_exec_route, model_catalog


class ManagedModelUnavailable(ValueError):
    """The selected managed model no longer resolves."""


def runner_model(owner, cli: str, llm: dict) -> dict:
    """Send personal routes through the Hub on every dispatch, including Agent probes."""
    if not llm.get("personalProvider"):
        return llm

    from ..config import get_settings
    from . import device_auth, model_quota, runner_enroll

    if llm.get("kind") != "openai-compat" or not model_quota.managed_runtime(cli):
        raise ManagedModelUnavailable("执行机上的个人模型需要兼容 OpenAI 的服务，请更换模型或使用组织服务")
    try:
        # Never take the proxy origin from a request header or a provider.
        hub = runner_enroll.validate_hub_url(get_settings().hub_public_url)
    except ValueError as exc:
        raise ManagedModelUnavailable("请管理员配置执行机可访问的 HUB_PUBLIC_URL 后再使用个人模型") from exc

    # Match the proxy's effective scope before signing. A subsequent turn
    # resolves the original credential owner again and gets a fresh ticket.
    route = {**llm, "quotaScope": llm["fundingScope"]}
    try:
        token, _ = device_auth.issue_proxy_ticket(
            owner, quota_runtime=cli, quota_binding=model_quota.binding(route),
            provider_id=llm["provider"], selection_name=llm.get("selectionName", ""))
    except device_auth.DeviceAuthError as exc:
        raise ManagedModelUnavailable("个人模型授权已失效，请重新登录后继续") from exc
    return {**llm, "base": hub + "/api/v1/ai-proxy/v1", "key": token}


async def prepare(session, client, ctx: dict, assignee: dict,
                  model: str = "", reasoning_effort: str = "",
                  credential_client=None, *, provider_id="") -> tuple[dict, dict]:
    cli = ai_exec_route.cli_of(str((assignee or {}).get("id") or ""))
    cli = cli or str((assignee or {}).get("cli") or "").strip().lower()
    if not cli:
        return ctx, {}  # Hosted providers own their execution configuration.
    kind = "local:" + cli
    requested = str(model or "").strip()
    native = agent_execution_options.runtime_options(kind, requested, reasoning_effort)
    if kind in agent_execution_options.GATEWAY_MODEL_KINDS:
        # A conversation may be reopened from another device.  The durable
        # handoff owns the original account/device credential scope; resolve
        # it afresh for this dispatch instead of relying on the current
        # device's in-memory or already-scrubbed configuration.
        credential_owner = credential_client or client
        wanted, provider = model_catalog.agent_choice(credential_owner, cli, requested)
        if provider_id:
            if not requested:
                raise ValueError("指定服务时必须同时选择模型")
            provider = provider_id
        # Explicit and saved Agent choices must not silently become another model
        # when their provider/key is removed. resolve() already enforces that rule.
        llm = await model_catalog.resolve(session, credential_owner, wanted, provider_id=provider, agent=cli)
        if not llm:
            if wanted:
                raise ManagedModelUnavailable("模型「%s」当前不可用，请重新选择可用模型" % wanted)
            # An empty resolution must not preserve disabled legacy credentials.
            raise ManagedModelUnavailable("当前没有可用的执行模型，请检查模型服务、密钥和启用状态")
        out = ai_exec.with_llm(ctx, runner_model(credential_owner, cli, llm))
        for key in ("cfg", "localCfg"):
            config = out.get(key) or {}
            if config.get("llm"):
                config["llm"]["quotaProvider"] = str(llm.get("provider") or "")
                config["llm"]["selectionName"] = wanted or llm["model"]
                if reasoning_effort:
                    config["llm"]["thinkingLevel"] = native["reasoningEffort"]
        out["_managedModelSelection"] = {key: str(llm.get(key) or "") for key in
                                         ("provider", "model", "configRevision", "runtimeRevision")}
        return out, native

    if provider_id:
        raise ValueError("账号型底座不使用企业模型服务")
    # Native-account Agents must not inherit or report the shared model service model.
    out = dict(ctx or {})
    out.pop("_managedModelSelection", None)
    for key in ("cfg", "localCfg"):
        if isinstance(out.get(key), dict):
            config = dict(out[key])
            config.pop("llm", None)
            out[key] = config
    return out, native
