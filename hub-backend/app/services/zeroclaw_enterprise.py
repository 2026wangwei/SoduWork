"""Configure the sole ZeroClaw ACP agent with the model assigned to the Runner."""
from pathlib import Path

PROVIDERS = {"zeroclaw": "zeroclaw-openai"}

# ZeroClaw requires both named profiles to dispatch an agent. Their empty
# tables retain the vendor defaults. A single configured agent is selected
# automatically on ACP session/new.
_CONFIG = """schema_version = 4
[providers.models.custom.soduwork]
[risk_profiles.default]
[runtime_profiles.default]
[agents.soduwork]
enabled = true
risk_profile = "default"
runtime_profile = "default"
model_provider = "custom.soduwork"
"""
_PROVIDER_ENV = "ZEROCLAW_providers__models__custom__soduwork__"


def restore_windows_provider_names(env: dict) -> None:
    # Python uppercases inherited Windows keys. ZeroClaw enumerates the names
    # with their original spelling to build its case-sensitive provider table.
    for field in ("uri", "model", "api_key"):
        name = _PROVIDER_ENV + field
        if name.upper() in env:
            env[name] = env.pop(name.upper())


def configure(key: str, env: dict, llm: dict, home: Path) -> None:
    from .enterprise_acp import write_config_text

    if key not in PROVIDERS:
        raise ValueError("Unsupported ZeroClaw adapter")
    env["ZEROCLAW_CONFIG_DIR"] = str(home)
    env["ZEROCLAW_DATA_DIR"] = str(home / "data")
    env[_PROVIDER_ENV + "uri"] = llm["base"]
    env[_PROVIDER_ENV + "model"] = llm["model"]
    if llm["key"]:
        env[_PROVIDER_ENV + "api_key"] = llm["key"]
    else:
        env.pop(_PROVIDER_ENV + "api_key", None)
    write_config_text(home, "config.toml", _CONFIG)
