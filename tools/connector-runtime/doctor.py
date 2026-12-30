"""Offline Python deployment check. Keep runnable on Python 3.9 for diagnostics."""
import json
from importlib.util import find_spec
from sys import argv, version_info

MINIMUM = (3, 11)
# The SDK imports SQLite and TLS modules even for a different selected driver.
RUNTIME = ("sqlite3", "_sqlite3", "ssl", "_ssl", "http")
# Top-level names only. Looking up a submodule would execute its parent package.
REQUIRED = {
    "clickhouse": (),
    "elasticsearch": (),
    "mongodb": ("pymongo", "bson"),
    "mysql": ("pymysql",),
    "postgres": ("pg8000",),
    "redis": ("redis",),
    "sqlite": (),
}
OPTIONAL = {"mongodb": ("dns", "cryptography"), "mysql": ("cryptography",)}


def _modules(names):
    return {name: find_spec(name) is not None for name in names}


def diagnose(args):
    if len(args) > 1 or (args and args[0] not in REQUIRED):
        return {"ok": False, "code": "INVALID_REQUEST"}
    report = {"minimumPython": ".".join(map(str, MINIMUM)), "pythonSupported": version_info[:2] >= MINIMUM}
    if not report["pythonSupported"]:
        return {**report, "ok": False, "code": "PYTHON_UNSUPPORTED"}
    try:
        runtime = _modules(RUNTIME)
        drivers = {
            driver: {"required": _modules(REQUIRED[driver]), "optional": _modules(OPTIONAL.get(driver, ()))}
            for driver in args or REQUIRED
        }
    except Exception:  # noqa: BLE001 - a local finder could disclose paths in its error.
        return {**report, "ok": False, "code": "DISCOVERY_FAILED"}
    ok = all(runtime.values()) and all(all(driver["required"].values()) for driver in drivers.values())
    return {**report, "runtime": runtime, "drivers": drivers, "ok": ok, "code": "OK" if ok else "MODULE_MISSING"}


if __name__ == "__main__":
    result = diagnose(argv[1:])
    print(json.dumps(result, separators=(",", ":")))
    raise SystemExit(0 if result["ok"] else 1)
