"""Build the direct Node.js read SDK using the same pinned validation libraries as the author kit."""
import argparse
import os
from pathlib import Path
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/contracts/connector-read"))
import build_author_kit as author  # noqa: E402

SDK = "tools/connector-network-runtime"
EXAMPLES = "docs/superpowers/plans/connector-platform"
PLATFORM = "client/main/connector-platform"
SOURCES = {
    "LICENSE": "LICENSE",
    "third-party/licenses/soduwork-legacy-MIT.txt": "third-party/licenses/soduwork-legacy-MIT.txt",
    "client/core/creation-credentials.js": "client/core/creation-credentials.js",
    "client/main/package-media-request.cjs": "client/main/package-media-request.cjs",
    f"{SDK}/index.cjs": f"{SDK}/index.cjs",
    **{file: f"{SDK}/{file}" for file in ("example.cjs", "index.d.ts", "README.md", "README.zh-CN.md")},
    **{f"{PLATFORM}/{file}": f"{PLATFORM}/{file}" for file in (
        "declaration-data.cjs", "declaration.cjs", "driver-catalog.cjs", "local-http.cjs",
        "local-mcp.cjs", "local-mcp-schema.cjs", "local-rest.cjs", "read-contract.cjs",
        "mcp-read.schema.json", "rest-read.schema.json",
    )},
    **{f"examples/{name}.json": f"{EXAMPLES}/{name}.json" for name in (
        "observatory.connector", "observations.mcp.connector", "observations.tool.example",
    )},
}


def contents():
    files = {name: author.read(ROOT / src) for name, src in SOURCES.items()}
    files.update(author.dependencies(ROOT))
    files["package.json"] = author.package(name="soduwork-connector-network", version="0.1.0",
                                           main="./index.cjs", types="./index.d.ts")
    files["index.cjs"] = f"module.exports = require('./{SDK}/index.cjs');\n".encode()
    files["SHA256SUMS"] = author.sums(files)
    return files


def build(destination):
    """Never mix SDK versions, replace an existing SDK or include local credentials."""
    publish(destination, contents())


def publish(destination, files):
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_symlink() or destination.exists():
        raise FileExistsError("Choose a fresh output path")
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        staging = Path(temp) / "sdk"
        if destination.suffix.lower() == ".zip":
            with zipfile.ZipFile(staging, "x") as archive:
                for name, data in sorted(files.items()):
                    entry = zipfile.ZipInfo(name)
                    entry.create_system = 3
                    entry.external_attr = 0o100644 << 16
                    archive.writestr(entry, data)
            os.link(staging, destination)
        else:
            for name, data in files.items():
                path = staging / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            staging.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory or .zip path")
    target = parser.parse_args().output.absolute()
    build(target)
    print(target)
