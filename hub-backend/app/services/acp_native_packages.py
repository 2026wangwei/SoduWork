"""Install reviewed ACP releases into the selected Runner only after an explicit request."""
from __future__ import annotations

import json
import platform
import re
import shutil
import stat
import sys
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit


def _data_root():
    # local_base constructs the ACP profiles during import.
    from .local_base import _data_root as runner_data_root
    return runner_data_root()


_LOCK = threading.RLock()
_DOWNLOAD_LIMIT = 512 * 1024 * 1024
_EXTRACT_LIMIT = 1024 * 1024 * 1024
_SYSTEMS = {"win32": "windows", "linux": "linux", "darwin": "macos"}
_ARCHES = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}


def platform_key():
    return _SYSTEMS.get(sys.platform, "") + "-" + _ARCHES.get(platform.machine().lower(), "")


def _entry(value):
    if not isinstance(value, str) or not value or "\\" in value or re.search(r'[<>:"|?*\x00-\x1f]', value):
        raise ValueError("Invalid ACP package path")
    for part in value.split("/"):
        if not part or part in {".", ".."} or part.endswith((" ", ".")) or PureWindowsPath(part).is_reserved():
            raise ValueError("Invalid ACP package component")
    return value


def validate_release(release):
    version = release.get("version") if isinstance(release, dict) else None
    if not isinstance(version, str) or not re.fullmatch(r"[0-9][0-9A-Za-z.+-]{0,63}", version):
        raise ValueError("Invalid ACP release version")
    assets = release.get("platforms")
    if not isinstance(assets, dict) or not assets:
        raise ValueError("Missing ACP release platforms")
    for target, asset in assets.items():
        if not re.fullmatch(r"(linux|macos|windows)-(arm64|x64)", target) or not isinstance(asset, dict):
            raise ValueError("Invalid ACP release platform")
        url = urlsplit(asset.get("url", ""))
        if (url.scheme != "https" or not url.hostname or url.username or url.password
                or url.fragment or not re.fullmatch(r"[0-9a-f]{64}", str(asset.get("sha256", "")))
                or asset.get("format") not in {"file", "zip"}):
            raise ValueError("Invalid ACP release artifact")
        _entry(asset.get("entry"))


def asset_for(spec):
    return (spec.get("nativeRelease") or {}).get("platforms", {}).get(platform_key())


def _root(key):
    from ..agent_catalog import valid_runtime_id
    if not valid_runtime_id(key):
        raise ValueError("Invalid Agent id")
    base = Path(_data_root()).resolve()
    path = base / "agents" / key
    if path.resolve() != path:
        raise ValueError("Unexpected ACP installation directory")
    return path


def _receipt(root):
    try:
        record = json.loads((root / "active.json").read_text(encoding="utf-8"))
        if (not isinstance(record, dict) or not isinstance(record.get("version"), str)
                or not re.fullmatch(r"release-[a-f0-9]{32}", record["directory"])):
            return None
        exe = root / record["directory"] / _entry(record["entry"])
        if exe.resolve() == exe:
            return exe, record
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def current(key, spec):
    active = _receipt(_root(key)) if spec.get("nativeRelease") else None
    return (str(active[0]), active[1]["version"]) if active and active[0].is_file() else None


def owns_install(key):
    return _receipt(_root(key)) is not None


def _unpack(archive, dest):
    with zipfile.ZipFile(archive) as package:
        members = package.infolist()
        if len(members) > 12000 or sum(row.file_size for row in members) > _EXTRACT_LIMIT:
            raise ValueError("ACP package exceeds the extraction limit")
        for row in members:
            path = dest / _entry(row.filename.removesuffix("/"))
            if stat.S_IFMT(row.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError("Unsupported ACP package entry")
            if row.is_dir():
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                with package.open(row) as src, path.open("xb") as dst:
                    shutil.copyfileobj(src, dst)


def manage(key, spec, action, say, probe):
    from .managed_agents import _atomic_json, _download
    asset = asset_for(spec)
    if not asset and action != "uninstall":
        return False, "当前执行机没有匹配的受管安装包。请查看厂商安装说明。"
    root = _root(key)
    version = spec["nativeRelease"]["version"]
    with _LOCK:
        if action == "check":
            installed = current(key, spec)
            return True, f"受管版本 {version}；当前安装版本 {installed[1] if installed else '未安装'}"
        if action == "uninstall":
            # Only these directories inside the Runner's own store belong to our installer.
            receipt = _receipt(root)
            active_name = receipt[1]["directory"] if receipt else None
            for directory in sorted(root.glob("release-*"), key=lambda path: path.name == active_name):
                if re.fullmatch(r"release-[0-9a-f]{32}", directory.name) and directory.resolve() == directory:
                    shutil.rmtree(directory)
            (root / "active.json").unlink(missing_ok=True)
            return True, "已卸载 Runner 管理的程序。"
        if action not in {"install", "update"}:
            raise ValueError("Unsupported ACP installation action")
        active = _receipt(root)
        if (active and active[0].is_file() and active[1].get("sha256") == asset["sha256"] and active[1].get("version") == version
                and not probe(str(active[0]))):
            return True, f"版本 {version} 已安装并通过 ACP 握手。"
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="setup-", dir=root) as temp:
            stage = Path(temp)
            payload, contents = stage / "payload", stage / "contents"
            contents.mkdir()
            _download(asset["url"], payload, asset["sha256"], say, name=key, max_bytes=_DOWNLOAD_LIMIT)
            exe = contents / asset["entry"]
            if asset["format"] == "zip":
                _unpack(payload, contents)
            else:
                exe.parent.mkdir(parents=True, exist_ok=True)
                payload.replace(exe)
            if not exe.is_file():
                raise ValueError("安装包缺少声明的 ACP 程序。")
            exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
            if issue := probe(str(exe)):
                return False, issue
            # Existing sessions can still use their original executable and its sidecar files.
            directory = root / ("release-" + uuid.uuid4().hex)
            contents.rename(directory)
            try:
                _atomic_json(root / "active.json", {"directory": directory.name, "entry": asset["entry"],
                                                    "version": version, "sha256": asset["sha256"]})
            except OSError:
                shutil.rmtree(directory)
                raise
    return True, f"已安装 {version} 并通过 ACP 握手。请按厂商要求登录，再测试对话。"
