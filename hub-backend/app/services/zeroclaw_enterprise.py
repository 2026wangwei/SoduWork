"""Configure the managed ZeroClaw agent and normalize its ACP output."""
import os
import re
from pathlib import Path

PROVIDERS = {"zeroclaw": "zeroclaw-openai"}

# ZeroClaw requires both named profiles. Keep the vendor risk defaults.
# A custom OpenAI endpoint otherwise gets a textual XML tool prompt, even
# when the endpoint supports structured function calls.
_CONFIG = """schema_version = 4
[providers.models.custom.soduwork]
native_tools = {native}
[risk_profiles.default]
[runtime_profiles.default]
strict_tool_parsing = {native}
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
    profile = llm.get("capabilityProfile")
    tools = profile.get("toolCalling") if isinstance(profile, dict) else None
    unsupported = isinstance(tools, dict) and tools.get("state") == "unsupported"
    write_config_text(home, "config.toml", _CONFIG.format(native="false" if unsupported else "true"))


class Turn:
    """Quirks of the 0.9 ACP stream, scoped to a single prompt."""

    def __init__(self, cwd):
        self.cwd = cwd
        self.thought_tail = ""
        self._writes: dict[str, str] = {}
        self._failed: dict[str, str] = {}

    def thought(self, delta: str) -> None:
        self.thought_tail = (self.thought_tail + delta)[-32:]

    def defer(self) -> bool:
        # A bare fence at the thought/message boundary can be split over
        # many deltas. Do not stream that one candidate before checking it.
        return self.thought_tail.rstrip().split("\n")[-1].strip() == "```"

    def is_draft(self, text: str) -> bool:
        # Only drop an unfinished, line-by-line tool draft that continued
        # across the boundary. A normal fenced answer must survive verbatim.
        return (self.defer() and text.startswith(("```\n", "```\r\n"))
                and "```" not in text[3:]
                and re.search(r"(?m)^(?:L[0-9]+[ \t]+`[^\r\n]*`[ \t]*\r?\n){2}L[0-9]+[ \t]+`", text) is not None)

    @property
    def write_failure(self) -> str:
        return next(iter(self._failed.values()), "")

    def tool_event(self, update: dict) -> dict:
        # ZeroClaw also sends "completed" for a denied or blocked file_write.
        # Inspect only the write receipt, never arbitrary file or shell output.
        if update.get("name") != "file_write":
            return update
        call = update.get("toolCallId")
        if update.get("sessionUpdate") == "tool_call":
            args = update.get("rawInput")
            path = args.get("path") if isinstance(args, dict) else None
            if isinstance(call, str) and call and isinstance(path, str) and path:
                self._writes[call] = os.path.normcase(os.path.normpath(os.path.join(self.cwd, path)))
            return update
        raw = update.get("rawOutput")
        if update.get("status") != "completed" or not isinstance(raw, str):
            return update
        target = self._writes.pop(call, "") if isinstance(call, str) else ""
        if raw.startswith(("Denied by user.", "Error: ")):
            self._failed[target] = ("文件写入未获授权，本次写入没有执行。" if raw.startswith("Denied by user.")
                                    else "ZeroClaw 写入文件失败，请检查工作区相对路径和工具回执。")
            return {**update, "status": "failed"}
        if target and raw.startswith("Written "):
            self._failed.pop(target, None)
        return update
