"""Bundle the two independently usable runtimes and one Node.js entry point."""
import argparse
import importlib.util
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(folder):
    spec = importlib.util.spec_from_file_location(folder, HERE.parent / folder / "build.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    return builder


def build(destination):
    db, net = load("connector-runtime"), load("connector-network-runtime")
    files = {}
    for prefix, builder in (("connector-runtime", db), ("connector-network-runtime", net)):
        # Retain each complete package, its integrity file and dependency licenses.
        files.update({f"{prefix}/{name}": data for name, data in builder.contents().items()})
    for name in ("index.cjs", "index.d.ts", "configuration.cjs", "README.md", "README.zh-CN.md", "example.cjs"):
        files["connector-sdk/" + name] = net.author.read(HERE / name)
    # Expose the same quick start at the archive root. Component links are
    # relative to the source guide in the nested directory.
    for guide in ("README.md", "README.zh-CN.md"):
        files[guide] = files["connector-sdk/" + guide].replace(b"](../connector-", b"](connector-")
    # Use the same reviewed field definitions as the extracted Python runtime.
    # The package resolves ./fields to JSON, without a checkout or a host catalog.
    providers = {name: json.loads(files[f"connector-runtime/{db.PACKAGE}/providers/{name}.json"])
                 for name in db.PROVIDERS}
    fields = {name: spec["fields"] for name, spec in providers.items()}
    files["connector-sdk/fields.json"] = (json.dumps(fields, ensure_ascii=False, indent=2) + "\n").encode()
    plans = {name: spec["tools"] for name, spec in providers.items()}
    files["connector-sdk/plans.json"] = (json.dumps(plans, ensure_ascii=False) + "\n").encode()
    files["LICENSE"] = files["connector-runtime/LICENSE"]
    files["package.json"] = net.author.package(
        name="soduwork-connector-sdk", version="0.2.0", main="./connector-sdk/index.cjs",
        types="./connector-sdk/index.d.ts")
    files["versions.json"] = (json.dumps({
        name: json.loads(files[name + "/package.json"])["version"]
        for name in ("connector-runtime", "connector-network-runtime")
    }, indent=2) + "\n").encode()
    files["SHA256SUMS"] = net.author.sums(files)
    net.publish(destination, files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory or ZIP file")
    target = parser.parse_args().output.absolute()
    build(target)
    print(target)
