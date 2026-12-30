"""Cross-check the three bundled catalogs offline. Inventory never grants access."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
SOURCES = ROOT / "skills/mcp-tools/connectors/providers"
REPORT = ROOT / "docs/superpowers/plans/connector-platform/builtin-inventory.md"
REVIEW = {
    "salesforce": "SOQL",
    "telegram": "URL path",
    "trello": "URL query",
    "linear": "MCP + GraphQL",
    "shopify": "GraphQL",
}


def inventory():
    # No application startup, user configuration, network, vault or persistent database.
    sys.path.insert(0, str(ROOT / "hub-backend"))
    from app.services.connector_catalog import load_provider
    from app.services.connector_model_policy import allowed
    from app.services import connector_quality

    peer = Path(__file__).with_name("builtin-contracts.cjs")
    clients = json.loads(subprocess.check_output(["node", str(peer)], cwd=ROOT))
    by_id = {entry["id"]: entry for entry in clients}
    files = sorted(SOURCES.glob("*.json"))
    if not files or len(by_id) != len(clients) or set(by_id) != {p.stem for p in files}:
        raise ValueError("Bundled provider lists differ")
    records = connector_quality.load_manifest(SOURCES.parent)
    if set(records) - by_id.keys():
        raise ValueError("Unknown provider in connector quality manifest")
    rows = []
    for path in files:
        doc = load_provider(path)
        quality = connector_quality.project(doc, records)
        rows.append(normalize(doc, by_id[path.stem], allowed, quality))
    return rows


def normalize(doc, peer, allowed, quality=None):
    ident = doc["id"]
    if peer["id"] != ident or peer["tools"] != [[t["name"], t["readOnly"]] for t in doc["tools"]]:
        raise ValueError(f"Tool name or access mismatch for {ident}")
    spec = {"command": "soduwork-connector", "args": [ident]}
    if ident in {"sqlite", "postgres", "mysql"}:
        # Inventory counts potential reads. An actual connection must opt in.
        spec["env"] = {"SQL_QUERY_TABLES": "fixture"}
    bridge = peer["bridge"]
    exposed = bridge["fields"] if bridge else {}
    tools = []
    for tool in doc["tools"]:
        name = tool["name"]
        access = "nonread"
        if tool["readOnly"]:
            access = "read" if allowed(spec, name) else "host"
        tools.append({"name": name, "access": access, "bridged": name in exposed,
                      "post": tool.get("method") == "POST"})
    if not set(exposed) <= {t["name"] for t in tools if t["access"] == "read"}:
        raise ValueError(f"Bridge exceeds read policy for {ident}")
    if quality and quality["status"] != "disabled" and set(quality["pilotTools"]) != set(exposed):
        raise ValueError(f"Pilot scope differs from the bundled bridge for {ident}")
    family = peer["family"]
    if not any(t["access"] == "read" for t in tools):
        decision = "Blocked"
    elif bridge:
        decision = "Pilot"
    elif quality and not quality["listed"]:
        decision = "Hold"
    elif ident in REVIEW:
        decision = REVIEW[ident]
    elif family != "HTTP":
        decision = "Driver"
    else:
        decision = "POST" if any(t["post"] and t["access"] == "read" for t in tools) else "Project"
    return {
        "id": ident, "name": doc["name"], "family": family, "auth": doc["auth"]["type"],
        "login": (doc.get("accountLogin") or {}).get("family"), "probe": peer["probe"],
        "manualEvidence": "declared-untested" if any("未做真实连接实测" in text
            for text in doc.get("limitations", [])) else "unconfirmed",
        "decision": decision, "bridge": bridge, "tools": tools, "quality": quality,
    }


def markdown(entries):
    tools = [t for row in entries for t in row["tools"]]
    counts = {kind: sum(t["access"] == kind for t in tools) for kind in ("read", "host", "nonread")}
    lines = [
        "# 内置连接器去留清单 · Bundled connector inventory",
        "",
        "[中文说明](builtins.zh-CN.md) · [English guide](builtins.md)",
        "",
        f"**{len(entries)}** 个连接器 / providers · **{len(tools)}** 个工具 / tools · "
        f"**{counts['read']}** 个候选读取 / potential reads · **{counts['host']}** 个宿主保留 / host only · "
        f"**{counts['nonread']}** 个非只读 / non-read · **{sum(t['bridged'] for t in tools)}** 个已桥接 / bridged.",
        "",
        "候选只读已扣除宿主专用工具，含数据库 ping。实际授权可能更小。数字依次为候选读取、宿主保留、非只读和已桥接。"
        "已桥接是候选读取的子集。点击名称可查看声明，所有结论仅基于本地源码。",
        "",
        "Counts show potential reads (including database ping), host-only reads, non-reads and the bridged subset "
        "of potential reads. Individual grants can narrow access. Names link to the local source definitions.",
        "",
        "- **Hold** 优先复核是否下架默认入口，保留旧连接 / Review default visibility first, preserve existing connections.",
        "- **Pilot** 部分只读试点 / Limited read pilot. **Driver** 保留专用驱动 / Retain dedicated execution.",
        "- **Project** 需审核字段与范围 / Review projection and scope. **POST** 需固定只读请求 / Pin read-only requests.",
        "- **SOQL, URL, MCP, GraphQL** 先复核查询、凭据位置或双协议 / Review query policy, credential placement or dual paths.",
        "- **配置 / Config** 仅配置检查。**探测 / Probe** 有探测路径，未调用。"
        "Availability of a probe does not prove authentication or business access.",
        "- **未测 / Untested** 声明自述未做真实连接实测。**待核 / Unknown** 缺少本次可核实的验收记录。"
        "Neither label proves the current state of any live service.",
        "",
        "业务分级见[验收说明](quality.zh-CN.md)。仅已验证列出的工具通过验收。"
        "See [quality levels](quality.md) for the scope of each status.",
        "",
        "| 连接器 / Provider | 业务 / Quality | 执行 / Runtime | 读 / 宿主 / 非读 / 桥接 | 方案 / Decision | 探测 / Check | 原声明 / Source | 候选读取 / Potential reads |",
        "|---|---|---|---|---|---|---|---|",
    ]
    order = {"Blocked": 0, "Hold": 1, "Pilot": 2, "Driver": 4, "POST": 5, "Project": 6}
    for row in sorted(entries, key=lambda item: (order.get(item["decision"], 3), item["id"])):
        ops = row["tools"]
        amounts = [sum(t["access"] == kind for t in ops) for kind in counts] + [sum(t["bridged"] for t in ops)]
        label = row["name"].replace("|", " ").replace("[", "").replace("]", "")
        link = f'[{label}](../../../../skills/mcp-tools/connectors/providers/{row["id"]}.json)'
        probe = "探测" if row["probe"] else "**配置**"
        live = "未测" if row["manualEvidence"] == "declared-untested" else "待核"
        reads = ", ".join(f'`{t["name"]}`' for t in ops if t["access"] == "read")
        quality = row["quality"]
        state = {"pending": "待验证", "pilot": "试验中", "verified": "已验证", "disabled": "已停用"}[quality["status"]]
        if quality["verifiedTools"]:
            state += " " + ", ".join(quality["verifiedTools"])
        if not quality["listed"] and quality["status"] != "disabled":
            state += " · 搜索可见"
        lines.append(f'| {link} | {state} | {row["family"]} | {" / ".join(map(str, amounts))} | {row["decision"]} '
                     f'| {probe} | {live} | {reads} |')
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--markdown", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    rows = inventory()
    if args.check:
        if markdown(rows) != REPORT.read_text(encoding="utf-8"):
            raise SystemExit("Inventory changed. Review the differences before refreshing the report.")
        print(f"Matched {len(rows)} providers across Hub, desktop, Runner and reviewed declarations.")
    elif args.markdown:
        print(markdown(rows), end="")
    else:
        print(json.dumps({"version": 1, "providers": rows}, ensure_ascii=False, indent=2))
