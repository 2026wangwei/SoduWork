"""Per-turn local file selection, workspace confinement and complete ZIP delivery.

This module owns filesystem rules only. The adapter retains run mutation/locks
and supplies its archive-directory resolver at each bundle call.
"""
from __future__ import annotations

import hashlib
import os
import posixpath
import re
import stat
import uuid
import zipfile
from urllib.parse import unquote

_SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", "target",
    ".pytest_cache", ".ruff_cache", ".mypy_cache", ".cache", ".turbo", ".next",
    ".gradle", ".parcel-cache", "htmlcov", "coverage", ".idea", ".vscode",
}
_SKIP_NAMES = {"CACHEDIR.TAG", "lastfailed", "nodeids", "package-lock.json",
               ".gitignore", ".DS_Store", "Thumbs.db"}
_SKIP_PREFIX = (".soduwork-run-", "commit_msg", "prev_", "nav_shot", "nav_full")
# Application database files and sidecars are runtime state.
# Do not return them as deliverables.
# They also consume limited artifact slots.
# That could displace required stylesheets or screenshots.
# Filter them before applying output limits.
_SKIP_SUFFIX = (".pyc", ".pyo", ".log", ".tmp", ".swp", ".lock",
                ".db", ".db-shm", ".db-wal", ".sqlite", ".sqlite3")


def _is_noise(rel: str) -> bool:
    """Determine whether a file qualifies as a deliverable from its path and type, without
    inferring content.
    """
    base = os.path.basename(rel)
    parts = set(rel.replace("\\", "/").split("/")[:-1])
    if parts & _SKIP_DIRS:
        return True                                   # Exclude files inside cache directories.
    if base in _SKIP_NAMES:
        return True
    if base.startswith(_SKIP_PREFIX) or base.endswith(_SKIP_SUFFIX):
        return True
    return False


def skip_delivery_scratch(root: str, dirs: list[str]) -> None:
    """Keep private render and conversion files out of artifact inventories."""
    if os.path.basename(root) == ".soduwork" and "tmp" in dirs:
        dirs.remove("tmp")


def _digest(path: str, size: int) -> str:
    try:
        with open(path, "rb") as source:
            return hashlib.sha256(source.read(size + 1)).hexdigest()
    except OSError:
        return ""


def _snapshot(ws: str, *, baseline: bool = True) -> set:
    """Snapshot the workspace before execution so collection includes only files added or changed
    in this run.
    """
    from . import delivery_manifest
    got = set()
    # Distinguish timestamp-only touches from same-size edits, without loading
    # an entire project or following symlinks during turn preparation.
    budget, remaining = 4 * 1024 * 1024, 128
    try:
        for root, dirs, names in os.walk(ws):
            # Exclude tool-cache directories from workspace snapshots.
            # Running tests creates cache files unrelated to delivery.
            # Those files must not appear as task outputs.
            skip_delivery_scratch(root, dirs)
            dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
            for n in names:
                p = os.path.join(root, n)
                try:
                    info = os.lstat(p)
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    rel = os.path.relpath(p, ws)
                    digest = ""
                    if (baseline and remaining and info.st_size <= budget
                            and delivery_manifest.classify_name(rel) == "primary"):
                        digest = _digest(p, info.st_size)
                        budget -= info.st_size
                        remaining -= 1
                    got.add((rel, info.st_mtime, info.st_size, digest))
                except OSError:
                    pass
            if len(got) > 20000:
                break
    except Exception:  # noqa: BLE001
        pass
    return got



#   Static sites can contain dozens or hundreds of HTML, CSS, JavaScript, and asset files.
#   A ten-file limit can produce incomplete archives with missing stylesheets and images.
#   _is_noise already excludes node_modules, .git, dist, build, and cache directories.
_ART_CAP = 200
_BUNDLE_PREFIX = "@bundle/"
_BUNDLE_MAX_BYTES = 512 * 1024 * 1024


