"""Produce an offline direct database SDK from an explicit set of reviewed sources."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
TOOLS = "tools/connector-runtime"
PACKAGE = "soduwork_connector"
MODULES = (
    "database_io", "database_change", "database_drivers", "database_extra",
    "document_change", "document_insert", "health_result", "insert_schema",
    "mysql_auth", "mysql_insert", "network_query", "query_compiler",
    "sql_insert", "sqlite_query",
)
DRIVERS = ("pg8000", "PyMySQL[rsa]", "cryptography", "pymongo", "dnspython", "redis")
FILES = {
    "LICENSE": "LICENSE",
    "third-party/licenses/soduwork-legacy-MIT.txt": "third-party/licenses/soduwork-legacy-MIT.txt",
    **{name: f"{TOOLS}/{name}" for name in (
        "drivers.json", "index.cjs", "index.d.ts", "worker.py", "example-app.cjs", "example.py", "README.md", "README.zh-CN.md",
    )},
    f"{PACKAGE}/__init__.py": f"{TOOLS}/sdk.py",
    f"{PACKAGE}/connector_assets.py": f"{TOOLS}/connector_assets.py",
    **{f"{PACKAGE}/connector_{m}.py": f"hub-backend/app/services/connector_{m}.py" for m in MODULES},
}


def read(relative):
    path = ROOT / relative
    if path.resolve() != path or not path.is_file() or path.stat().st_size > 1024 ** 2:
        raise ValueError(f"Expected regular source file: {relative}")
    return path.read_bytes()


REGISTRY = json.loads(read(f"{TOOLS}/drivers.json"))
PROVIDERS = tuple(REGISTRY)


def driver_manifest(kind):
    """Export connection fields and supported operations, without desktop policy or approval metadata."""
    source = json.loads(read(f"skills/mcp-tools/connectors/providers/{kind}.json"))
    if source["id"] != kind or source["category"] != "数据库":
        raise ValueError(f"Unexpected database definition: {kind}")
    # Pin the connection field set. A new host option must never enter a
    # standalone package just because it escaped a list of historical names.
    legacy = {"ALLOW_WRITES", "READ_TABLES", "SQL_QUERY_TABLES", "REDIS_INSERT_PREFIXES",
              "MONGO_INSERT_COLLECTIONS"}
    fields = [f for f in source["fields"] if f["key"] not in legacy
              and not f["key"].endswith(("_SCOPE", "_INSERT_TABLES"))]
    if [field["key"] for field in fields] != REGISTRY[kind]["fields"]:
        raise ValueError(f"Review standalone connection fields for {kind}")
    transactions = REGISTRY[kind]["transactions"]
    if any(t["name"] == "query_sql" for t in source["tools"]) != REGISTRY[kind]["querySql"]:
        raise ValueError(f"Review query capability for {kind}")
    manifest = {key: source[key] for key in ("id", "name", "schemaVersion", "category", "runtimeKind")}
    manifest.update(fields=fields, tools=[])
    for tool in source["tools"]:
        if not tool["readOnly"] and tool["name"] != "database_change":
            continue  # Legacy insert aliases are superseded by database_change.
        description = tool["description"].replace("一次确认一项操作", "一次调用一项操作")
        if tool["name"] == "query_sql":
            description = description.replace("单独授权的", "")
        elif tool["name"] == "list_tables" and transactions:
            description = "按表名分页列出当前数据库中的普通表。每页最多 100 张，可用 offset 翻页。"
        elif tool["name"] == "database_change" and transactions:
            description = ("由调用方选择 db.autocommit(change) 单次提交，或在 db.begin() 后使用 "
                           "tx.call('database_change', change) 增删改记录，再显式提交或回滚。"
                           "结构变更须单独提交。" + description)
        manifest["tools"].append({**tool, "description": description})
    return (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()


def contents():
    files = {dest: read(source) for dest, source in FILES.items()}
    files.update({f"{PACKAGE}/providers/{k}.json": driver_manifest(k) for k in PROVIDERS})
    metadata = {"name": "soduwork-connector", "private": True, "version": "0.4.0",
                "main": "./index.cjs", "types": "./index.d.ts"}
    files["package.json"] = (json.dumps(metadata, indent=2) + "\n").encode()
    lines = read("hub-backend/requirements-runner.txt").decode("utf-8-sig").splitlines()
    drivers = [line for line in lines if line.startswith(tuple(d + op for d in DRIVERS for op in ("==", ">=")))]
    if len(drivers) != len(DRIVERS):
        raise ValueError("Review database dependency changes before building")
    files["requirements-network.txt"] = ("\n".join(drivers) + "\n").encode()
    files["SHA256SUMS"] = "".join(f"{hashlib.sha256(files[f]).hexdigest()}  {f}\n" for f in sorted(files)).encode()
    return files


def build(destination):
    """Only publish a complete directory. Never merge files into an existing deployment."""
    files = contents()
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Choose a new output directory")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as staging:
        root = Path(staging) / "kit"
        for name, data in files.items():
            output = root / name
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(data)
        root.rename(destination)


def archive(destination):
    files = contents()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_DEFLATED) as package:
        for name in sorted(files):
            entry = zipfile.ZipInfo(name)
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, files[name], compress_type=zipfile.ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory or .zip path")
    path = parser.parse_args().output.absolute()
    (archive if path.suffix == ".zip" else build)(path)
    print(path)
