"""Only use definitions shipped beside this SDK. Never search the host environment."""
import json
from pathlib import Path


def database_providers() -> Path:
    return Path(__file__).resolve().parent / "providers"


def load_provider(path: Path) -> dict:
    if path.parent != database_providers() or path.is_symlink() or path.parent.is_symlink():
        raise ValueError("Invalid database definition")
    data = json.loads(path.read_bytes())
    if (data["schemaVersion"] != 1 or data["id"] != path.stem or data["runtimeKind"] != path.stem
            or data["category"] != "数据库" or not data["fields"] or not data["tools"]):
        raise ValueError("Invalid database definition")
    return data