def _fresh_entries(run: dict) -> list[tuple[str, float]]:
    """Return the complete stable-sorted set of new or changed files without truncation here."""
    if "seen" in run and run["seen"] is None:
        # An unreadable persisted baseline is not an initially empty workspace.
        return []
    before = {item[0]: item for item in run.get("seen") or ()}
    fresh = []
    for rel, m, size, _ in _snapshot(run["ws"], baseline=False):
        old = before.get(rel)
        if _is_noise(rel) or (old and old[1] == m and (len(old) == 2 or old[2] == size)):
            continue
        if old and len(old) > 3 and old[2] == size and old[3]:
            if _digest(os.path.join(run["ws"], rel), size) == old[3]:
                continue
        fresh.append((rel, m))
    fresh.sort(key=lambda x: (-(x[1] or 0), x[0]))
    return fresh




def _safe_work_file(run: dict, rel: str) -> str:
    """Resolve a real file inside the execution workspace, rejecting symlinks that escape it."""
    root = os.path.realpath(str(run.get("ws") or ""))
    path = os.path.realpath(os.path.join(root, str(rel or "")))
    try:
        inside = os.path.commonpath([root, path]) == root
    except ValueError:
        inside = False
    return path if inside and os.path.isfile(path) else ""


_SITE_FILES = re.compile(
    r"^(?:assets|static|css|js|images?|fonts?|vendor)/.+\."
    r"(?:css|m?js|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|wasm|mp[34]|webm)$", re.I)
_LINK = re.compile(
    r"""(?:\b(?:src|href|poster|(?P<srcset>srcset))\s*=\s*|(?:url|(?P<fetch>fetch)|import|new\s+URL)\s*\(\s*|"""
    r"""(?P<module>\bfrom|\bimport|@import)\s+(?=["'])|\]\(\s*)"""
    r"""(?:"([^"\n]+)"|'([^'\n]+)'|<([^>\n]+)>|([^\s)<>]+))""", re.I)
_DOCUMENTS = (".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".htm", ".html",
              ".zip", ".rar", ".7z", ".tar", ".gz", ".mp3", ".wav", ".mp4", ".mov",
              ".skill", ".soduwork-plugin", "soduwork-plugin-draft.json")
_MEDIA = (".jpg", ".jpeg", ".gif", ".png", ".webp", ".svg")


def _local_links(text: str, name: str, page: str):
    for match in _LINK.finditer(text):
        if match["module"] and name.lower().endswith((".md", ".markdown")):
            continue
        value = next(part for part in match.groups()[-4:] if part)
        targets = [value]
        if match["srcset"]:
            targets = [item.split()[0] for item in value.split(",") if item.strip()]
        # Browser fetch() uses the document URL. Imports and CSS URLs are
        # relative to the file which references them.
        base = posixpath.dirname(page if match["fetch"] else name)
        for item in targets:
            target = unquote(re.split("[?#]", item, maxsplit=1)[0]).replace("\\", "/")
            if target and not target.startswith("//") and ":" not in target:
                yield posixpath.normpath(posixpath.join(base, target)).lstrip("/")


def _dependencies(run: dict, paths: dict[str, str], roots: set[str]) -> set[str]:
    """Follow local links inside the candidate set only. Never open arbitrary paths from a document."""
    selected = set(roots)
    pending = [(name, name) for name in sorted(roots, reverse=True)]
    budget = 4 * 1024 * 1024
    visited = set()
    while pending and budget > 0 and len(selected) < len(paths):
        name, page = pending.pop()
        if (name, page) in visited or not name.lower().endswith((".html", ".htm", ".md", ".markdown", ".svg", ".css", ".js", ".mjs")):
            continue
        visited.add((name, page))
        path = _safe_work_file(run, paths[name])
        if not path:
            continue
        try:
            with open(path, "rb") as source:
                data = source.read(budget)
        except OSError:
            continue
        budget -= len(data)
        text = data.decode("utf-8", errors="replace")
        if name.lower().endswith((".html", ".htm", ".md", ".markdown")):
            text = re.sub(r"<!--.*?(?:-->|$)", "", text, flags=re.S)
        linked_names = {target for target in _local_links(text, name, page) if target in paths}
        # Legacy sites without literal links and dynamically loaded chunks
        # still need their asset tree. A static site can follow its own links.
        if posixpath.basename(name).lower() in {"index.html", "index.htm"} and (
                not linked_names or re.search(r"\b(?:import|require)\s*\(\s*[^'\"\s]", text)):
            directory = posixpath.dirname(name)
            prefix = directory + "/" if directory else ""
            linked_names.update(key for key in paths if key.startswith(prefix) and _SITE_FILES.match(key[len(prefix):]))
        for linked in sorted(linked_names, reverse=True):
            selected.add(linked)
            owner = linked if linked.lower().endswith((".html", ".htm")) else page
            pending.append((linked, owner))
    return selected


