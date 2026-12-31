"""Check affirmative file-delivery claims in ordinary native chat turns."""
from __future__ import annotations

import hashlib
import importlib
import os
import re
import stat
import unicodedata
from pathlib import Path
from urllib.parse import quote, unquote

if __package__:
    from . import codex_generated_image, delivery_manifest
else:  # The source ACP bridge also runs as a standalone script.
    codex_generated_image = importlib.import_module("codex_generated_image")
    delivery_manifest = importlib.import_module("delivery_manifest")


FORMATS = {
    "image": {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"},
    "png": {".png"}, "jpeg": {".jpg", ".jpeg"}, "svg": {".svg"}, "webp": {".webp"}, "gif": {".gif"},
    "html": {".html", ".htm"},
    "pdf": {".pdf"}, "word": {".doc", ".docx"}, "excel": {".xls", ".xlsx"},
    "slides": {".ppt", ".pptx", ".odp"}, "csv": {".csv"},
    "docx": {".docx"}, "xlsx": {".xlsx"}, "pptx": {".pptx"}, "md": {".md", ".markdown"}, "txt": {".txt"},
    "document": {".md", ".txt", ".doc", ".docx", ".pdf", ".odt", ".html"},
}
# Keep a single inventory for a page and a separately requested image.
FORMATS.update({"html+" + kind: FORMATS["html"] | suffixes for kind, suffixes in FORMATS.items()
                if suffixes <= FORMATS["image"]})
# A drawing without an explicit format may be delivered as a visual page.
FORMATS["drawing"] = FORMATS["html"] | FORMATS["image"]
_IMAGE = r"图片|图像|海报|\b(?:image|poster)\b"
_IMAGE_SUBJECT = _IMAGE + r"|插画|插图|\billustration\b"
_FORMATS = (
    ("png", r"\bpng\b"), ("jpeg", r"\bjpe?g\b"), ("svg", r"\bsvg\b"), ("webp", r"\bwebp\b"), ("gif", r"\bgif\b"),
    ("pdf", r"\bpdf\b"), ("word", r"\b(?:doc|word)\b"), ("docx", r"\bdocx\b"),
    ("excel", r"\b(?:xls|excel)\b"), ("xlsx", r"\bxlsx\b"), ("csv", r"\bcsv\b"),
    ("slides", r"\b(?:ppt|powerpoint)\b|演示文稿|幻灯片"), ("pptx", r"\bpptx\b"),
    ("md", r"\.md\b|\bmarkdown\s*(?:文件|file)"), ("txt", r"\.txt\b|\btxt\s*(?:文件|file)"),
    ("image", _IMAGE_SUBJECT),
    ("document", r"(?:报告|文档|文本)(?:文件|附件)|(?:报告|文档).*下载|\b(?:document file|report file)\b"),
)
_DRAW = re.compile(r"^(?:(?:请|帮我|给我|麻烦|帮忙|再|能不能|可以)\s*)*(?:绘制|画(?:一|个|张|只|幅)|画出)|"
                   r"^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:draw|paint|illustrate)\s+", re.I)
_PAGE = r"(?:\b(?:html5?|htm|web\s*page)\b|网页)"
_IMAGE_FORMAT = r"\b(png|jpe?g|gif|webp|svg)\b"
_VISUAL_FORMAT = re.compile("(?:" + _PAGE + "|" + _IMAGE_FORMAT + ")", re.I | re.ASCII)
_FILE = r"\s*(?:an?\s+)?(?:[^\s,;]{1,80}\.)?"
_EXPORT = re.compile(r"(?:(?:导出|另存|保存|输出|交付)(?:为|成|在)?(?:一[个份张])?|\b(?:export|save|deliver)\b(?: as)?)"
                     + _FILE + "$", re.I)
_JOIN = re.compile(r"(?:\s*(?:文件|files?))?\s*(?:和|与|及|、|and\b)" + _FILE, re.I)
_SEPARATE = re.compile(r"分别|各一份|各一个|两个文件|\b(?:both|separately|two files)\b", re.I)
_HOME_PLAN = re.compile(r"户型(?:平面)?图|(?:室内|住宅|公寓|家装|房屋|家居).{0,30}(?:平面图|布局图)|"
                        r"(?:residential|house|home|apartment|interior)[ -]+(?:design[ -]+)?floor[ -]?plan", re.I)
_MAKE = re.compile(r"生成|制作|创建|导出|另存|保存|输出|写一份|\b(?:create|make|generate|export|save|write)\b", re.I)
_INLINE = re.compile(r"怎么|如何|为什么|解释|举例|提示词|不要(?:生成|创建|画|文件)|无需文件|只(?:要|用)文字|"
                     r"字符画|纯文本|代码|html5?\s*(?:源码|code\b)|云文档|在线文档|教程|阅读器|生成器|编辑器|转换器|ASCII|emoji|mermaid|"
                     r"\b(?:viewer|reader|editor|converter|generator|code snippet)\b|how (?:to|do|can)|explain|prompt for|"
                     r"do not|don't|inline|text only|google (?:docs|drive)|draw (?:a|the) conclusion", re.I)
_CLAIM = re.compile(r"(?:已(?:经)?|成功)(?:为你|帮你)?(?:生成|绘制|导出|创建|保存|画好|做好|制作完成)|"
                    r"(?:画好|画完|生成好|制作完成|保存好)了|"
                    r"\b(?:I(?:'ve| have)? (?:created|generated|drawn|saved|exported)|"
                    r"(?:image|file|document|report|presentation) (?:is ready|(?:has been|was) (?:created|generated|saved)))\b", re.I)
_NEGATIVE = re.compile(r"(?:无法|未能|没有|尚未|还未|不能|未|没能)(?:实际|直接|为你|成功|核实或)?"
                       r"(?:生成|绘制|创建|写入|保存|画好|提供|核实|找到)|"
                       r"\b(?:unable to|cannot|could not|couldn't|can't|haven't|not yet) "
                       r"(?:generate|create|draw|save|write|deliver|find|verify)|\bno file\b", re.I)
_EXCLUDED = {"node_modules", "skills", "__pycache__", "coverage", "src", "test", "tests", "会话成果"}
_LIMIT = 4096
MISSING = "本轮答复称文件已生成，但未能在会话成果目录核实对应文件。请核对本轮输出和工具权限后继续。"
CORRECTION = ("本轮回复称已生成文件，但会话成果目录没有找到对应的新文件。请先核对已有工具结果和交付目录，"
              "保留已经完成的工作，不要重复收费调用或外部操作。若仍缺少文件，请用当前已授权的工具完成原请求，"
              "核实文件已保存，并给出工作区内真实的 Markdown 链接。如果做不到，说明原因或所需信息。")
LINK_REQUEST = ("请从本轮实际执行的工具回执中核对已生成的文件，并提供工作区相对路径的 Markdown 链接。"
                "如果文件还在工具临时目录，请用已授权的工具把已有文件复制到指定交付目录，再补充链接。"
                "不要重新生成文件或重复收费调用。无法核实的请说明。")


def _root(cwd, key):
    folder = Path(cwd)
    if key:
        if not codex_generated_image._DRAFT_KEY.fullmatch(key):
            raise ValueError("Invalid desktop delivery workspace")
        folder = folder / ".soduwork-drafts" / key
    return folder


def location(cwd, key, *, relative=False):
    folder = _root(cwd, key)
    if relative:
        return {"type": "text", "text": (
            "Use workspace-relative paths for file tools. Save final files in "
            + folder.relative_to(cwd).as_posix()
            + "/ and link them relative to that directory. Confirm the write before reporting success.")}
    return {"type": "text", "text": (
        "Save the requested final files in this conversation's delivery directory: " + str(folder)
        + "\nUse absolute paths for native tool writes. Copy any finished files from tool scratch space "
          "into this directory before replying, then link them relative to this directory.")}


class OpenCodeScratchImages:
    """Collect named, newly produced images observed by a completed native read in this turn."""

    def __init__(self, root, kind):
        self.root = Path(root)
        self.kind = kind
        self.before = inventory(self.root, "", kind, recursive=False)
        self.pending: dict[str, Path] = {}
        self.read: dict[Path, tuple[int, int, int]] = {}
        self.published: dict[Path, Path] = {}

    def observe(self, update):
        event = update.get("sessionUpdate")
        call = update.get("toolCallId")
        if event not in {"tool_call", "tool_call_update"} or not isinstance(call, str):
            return
        if event == "tool_call":
            self.pending.pop(call, None)
        raw = update.get("rawInput")
        if raw is not None or update.get("kind") not in (None, "read"):
            self.pending.pop(call, None)
            if update.get("kind") == "read" and isinstance(raw, dict):
                value = raw.get("filePath")
                if isinstance(value, str) and len(value) < 4096 and len(self.pending) < 64:
                    path = Path(value)
                    if (path.parent == self.root and path.suffix.lower() in FORMATS[self.kind]
                            and path.suffix.lower() in {".png", ".gif"}):
                        self.pending[call] = path
        if update.get("status") in {"completed", "failed"}:
            source = self.pending.pop(call, None)
            if source and update.get("status") == "completed" and len(self.read) < 64:
                try:
                    if source.resolve(strict=True) == source:
                        info = source.lstat()
                        self.read[source] = (info.st_ino, info.st_size, info.st_mtime_ns)
                except (OSError, RuntimeError):
                    pass

    def publish(self, cwd, key, answer):
        if self.before is None or not self.read or len(answer) > 256 * 1024:
            return [], False
        links, published = [], False
        budget = 16 * 1024 * 1024
        after = inventory(self.root, "", self.kind, recursive=False) or {}
        targets, prose = _destinations(answer)
        for path in sorted(self.read):
            name = path.name
            stamp = after.get(name)
            if (stamp != self.read[path] or stamp == self.before.get(name) or stamp[1] > budget
                    or any(ord(c) < 32 for c in name)
                    or not ({name, path.as_posix()} & targets or _mentions(prose, name, path.as_posix()))):
                continue
            budget -= stamp[1]
            try:
                data = codex_generated_image._read_package_file(path, expected_stamp=stamp)
                if delivery_manifest.validate_bytes(name, data)["state"] != "passed":
                    continue
                pixels = codex_generated_image.codex_image_pixels
                if not (pixels.png(data) if path.suffix.lower() == ".png" else pixels.gif(data)):
                    continue
                dest = codex_generated_image._destination(Path(cwd), key)
                result = self.published.get(path)
                if result is None or not result.exists() or codex_generated_image._read_package_file(result) != data:
                    result = codex_generated_image._publish(dest, data, "", path.suffix, filename_stem=path.stem)
                    self.published[path] = result
                published = True
                if not {result.name, result.relative_to(cwd).as_posix(), result.as_posix()} & targets:
                    links.append(_link(result.name))
            except (ValueError, OSError):
                continue
        return links, published


def _drawing_output(request):
    # Preserve output instructions directly following a reference, as in Pi.
    positive = re.sub(r"\b\w+\b\s*(?:作为|用作|仅供|仅作|作)\s*(?:参考|背景|素材)", "", request, flags=re.I | re.ASCII)
    positive = re.sub(r"(?:参考|根据|关于|\b(?:from|based on|about)\b)"
                      r"(?:(?!生成|输出|导出|保存|制作|做成|\b(?:export|save|as)\b)[^,;。!?\n])*", "", positive, flags=re.I)
    positive = re.sub(r"(?:不用|无需|不要|不需要|不是|(?<!\w)别|如果|若|\b(?:not|no|without|if|don't)\b)[^,;。!?\n]*",
                      "", positive, flags=re.I)
    return re.sub(r"(?:使用|内嵌|\busing)\s*[^\s,;]{1,80}\." + _VISUAL_FORMAT.pattern, "", positive, flags=re.I | re.ASCII)


def _visual_exports(output):
    """Bind each explicit export to its format or list of formats."""
    exports = set()
    separate = _SEPARATE.search(output)
    for clause in re.split(r"[,;。!?\n]", output):
        previous, end = "", 0
        for marker in _VISUAL_FORMAT.finditer(clause):
            kind = (marker[1] or "html").lower()
            if kind == "jpg":
                kind = "jpeg"
            prefix, end = clause[end:marker.start()], marker.end()
            image_format = kind != "html" and (clause[end:].lstrip().startswith("格式") or
                                                re.search(r"\b(?:as|in|separate)\s+(?:an?\s+)?$", prefix, re.I))
            if _EXPORT.search(prefix) or image_format:
                exports.add(kind)
            elif previous and _JOIN.fullmatch(prefix) and (previous in exports or separate or prefix.endswith(".")):
                exports.update((previous, kind))
            previous = kind
    return exports


def _drawing_page(output):
    plan = not _VISUAL_FORMAT.search(output) and _HOME_PLAN.search(output) and not re.search(
        r"办公|商铺|厂房|商场|酒店|施工图|office|commercial|hotel|\b(?:cad|dxf|dwg)\b", output, re.I | re.ASCII)
    return (plan or re.search(_PAGE, output, re.I | re.ASCII)
            or "单页" in output and re.search(r"\b(?:svg|canvas)\b", output, re.I | re.ASCII))


def requested(run):
    if run.get("conversationMode") != "adaptive" or run.get("goalTurnOwned"):
        return ""
    boundary = run.get("turnStartSeq", 0)
    user = next((r for r in reversed(run.get("lines") or []) if r.get("kind") in ("user", "say", "do")
                 and r.get("seq", 0) <= boundary), {})
    if user.get("kind") != "user":
        return ""
    text = str(user.get("full") or user.get("text") or "").strip()
    if not text or len(text) > 2048:
        return ""
    text = unicodedata.normalize("NFKC", text)
    drawing = _DRAW.search(text)
    verb = drawing or _MAKE.search(text)
    if verb:
        request = text[verb.start():]
        output = re.split(r"根据|参考|\b(?:using|from|based on)\b", request, maxsplit=1, flags=re.I)[0]
        visual = drawing or re.search(_IMAGE_SUBJECT, output, re.I | re.ASCII) or (
            re.search(_PAGE, output, re.I | re.ASCII) and re.search(_IMAGE_FORMAT, output, re.I | re.ASCII))
        if visual:
            # Use the same opt-out as artifact selection before removing
            # negative clauses. The standalone bridge receives the resolved kind.
            if __package__:
                from . import local_artifacts
            else:
                local_artifacts = importlib.import_module("local_artifacts")
            if local_artifacts.text_only(text):
                return ""
            output = _drawing_output(request)
        kinds = [kind for kind, pattern in _FORMATS if re.search(pattern, output, re.I | re.ASCII)]
        if visual:
            exports = _visual_exports(output)
            images = exports - {"html"}
            page = _drawing_page(output)
            if page:
                text = re.sub(r"\binline\s+svg\b|(?:不要生成|\b(?:do not|don't)\s+\w+(?:\s+an?)?)\s*" + _IMAGE_FORMAT,
                              "", text, flags=re.I | re.ASCII)
            if images:
                image = images.pop() if len(images) == 1 else "image"
                kinds = [("html+" if "html" in exports else "") + image]
            elif page:
                # A raster is a separate file unless it was excluded as an
                # input. SVG is also a native element inside an HTML page.
                kinds = [kind for kind in kinds if kind not in {"image", "svg", "document"}
                         and ("html" not in exports or not FORMATS[kind] <= FORMATS["image"])] or ["html"]
            elif kinds == ["image"] and not re.search(_IMAGE, output, re.I | re.ASCII):
                kinds = ["image" if _VISUAL_FORMAT.search(text) else "drawing"]
        if _INLINE.search(text):
            return ""
        specific = [kind for kind in kinds if not any(FORMATS[other] < FORMATS[kind] for other in kinds)]
        if drawing and len(specific) > 1 and all(FORMATS[kind] <= FORMATS["image"] for kind in specific):
            return "image"
        if specific:
            return specific[0] if len(specific) == 1 else ""
    if not drawing:
        return ""
    # A reference or excluded format must not authorize a page fallback.
    return "image" if _VISUAL_FORMAT.search(text) else "drawing"


def output_clause(text: str) -> str:
    """Match filenames and formats against the output request, not the source description."""
    verb = _MAKE.search(text)
    output = text[verb.end():] if verb else text
    conversion = re.search(r"转(?:换)?(?:为|成)|\binto\b", output, re.I)
    if conversion:
        output = output[conversion.end():]
    return re.split(r"根据|参考|基于|使用|不要|不需要|无需|\b(?:using|from|based on|without|not)\b",
                    output, maxsplit=1, flags=re.I)[0]


def output_extensions(output: str) -> set[str]:
    """Recognize multiple export formats in one request."""
    if not output or len(output) > 4096 or _INLINE.search(output):
        return set()
    extensions = {ext for kind, pattern in _FORMATS if kind != "document"
                  and re.search(pattern, output, re.I | re.ASCII) for ext in FORMATS[kind]}
    extensions.update("." + ext.lower() for ext in re.findall(
        r"\b(md|markdown|txt|json|html?|zip|mp3|mp4)\b", output, re.I | re.ASCII))
    if re.search(r"网页|\bhtml?\b", output, re.I | re.ASCII):
        extensions.update(FORMATS["html"])
    if ".markdown" in extensions:
        extensions.add(".md")
    return extensions


def claims_delivery(text):
    return bool(text and _CLAIM.search(text) and not _NEGATIVE.search(text))


def inventory(cwd, key, kind, *, recursive=True):
    """Use bounded metadata in the current delivery namespace, without reading file contents."""
    try:
        root = _root(cwd, key)
        entries, pending, visited = {}, [root], 0
        while pending:
            folder = pending.pop()
            if folder.resolve() != folder:
                return None
            if folder == root and not folder.exists():
                return {}
            with os.scandir(folder) as directory:
                for entry in directory:
                    visited += 1
                    if visited > _LIMIT:
                        return None
                    if entry.name.startswith(".") or entry.name in _EXCLUDED or entry.is_symlink():
                        continue
                    path = Path(entry.path)
                    rel = path.relative_to(root)
                    if entry.is_dir(follow_symlinks=False):
                        if recursive:
                            pending.append(path)
                    elif path.suffix.lower() in FORMATS[kind]:
                        # Windows DirEntry.stat can omit the link count and identity.
                        meta = path.lstat()
                        if (stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_size
                                and not getattr(meta, "st_reparse_tag", 0)
                                and delivery_manifest.classify_name(rel) not in {"internal", "evidence"}):
                            entries[rel.as_posix()] = (meta.st_ino, meta.st_size, meta.st_mtime_ns)
        return entries
    except (OSError, RuntimeError, ValueError):
        return None


def _link(relative):
    label = Path(relative).name.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]")
    return "[%s](%s)" % (label, quote(relative, safe="/"))


