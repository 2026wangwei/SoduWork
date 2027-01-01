"""Select offline review tasks from changed sources, without changing acceptance."""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path
import subprocess

PROVIDERS = "skills/mcp-tools/connectors/"
BRIDGES = "client/main/connector-platform/builtins/"
SERVICE = "hub-backend/app/services/connector_"


def changes(root, base):
    def git(*args):
        return subprocess.check_output(
            ["git", "--no-pager", "--no-optional-locks", *args], cwd=root,
            stderr=subprocess.DEVNULL, timeout=30,
        )

    try:
        revision = git("rev-parse", "--verify", "--end-of-options", base + "^{commit}").strip().decode("ascii")
        paths = git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only",
                    "-z", revision, "--") + git("ls-files", "--others", "--exclude-standard", "-z")
    except (OSError, subprocess.SubprocessError, UnicodeError):
        raise ValueError("Could not compare the working tree with the requested local commit") from None
    return revision, [name.decode("utf-8", "replace") for name in paths.split(b"\0") if name]


def select(matrix, paths=None):
    """Conservatively include shared drivers. Only return public catalog identifiers."""
    rows = {row["provider"]: row for row in matrix["providers"]}
    database = {key for key, row in rows.items() if any(t["name"] == "database_change" for t in row["tools"])}
    pilots = {key for key, row in rows.items() if any(t["bridged"] for t in row["tools"])}
    reasons = defaultdict(set)

    def mark(keys, reason):
        for key in keys:
            reasons[key].add(reason)

    if paths is None:
        mark(pilots, "pilot")
    for path in paths or ():
        if path.startswith(PROVIDERS + "providers/") and path.endswith(".json"):
            key = Path(path).stem
            # A retired provider has no current tools. Check all remaining
            # definitions when its old path no longer identifies one of them.
            mark([key] if key in rows else rows, "definition")
        elif path.startswith(BRIDGES) and path.endswith((".cjs", ".json")):
            key = Path(path).name.split(".")[0]
            mark([key] if key in rows else pilots, "adapter")
        elif path.startswith(PROVIDERS) and path.endswith((".cjs", ".json")):
            mark(rows, "shared-runtime")
        elif path.startswith(SERVICE) and path.endswith(".py"):
            module = path[len(SERVICE):-3]
            if module.startswith("mysql_"):
                mark(["mysql"], "database")
            elif module == "sqlite_query":
                mark(["sqlite"], "database")
            elif module == "network_query":
                mark(["mysql", "postgres"], "database")
            elif module.startswith(("database", "host_", "query_", "document_", "sql_", "insert_")):
                mark(database, "database")
            else:
                mark(rows, "shared-service")
        elif path.startswith("client/main/personal-connectors/") and path.endswith(".cjs"):
            mark(rows, "personal-runtime")
        elif path.startswith("client/main/connector-platform/") and path.endswith(".cjs"):
            mark(pilots, "desktop-reader")
        elif path == "hub-backend/requirements-runner.txt":
            # The published SDK extracts its network requirements from this
            # shared lock. The path alone cannot identify the changed driver.
            mark(database, "direct-sdk")
        elif path.startswith(("tools/connector-runtime/", "tools/connector-sdk/")) and path.endswith(
                (".py", ".cjs", ".js", ".json", ".ts")):
            mark(database, "direct-sdk")

    tasks = []
    for key, row in rows.items():
        if key not in reasons or paths is None and row["quality"] == "disabled":
            continue
        tools = [t for t in row["tools"] if paths is not None or t["bridged"]]
        tasks.append({**row, "tools": tools, "reasons": sorted(reasons[key])})
    return {**matrix, "mode": "pilot-review" if paths is None else "source-impact",
            "published": False, "providers": tasks}
