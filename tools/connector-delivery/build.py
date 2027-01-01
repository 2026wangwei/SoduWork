"""Build and test a matching pair of unsigned connector candidates from this checkout."""

import argparse
from contextlib import suppress
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent
PYTHON = (sys.executable, "-I", "-B", "-S")
NODE = ("node", "--no-global-search-paths")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(root, *command):
    # Leave credentials, package search paths and interpreter startup hooks behind.
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot") if key in os.environ}
    env.update(HOME=str(root), USERPROFILE=str(root), TMPDIR=str(root), TEMP=str(root), TMP=str(root))
    return subprocess.check_output(command, cwd=root, env=env, stdin=subprocess.DEVNULL, timeout=180)


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def sums(files):
    return "".join(f"{checksum(data)}  {name}\n" for name, data in sorted(files.items())).encode("ascii")


def unpack(archive, target):
    # Only extract local builder outputs, never an archive supplied to this command.
    with zipfile.ZipFile(archive) as package:
        files = {}
        for name in package.namelist():
            require(name not in files and re.fullmatch(r"[a-zA-Z0-9._/-]+", name)
                    and not {"", ".", ".."}.intersection(name.split("/")), "Invalid archive entry")
            files[name] = package.read(name)
        prefixes = [""] + [name.removesuffix("SHA256SUMS") for name in files if name.endswith("/SHA256SUMS")]
        for prefix in prefixes:
            manifest = prefix + "SHA256SUMS"
            group = {name.removeprefix(prefix): data for name, data in files.items()
                     if name.startswith(prefix) and name != manifest}
            require(files.get(manifest) == sums(group), "Invalid archive checksums")
        target.mkdir()
        package.extractall(target)


def build_zip(root, name, builder):
    output = root / (name + ".zip")
    repeat = root / (name + "-repeat.zip")
    run(root, *PYTHON, builder, output)
    run(root, *PYTHON, builder, repeat)
    payload = output.read_bytes()
    require(payload == repeat.read_bytes(), "Non-reproducible " + name + " archive")
    unpack(output, root / name)
    return payload


def verify_author(author):
    def cli(*args):
        report = json.loads(run(author, *NODE, "connector.cjs", *args))
        require(report["ok"] is True and report["enabled"] is False and report["reviewRequired"] is True,
                "Unexpected author command result")
        return report

    catalog = "examples/ppm.tools.example.json"
    plan = "examples/ppm.managed.example.json"
    source = "outputs/connector-v1/connector.json"
    draft = cli("managed-prepare", catalog, plan, "examples/ppm.extended.cases.example.json")
    require(draft == json.loads((author / "outputs/connector-v1/report.json").read_bytes())
            and draft["catalog"]["warning"] == "EXAMPLE_AUTH_PLACEHOLDERS",
            "Expected an offline review worksheet")
    verified = cli("managed-check", source, catalog, "outputs/connector-v1/candidate.json")
    require(verified["catalog"] == draft["catalog"], "Worksheet does not match the catalog")
    check = cli("doctor", source, "desktop")
    replay = cli("verify", source, "examples/ppm.extended.cases.example.json", catalog, plan)
    require(draft["definition"] == check["definition"] == replay["definition"]
            and replay["steps"] == replay["tools"] == 4, "Unexpected PPM replay")
    targets = check["targets"]
    require(targets["desktop"]["route"] == "managed" and targets["managed"]["compatible"] is True
            and targets["standalone"] == {"compatible": False, "code": "AUTH_UNSUPPORTED"},
            "Unexpected PPM authorization requirements")
    return author / source, check