_MARKDOWN_LINK = re.compile(r"!?\[(?:\\.|[^\[\]\\])*\]\(\s*(?:<([^>\r\n]+)>|((?:[^()\s]|\([^()\r\n]*\))+))"
                            r"(?:\s+\"[^\"\r\n]*\")?\s*\)")


def _destinations(answer, *, references=None):
    targets = set()
    for m in _MARKDOWN_LINK.finditer(answer):
        name = unquote(m[1] or m[2]).replace("\\", "/").removeprefix("./")
        if references is not None and m[0].lstrip("![ ").lower().startswith(("参考", "reference")):
            references.add(name)
        else:
            targets.add(name)
    return targets, _MARKDOWN_LINK.sub(" ", answer).replace("\\", "/")


def _mentions(prose, name, relative):
    if name not in prose:
        return False
    choices = "|".join(re.escape(value) for value in {name, relative})
    return bool(re.search(r"(?<![\w./-])(?:\./)?(?:" + choices + r")(?![\w/-]|\.[a-zA-Z0-9])", prose))


def presented_paths(update):
    """Read the DSH present result as a declaration, never as proof of a write."""
    value = update
    for field in ("_meta", "dsh", "toolResult", "value", "files"):
        value = value.get(field) if isinstance(value, dict) else None
    if not isinstance(value, list):
        return set()
    return {Path(file["path"]) for file in value[:64] if isinstance(file, dict)
            and isinstance(file.get("path"), str) and len(file["path"]) < 4096 and Path(file["path"]).is_absolute()}