_WORKING = re.compile(
    r"(?:^|/)(?:(?:inputs?|references?|scratch|drafts?|tmp|temp|intermediate|notes?|研究笔记|中间文件|草稿)/"
    r"|(?:notes?|raw|scratch|draft|intermediate|debug|metrics|inputs?|临时|草稿|笔记|原始数据|中间数据)[-_. ]"
    r"|(?:package\.json|AGENTS\.md|tsconfig\.json|opencode\.json)$)", re.I)
_ONLY_TEXT = re.compile(
    r"只(?:需|要)?(?:用)?(?:文字|文本)(?:回答|回复|说明)|(?:不要|不用|无需|不需要|不必|不)(?:生成|创建|提供|导出|保存|输出|交付)?(?:任何)?文件(?=[，,。.!！\s]|$)"
    r"|\b(?:text only|no files?(?: needed| required)?(?=\s*(?:$|[.!?,]))|(?:don't|do not) (?:create|generate|export|deliver|save) (?:any )?files?)\b", re.I)
_INCIDENTAL = re.compile(
    r"输入文件|中间(?:文件|数据|产物)|过程文件|临时文件|仅供|(?:无需|不(?:是|用|必|要|需要|属于)?)交付|使用了?|借助|调用了?|参考了?"
    r"|\b(?:intermediate|temporary|reference|input|scratch|used|using|do not deliver|not a deliverable)\b(?![./])", re.I)
_QUESTION = re.compile(r"分析.{0,8}原因|原因是什么|为什么|怎么回事|排查问题|代码审查|\b(?:why|code review)\b", re.I)
_PRODUCT = re.compile(
    r"生成|交付|导出|保存|输出|制作|给我|写一|做一|\b(?:create|generate|deliver|export|save|produce|write|build|provide)\b", re.I)
_REPORT = re.compile(r"报告|总结|方案|纪要|\b(?:report|summary|plan|minutes)\b", re.I)
_WEBSITE = re.compile(r"网页|网站|页面|\b(?:web\s*(?:site|page)|site|page|html?)\b", re.I)


def _text_only(request: str) -> bool:
    return bool(_ONLY_TEXT.search(request) or (_QUESTION.search(request) and not _PRODUCT.search(request)))