def verify_sdk(sdk, source, contract):
    components = json.loads((sdk / "versions.json").read_bytes())
    for component in ("connector-network-runtime", "connector-runtime"):
        version = json.loads((sdk / component / "package.json").read_bytes())["version"]
        require(components[component] == version, "SDK component version mismatch")
    examples = sdk / "connector-network-runtime/examples"
    sample = json.loads((examples / "observatory.connector.json").read_bytes())
    mcp = json.loads((examples / "observations.mcp.connector.json").read_bytes())
    databases = json.loads((sdk / "connector-runtime/drivers.json").read_bytes())
    drivers = sorted([*databases, sample["driver"], mcp["driver"]])
    discovery = json.loads(run(sdk, *NODE, "connector-sdk/example.cjs"))
    require(sample["apiVersion"] == mcp["apiVersion"] == contract and sorted(discovery["drivers"]) == drivers
            and discovery["missing"] == [{"key": "MYSQL_PASSWORD", "secret": True}]
            and any(t["name"] == "query_sql" and "transaction" in t["modes"] for t in discovery["databaseTools"])
            and discovery["verification"] == "configuration"
            and discovery["capabilities"]["driver"] == sample["driver"]
            and discovery["tools"] == [tool["name"] for tool in sample["tools"]],
            "Incompatible SDK discovery")
    run(sdk, *NODE, HERE / "check-managed.cjs", source)
    runtime = json.loads(run(sdk, *PYTHON, "connector-runtime/doctor.py", "sqlite"))
    require(runtime["ok"] and runtime["drivers"].keys() == {"sqlite"}, "Database runtime check failed")
    run(sdk, *PYTHON, "connector-runtime/example.py")
    return components, drivers, runtime["minimumPython"]


def candidate(root, native):
    author_zip = build_zip(root, "author", TOOLS / "contracts/connector-read/build_author_kit.py")
    sdk_zip = build_zip(root, "sdk", TOOLS / "connector-sdk/build.py")
    source, report = verify_author(root / "author")
    contract = json.loads(source.read_bytes())["apiVersion"]
    sdk = root / "sdk"
    components, drivers, minimum_python = verify_sdk(sdk, source, contract)
    if native:
        # Use the optional drivers installed in the selected interpreter's environment.
        subprocess.run([sys.executable, "-I", "-B", TOOLS / "connector-runtime/test_live.py",
                        "--kit", sdk / "connector-runtime", *native], check=True)

    # The author archive has a declaration API version, no independent package version.
    author_version = contract.rsplit("/", 1)[-1]
    sdk_version = json.loads((sdk / "package.json").read_bytes())["version"]
    require(re.fullmatch(r"v[0-9a-z]+", author_version) and re.fullmatch(r"\d+\.\d+\.\d+", sdk_version),
            "Invalid candidate version")
    author_name = f"SoduWork-Connector-Author-Kit-{author_version}-{checksum(author_zip)[:12]}.zip"
    sdk_name = f"SoduWork-Connector-SDK-{sdk_version}-{checksum(sdk_zip)[:12]}.zip"
    manifest = {
        "format": "soduwork.connector-delivery/v1",
        "author": {"file": author_name, "declaration": contract, "report": report["format"]},
        "sdk": {"file": sdk_name, "version": sdk_version, "components": components, "drivers": drivers,
                "databaseMinimumPython": minimum_python},
        "ppmExample": {"definition": report["definition"], "targets": report["targets"]},
    }
    files = {author_name: author_zip, sdk_name: sdk_zip,
             "compatibility.json": (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()}
    files["SHA256SUMS"] = sums(files)
    return files


def write_candidates(output, files):
    # Reserve the directory only after verification. Keep the checksums last
    # and clean up only files this invocation created if a write fails.
    output.mkdir(parents=True)
    created = []
    try:
        for name, payload in files.items():
            target = output / name
            with target.open("xb") as stream:
                created.append((target, os.fstat(stream.fileno())))
                stream.write(payload)
    except BaseException:
        for path, original in created:
            with suppress(OSError):
                if os.path.samestat(original, path.lstat()):
                    path.unlink()
        with suppress(OSError):
            output.rmdir()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New candidate directory")
    parser.add_argument("--mysqld", type=Path, help="Optional path to a trusted local MySQL test binary")
    parser.add_argument("--pg-bin", type=Path, help="Optional PostgreSQL bin directory for temporary tests")
    args = parser.parse_args()
    if args.output.exists() or args.output.is_symlink():
        parser.error("Choose a new output directory")
    native = []
    for option, value in (("--mysqld", args.mysqld), ("--pg-bin", args.pg_bin)):
        if value:
            native.extend((option, value.resolve(strict=True)))
    with tempfile.TemporaryDirectory() as scratch:
        files = candidate(Path(scratch).resolve(), native)
    write_candidates(args.output, files)
    print(f"Verified unsigned connector candidates in {args.output}")


if __name__ == "__main__":
    main()