def _visual_page(data):
    # A linked visual page can satisfy an unspecified drawing. A plain report,
    # script or test fixture in the same directory cannot.
    from html.parser import HTMLParser

    class Visual(HTMLParser):
        found = False

        def handle_starttag(self, tag, attrs):
            self.found |= tag in {"svg", "canvas"}

    parser = Visual()
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8"
    try:
        parser.feed(data[:65536].decode(encoding, errors="ignore"))
    except AssertionError:
        # HTMLParser rejects malformed declarations in untrusted HTML.
        return False
    return parser.found


def _current_writes(root, writes, suffixes, before):
    """Use only completed writes in this turn's delivery directory."""
    current = {}
    for target in writes:
        if not target.is_relative_to(root) or target.suffix.lower() not in suffixes:
            continue
        rel = target.relative_to(root)
        if (any(p.startswith(".") or p in _EXCLUDED for p in rel.parts)
                or delivery_manifest.classify_name(rel) in {"internal", "evidence"}):
            continue
        try:
            if target.resolve(strict=True) == target:
                info = target.lstat()
                stamp = (info.st_ino, info.st_size, info.st_mtime_ns)
                if before is None or stamp != before.get(rel.as_posix()):
                    current[rel.as_posix()] = stamp
        except (OSError, RuntimeError):
            continue
    return current