def _output_roots(run: dict, paths: dict[str, str], answer: str, request: str) -> set[str]:
    """Prefer explicit deliveries over format inference and unlabelled workspace writes."""
    from . import delivery_manifest, dialogue_delivery
    if _text_only(request):
        return set()
    output = dialogue_delivery.output_clause(request)
    requested = dialogue_delivery.output_extensions(output)
    # A sentence describing an intermediate file is not an offer to download it.
    offered: list[str] = []
    incidental: list[str] = []
    for part in re.split(r"[\n。；;，,]", answer):
        (incidental if _INCIDENTAL.search(part) else offered).append(part)
    links, prose = dialogue_delivery._destinations(" ".join(offered))
    omitted, notes = dialogue_delivery._destinations(" ".join(incidental))
    targets = {re.split("[?#]", link, maxsplit=1)[0] for link in links}
    inline = set(re.findall(r"`([^`\n]+)`", prose))
    root = str(run["ws"]).replace("\\", "/")
    named = {name for name in paths if name in targets or posixpath.join(root, name) in targets}
    if not named and (dialogue_delivery.claims_delivery(prose) or re.search(r"交付|下载|成果|\b(?:download|deliverables?)\b", prose, re.I)):
        named.update(name for name in paths if dialogue_delivery._mentions(prose, name, name))
    linked = bool(named)
    outputs = set()
    for name in paths:
        if name in output and dialogue_delivery._mentions(output, name, name):
            named.add(name)
        # A rejected reference must also stay out of format-based fallback.
        if (name in omitted or posixpath.join(root, name) in omitted or
                (name in notes and dialogue_delivery._mentions(notes, name, name)) or _WORKING.search(name)):
            continue
        category = delivery_manifest.classify_name(name)
        matches = posixpath.splitext(name)[1].lower() in requested
        if not linked and name in inline and (matches or not requested) and delivery_manifest.classify_name(posixpath.basename(name)) == "primary":
            named.add(name)
        if (category == "primary" or (category == "supporting" and matches)
                or name.lower().endswith((".skill", ".soduwork-plugin", "soduwork-plugin-draft.json"))):
            outputs.add(name)
    formatted = {name for name in outputs if posixpath.splitext(name)[1].lower() in requested}
    # A workbook created while writing a report is not itself the report.
    # Preserve both when the user asks for a report and a separate export.
    multiple = re.search(r"同时|以及|和|另附|、|\b(?:and|also|both)\b", output, re.I)
    report_types = dialogue_delivery.FORMATS["document"] | {".markdown", ".htm"}
    report_requested = _REPORT.search(output) and (not requested or (multiple and not requested & report_types))
    if report_requested:
        reports = {name for name in outputs if posixpath.splitext(name)[1].lower() in report_types}
        if not named or (multiple and not any(posixpath.splitext(name)[1].lower() in report_types for name in named)):
            finals = {name for name in reports if re.search(r"final|report|summary|报告|总结|终稿", posixpath.basename(name), re.I)}
            formatted.update(finals or reports)
    if named:
        if multiple:
            present = {posixpath.splitext(name)[1].lower() for name in named}
            named.update(name for name in formatted if posixpath.splitext(name)[1].lower() not in present)
        return named
    if formatted or report_requested or (requested and _PRODUCT.search(request)):
        return formatted
    documents = {name for name in outputs if name.lower().endswith(_DOCUMENTS)}
    pictures = {name for name in outputs if name.lower().endswith(_MEDIA)}
    return documents or pictures or outputs


def site_before_resume(run: dict, current: set) -> dict:
    """Capture the preceding site's members even if no status poll ran before restart."""
    from . import delivery_manifest
    if not current or run.get("seen") is None:
        return {}
    previous = run.get("priorSite") or {}
    old_members = set(previous.get("files") or ())
    old_pages = set(previous.get("pages") or ())
    before = {(item[0], item[1]) for item in run["seen"]}
    declared = set(run.get("expectedOutputPaths") or ())
    paths = {}
    pages = set()
    for rel, stamp, *_ in current:
        name = rel.replace("\\", "/")
        if _is_noise(rel) or (name not in old_members and (rel, stamp) in before):
            continue
        paths[name] = rel
        if name.lower().endswith((".html", ".htm")) and (
                name in old_pages or name in declared or
                (not declared and not _WORKING.search(name) and delivery_manifest.classify_name(name) == "primary")):
            pages.add(name)
    if not pages:
        return {}
    return {"pages": sorted(pages), "files": sorted(_dependencies(run, paths, pages))}


