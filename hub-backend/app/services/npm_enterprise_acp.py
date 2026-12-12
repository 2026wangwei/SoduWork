"""Enterprise model settings for npm-delivered ACP agents."""
from pathlib import Path

PROVIDERS = {
    "copilot": "copilot-openai-completions",
    "codebuddy": "codebuddy-openai-completions",
    "mcode": "mcode-openai-completions",
}


def configure(key: str, env: dict, llm: dict, home: Path) -> None:
    if key not in PROVIDERS:
        raise ValueError(f"Unsupported npm enterprise ACP agent: {key}")

    from .agent_execution_options import managed_effort
    effort = managed_effort(key, llm)

    if key == "mcode":
        from .enterprise_acp import ModelRouteError, write_config

        model = llm["model"]
        if "${" in model or "${" in llm["base"] or "#" in model:
            raise ModelRouteError("MiniMax Code 无法识别这个模型地址或模型标识。")
        settings = home / ".minimax"
        if settings.resolve() != settings:
            raise ModelRouteError("MiniMax Code 的配置目录指向了其他位置。")
        settings.mkdir(mode=0o700, exist_ok=True)
        for name in list(env):
            if name.upper().startswith(("MCODE_", "MAVIS_", "MINIMAX_")):
                env.pop(name)
        env.update(SODUWORK_MCODE_KEY=llm["key"] or "no-key-required",
                   MCODE_ACP_EXACT_VERSION="1", MCODE_DISABLE_TELEMETRY="1")
        selected = "custom_provider:soduwork/" + model
        model_config = {"reasoning": True, "thinking": {"effortOptions": [effort], "defaultEffort": effort}} if effort else {}
        write_config(settings, "config.yaml", {
            "defaultModel": selected, "defaultFlashModel": selected,
            "dataContribution": {"enabled": False},
            "custom_provider": {"soduwork": {
                "name": "soduwork", "kind": "custom", "enabled": True,
                "api": "openai-completions",
                "options": {"baseURL": llm["base"], "authMode": "api-key", "apiKey": "${SODUWORK_MCODE_KEY}"},
                "models": {model: model_config},
            }},
        })
        return

    if key == "codebuddy":
        from .enterprise_acp import ModelRouteError, write_config

        for name in list(env):
            if name.upper().startswith("CODEBUDDY_"):
                env.pop(name)
        env.update({
            "CODEBUDDY_CONFIG_DIR": str(home),
            "CODEBUDDY_PROJECT_CONFIG_DIR": str(home / "project"),
            "CODEBUDDY_BASE_URL": llm["base"],
            # CodeBuddy checks for a nonempty key before creating an ACP session,
            # even for a local gateway that accepts anonymous requests.
            "CODEBUDDY_API_KEY": llm["key"] or "no-key-required",
            "CODEBUDDY_MODEL": llm["model"],
            "CODEBUDDY_SMALL_FAST_MODEL": llm["model"],
            "CODEBUDDY_BIG_SLOW_MODEL": llm["model"],
            "CODEBUDDY_CODE_SUBAGENT_MODEL": llm["model"],
            "DISABLE_AUTOUPDATER": "1",
        })
        if effort:
            if "${" in llm["model"] or "${" in llm["base"]:
                raise ModelRouteError("CodeBuddy 无法识别这个模型地址或标识。")
            # The CLI accepts ACP thought_level for unknown aliases even when
            # its default transport then drops reasoning_effort on the wire.
            write_config(home, "models.json", {"models": [{
                "id": llm["model"], "name": llm["model"], "api": "openai-completions",
                "url": llm["base"].rstrip("/") + "/chat/completions", "supportsReasoning": True,
                "supportsToolCall": True, "reasoning": {"supportedEfforts": [effort]},
                "modelSettings": {"reasoning": {"effort": effort}},
            }]})
        return

    # A provider command, headers, alternate registry, or GitHub login inherited
    # from the host must not override the model selected for this session.
    for name in list(env):
        if name.upper().startswith("COPILOT_") or name.upper() in {"GH_TOKEN", "GITHUB_TOKEN"}:
            env.pop(name)
    env.update({
        "COPILOT_HOME": str(home),
        "COPILOT_OFFLINE": "true",
        "COPILOT_PROVIDER_TYPE": "openai",
        "COPILOT_PROVIDER_WIRE_API": "completions",
        "COPILOT_PROVIDER_BASE_URL": llm["base"],
        "COPILOT_PROVIDER_API_KEY": llm.get("key") or "",
        "COPILOT_MODEL": llm["model"],
    })