def assess(cwd, key, kind, before, answer, writes, correcting=False, *, image_digests=None, published_image=False,
           presented=frozenset()):
    if not kind or len(answer) > 256 * 1024:
        return [], ""
    visual = FORMATS[kind] <= FORMATS["drawing"]
    references: set[str] = set()
    targets, prose = _destinations(answer, references=references if visual else None)
    try:
        root = _root(cwd, key)
    except ValueError:
        return [], ""
    prefix = ".soduwork-drafts/%s/" % key if key else ""
    current = _current_writes(root, writes, FORMATS["drawing"] if visual else FORMATS[kind], before)
    if references:
        references.difference_update(targets)
        current = {name: stamp for name, stamp in current.items()
                   if not {name, prefix + name, (root / name).as_posix()} & references}
    affirmative = claims_delivery(answer)
    question = answer.rstrip().endswith(("?", "？")) and not affirmative
    if visual and question and re.search(r"已(?:经)?完成|完成了|\b(?:done|completed)\b", prose, re.I):
        question = False
    # A local product link or present receipt is a declaration even when
    # the answer also describes an unsuccessful export.
    declared_types: set[str] = set()
    evidence = bool(presented)
    if visual:
        suffixes = {Path(name).suffix.lower() for name in targets
                    if not re.match(r"^(?:[a-z][\w+.-]*:)?//", name, re.I)} & FORMATS["drawing"]
        suffixes.update(path.suffix.lower() for path in presented)
        # A declaration identifies one product. Never substitute a different
        # .htm for the linked .html, or hide the other half of a pair.
        for part in kind.split("+"):
            if FORMATS[part] & suffixes:
                declared_types.update(FORMATS[part])
        evidence |= bool(current or published_image or suffixes and not question)
    claimed = evidence or correcting or affirmative
    if not claimed and not current:
        return [], ""
    if correcting and not evidence and answer and (_NEGATIVE.search(answer) or question):
        return [], ""
    after = inventory(cwd, key, kind) if before is not None and claimed else None
    changed = {name: stamp for name, stamp in (after or {}).items() if before.get(name) != stamp}
    # A completed write is evidence even in a workspace too large to inventory.
    changed.update({name: stamp for name, stamp in current.items() if Path(name).suffix.lower() in FORMATS[kind]})
    # A label such as [puppy.png](missing.png) cannot vouch for its destination.
    remaining, links = set(kind.split("+")), []
    if published_image:
        # The scratch collector only publishes verified, requested PNG/GIF files.
        remaining.difference_update({"drawing", "image", "png", "gif"})
    inconclusive = False
    budget = 16 * 1024 * 1024
    image_digests = image_digests or {}
    for name, stamp in changed.items():
        relative = prefix + name
        target = Path(cwd, relative)
        paths = {name, relative, target.as_posix()}
        linked = bool(paths & targets)
        declared = linked or target in presented
        visual_page = kind == "drawing" and target.suffix.lower() in FORMATS["html"]
        if not declared and (target.suffix.lower() in declared_types or paths & references):
            continue
        if not declared and (visual_page or name not in current and not _mentions(prose, name, relative)):
            continue
        size = stamp[1]
        if size > budget:
            inconclusive = True
            continue
        budget -= size
        try:
            data = codex_generated_image._read_package_file(target, expected_stamp=stamp)
        except (ValueError, OSError):
            inconclusive = True
            continue
        digest = image_digests.get(target)
        if digest is not None and hashlib.sha256(data).digest() != digest:
            # An externally replaced native image is not the original write.
            # Suppress its automatic link without replaying a description.
            if not (declared or affirmative or correcting or "+" in kind):
                inconclusive = True
            continue
        if delivery_manifest.validate_bytes(name, data)["state"] != "passed":
            continue
        if visual_page and not _visual_page(data):
            continue
        remaining = {part for part in remaining if target.suffix.lower() not in FORMATS[part]}
        # The declaration or successful write identifies an unnamed file.
        if not linked and not any(ord(c) < 32 for c in name):
            links.append(_link(name))
    if not remaining or inconclusive or after is None:
        return links, ""
    return [], LINK_REQUEST if changed else CORRECTION
