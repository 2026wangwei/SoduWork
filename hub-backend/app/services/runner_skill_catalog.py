"""Give every Runner segment a bounded, readable index of its selected skills."""
import hashlib
import json
import os
from pathlib import Path
import tempfile

from . import skill_read_scope


def _publish(archive, kind, filename, data):
    from .plugin_resources import _no_links
    root = Path(archive)
    directory = root / kind / hashlib.sha256(data).hexdigest()
    file = directory / filename
    _no_links(root, file)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    _no_links(root, file)
    if not file.is_file() or file.stat().st_size != len(data) or file.read_bytes() != data:
        # Concurrent segments may have the same index. Readers see complete bytes.
        with tempfile.NamedTemporaryFile(dir=directory.parent, delete=False) as tmp:
            staging = Path(tmp.name)
            try:
                tmp.write(data)
            except BaseException:
                tmp.close()
                staging.unlink(missing_ok=True)
                raise
        try:
            _no_links(root, file)
            os.replace(staging, file)
        finally:
            staging.unlink(missing_ok=True)
    return file


def scope_file(archive, scope):
    data = json.dumps(scope.payload(), separators=(",", ":")).encode("utf8")
    return str(_publish(archive, "skill-read-scopes", "scope.json", data))


def for_launch(run, archive):
    scope = skill_read_scope.channel_scope(run)
    selected = run.get("skillSelection") or []
    if not selected or run.get("cli") == "pi":
        return "", skill_read_scope.ReadScope()
    roots = {row["path"] for row in scope.payload()}
    rows = [{"name": row["name"], "description": row.get("description") or "",
             "file": os.path.join(row["path"], "SKILL.md")}
            for row in selected if row.get("path") in roots]
    if not rows:
        return "", skill_read_scope.ReadScope()
    instruction = "本轮已启用的技能如下。根据当前请求匹配名称和说明，先读取相关 SKILL.md，再按现有权限使用其资源。\n"
    listing = "\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)
    data = listing.encode("utf8")
    if len(data) <= 4096:
        return instruction + listing + "\n\n", skill_read_scope.ReadScope()

    index = _publish(archive, "skill-catalogs", "skills.jsonl", data)
    return (instruction + "完整技能目录（每行含名称、说明和本机文件路径）：" + str(index) + "\n\n",
            skill_read_scope.ReadScope.capture([str(index.parent)]))
