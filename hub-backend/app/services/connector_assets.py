"""Runner asset placement. Standalone builds supply their own package-relative location."""
from pathlib import Path

from .connector_catalog import load_provider as load_provider


def database_providers() -> Path:
    from .skills import bundled_root
    return Path(bundled_root()) / "mcp-tools/connectors/providers"