def report_entries(run: dict, entries: list[tuple[str, float]], declared: list[tuple[str, float]],
                   *, answer: str = "", request: str = "") -> list[tuple[str, float]]:
    """Use one selection for loose attachments, counts and the transport ZIP."""
    from . import delivery_manifest
    if not entries or run.get("artifactMode") == "git":
        return entries
    paths = {rel.replace("\\", "/"): rel for rel, _ in entries}
    evidence = {name for name in paths if delivery_manifest.classify_name(name) == "evidence"}
    if run.get("expectedOutputPaths") or declared:
        roots = {rel.replace("\\", "/") for rel, _ in declared}
    else:
        roots = _output_roots(run, paths, answer, request)
    # An edited website still needs its previously delivered pages and assets.
    # Never sweep up unchanged workspace files, or repeat a site on a text follow-up.
    prior_site = run.get("priorSite") or {}
    previous = set(prior_site.get("files") or ())
    pages = {name for name in roots if name.lower().endswith((".html", ".htm"))}
    site_update = previous.intersection(paths) and (
        not roots or _WEBSITE.search(request) or any(name in answer for name in prior_site.get("pages") or ()))
    if previous.intersection(pages) or (site_update and not _text_only(request)):
        for name in previous - paths.keys():
            path = _safe_work_file(run, name)
            if path:
                try:
                    entries.append((name, os.path.getmtime(path)))
                except OSError:
                    continue
                paths[name] = name
        pages.update(name for name in prior_site.get("pages") or () if name in paths)
    site = _dependencies(run, paths, pages) if pages else set()
    selected = _dependencies(run, paths, roots - pages) | site | evidence
    return sorted((item for item in entries if item[0].replace("\\", "/") in selected),
                  key=lambda item: (-item[1], item[0]))


def _bundle_artifact(run: dict, entries: list[tuple[str, float]], *,
                     store_dir, max_bytes: int = _BUNDLE_MAX_BYTES) -> dict | None:
    """Bundle more than two final outputs, retaining loose files for preview."""
    from . import declared_outputs, delivery_manifest
    declared = {rel.replace("\\", "/") for rel, _stamp in declared_outputs.changed_entries(run)}
    included = []
    final_count = 0
    for rel, mtime in entries:
        meta = {"category": "primary"} if rel.replace("\\", "/") in declared else {}
        category = delivery_manifest.classify_name(rel, meta=meta)
        if category == "evidence":
            continue
        included.append((rel, mtime))
        if category == "primary":
            final_count += 1
    entries = included
    # Dependency files remain in a needed archive but do not inflate output count.
    # Keep the overflow transport archive so large sites never lose dependencies.
    if final_count <= 2 and len(entries) <= _ART_CAP:
        return None
    safe = []
    total = 0
    sig = hashlib.sha256()
    for rel, mtime in entries:
        path = _safe_work_file(run, rel)
        if not path:
            continue
        size = os.path.getsize(path)
        total += size
        if total > max_bytes:
            return None
        name = _rel_name(rel)
        safe.append((name, path))
        sig.update((name + "\0" + str(size) + "\0" + str(mtime) + "\n").encode("utf-8"))
    if len(safe) != len(entries):
        return None
    short = sig.hexdigest()[:10]
    filename = "完整产出-%s.zip" % short
    folder = os.path.join(store_dir(str(run.get("ref") or "")), "bundles")
    path = os.path.join(folder, filename)
    if not os.path.isfile(path):
        os.makedirs(folder, exist_ok=True)
        tmp = path + ".tmp-" + uuid.uuid4().hex[:8]
        try:
            with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                for name, source in safe:
                    zf.write(source, name)
            os.replace(tmp, path)
        finally:
            try:
                if os.path.isfile(tmp):
                    os.remove(tmp)
            except OSError:
                pass
    return {"id": _BUNDLE_PREFIX + filename, "filename": filename,
            "files": len(safe), "size": os.path.getsize(path)}


def _rel_name(rel: str) -> str:
    """Technical contract for  rel name."""
    s = str(rel or "").replace("\\", "/").lstrip("/")
    parts = [p for p in s.split("/") if p not in ("", ".", "..")]
    return "/".join(parts)[:200] or "文件"
