"""Produce an offline direct database SDK from an explicit set of reviewed sources."""
import argparse
import hashlib
import json
import tempfile
import zipfile
from pathlib import Path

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
        "drivers.json", "index.cjs", "index.d.ts", "worker.py", "doctor.py",
        "example-app.cjs", "example.py", "README.md", "README.zh-CN.md",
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
DESCRIPTIONS = json.loads(read(f"{TOOLS}/tool-descriptions.json"))


def driver_manifest(kind):
    """Export connection fields and supported operations, without desktop policy or approval metadata."""
    source = json.loads(read(f"skills/mcp-tools/connectors/providers/{kind}.json"))
    if source["id"] != kind or source["category"] != "数据库":
        raise ValueError(f"Unexpected database definition: {kind}")
    # Pin the connection field set. A new host option must never enter a
    # standalone package just because it escaped a list of historical names.
    expected = REGISTRY[kind]["fields"]
    fields = [f for f in source["fields"] if f["key"] in expected]
    if [field["key"] for field in fields] != expected:
        raise ValueError(f"Review standalone connection fields for {kind}")
    transactions = REGISTRY[kind]["transactions"]
    if any(t["name"] == "query_sql" for t in source["tools"]) != REGISTRY[kind]["querySql"]:
        raise ValueError(f"Review query capability for {kind}")
    manifest = {key: source[key] for key in ("id", "name", "schemaVersion", "category", "runtimeKind")}
    manifest.update(fields=fields, tools=[])
    for tool in source["tools"]:
        if not tool["readOnly"] and tool["name"] != "database_change":
            continue  # Legacy insert aliases are superseded by database_change.
        # Share structural schemas, never host approval text or transport details.
        name = tool["name"]
        description = DESCRIPTIONS[name]
        if name == "query_sql":
            description = description["sqlite" if kind == "sqlite" else "network"]
        elif name == "database_change":
            description = description["explicit" if transactions else "native"]
        manifest["tools"].append({"name": name, "description": description,
                                  "readOnly": tool["readOnly"], "inputSchema": tool["inputSchema"]})
    return (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()


def contents():
    files = {dest: read(source) for dest, source in FILES.items()}
    files.update({f"{PACKAGE}/providers/{k}.json": driver_manifest(k) for k in PROVIDERS})
    metadata = {"name": "soduwork-connector", "private": True, "version": "0.5.0",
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
