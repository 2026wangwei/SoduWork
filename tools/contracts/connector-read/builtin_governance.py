"""Build a per-tool QA worklist. Validate synthetic inputs only, never invoke providers."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import builtin_inventory as inventory  # noqa: E402
import builtin_quality as qa  # noqa: E402
import builtin_retest as retest  # noqa: E402
from app.services import connector_database_change as changes, connector_database_extra as db  # noqa: E402

REPORT = inventory.REPORT.with_name("builtin-governance.md")
# Start with one reproducible business question, not an identity or connectivity check.
# Deliberately keyed by provider. New providers need a reviewer to choose a real first case.
FOCUS = {
    "airtable": ("list_records", "按表复核可见行及隐藏字段", "Check visible rows and hidden fields per table"),
    "aliyun-ecs": ("describe_instances", "按地域核对实例，含空地域", "Compare instances by region, including an empty region"),
    "asana": ("list_tasks", "比对两个工作区的任务范围", "Compare tasks across two workspaces"),
    "aws-ec2": ("describe_instances", "切换区域，核对实例与分页", "Verify instance pages after switching regions"),
    "azure": ("list_virtual_machines", "切换订阅，核对虚拟机归属", "Verify VM ownership across subscriptions"),
    "canva": ("list_designs", "核对共享与私有设计的可见性", "Compare shared and private design visibility"),
    "clickhouse": ("read_rows", "按排序键重复值核对分页，保留原生写入语义", "Check duplicate sort keys and native write semantics"),
    "clickup": ("list_tasks", "比对指定列表和空列表", "Compare a populated and an empty list"),
    "confluence": ("search_content_cql", "固定查询，复核受限空间结果", "Pin the query and check restricted spaces"),
    "discord": ("list_channel_messages", "用两种频道角色对照消息范围", "Compare message visibility for two channel roles"),
    "dropbox": ("list_folder_continue", "复用同一目录的游标并检查末页", "Check same-folder cursors and the final page"),
    "elasticsearch": ("search_documents", "核对指定索引的命中与返回字段", "Check hits and projected fields for one index"),
    "elevenlabs": ("list_voices", "复核声音列表价值，跳过收费合成", "Assess voice listing without paid synthesis"),
    "excel-online": ("get_used_range", "在同一工作簿内核对空表和有效区域", "Check empty sheets and used ranges in one workbook"),
    "figma": ("get_file", "核对项目内文件及访问撤销", "Check a project file before and after revocation"),
    "ga4": ("run_report", "与同一日期范围的指标报表对账", "Reconcile metrics over the same dates"),
    "github": ("list_repository_issues", "对照仓库中议题和拉取请求的统计口径", "Compare issue and pull request counting rules"),
    "gitlab": ("list_project_issues", "核对不同项目中的同号议题", "Compare identical issue numbers across projects"),
    "gmail": ("get_message", "仅核对收件箱详情的主题与日期", "Check inbox subject and date only"),
    "google-ads": ("search_stream", "核对客户范围和分批结果总量", "Reconcile customer scope and streamed batches"),
    "google-calendar": ("list_events", "比对日历边界与跨时区事件", "Check calendar scope and events across time zones"),
    "google-cloud": ("get_instance", "以区域区分同名实例", "Disambiguate same-name instances by zone"),
    "google-drive": ("get_file_metadata", "核对修改日期且排除回收站文件", "Check modification dates and exclude trashed items"),
    "google-meet": ("get_space", "使用既有会议空间，不创建会议", "Read an existing space without creating a meeting"),
    "google-sheets": ("get_values", "核对 A1 范围和尾部空单元格", "Check an A1 range and trailing empty cells"),
    "huawei-cloud": ("list_servers", "按项目核对服务器范围和空页", "Compare servers and empty pages per project"),
    "hubspot": ("get_contact", "核对生命周期阶段及已归档联系人", "Check lifecycle stages and archived contacts"),
    "intercom": ("list_conversations", "核对工作区归属和会话分页", "Check workspace ownership and conversation pages"),
    "jira": ("get_issue", "核对分派给本人的工单状态与日期", "Check status and date for an assigned issue"),
    "kling": ("get_video_task", "核对账号类型，仅检查既有任务", "Check account type using an existing task only"),
    "linear": ("list_issues", "分别验收 MCP 与 GraphQL 的工单范围", "Check issue visibility separately via MCP and GraphQL"),
    "mailchimp": ("list_audiences", "按账号核对受众列表，不新增成员", "Compare audiences by account without adding members"),
    "microsoft-teams": ("list_channel_messages", "比对团队与频道对应关系", "Check team and channel pairing"),
    "miro": ("list_board_items", "核对指定画板的条目与末页", "Check board items and final page"),
    "mongodb": ("list_collections", "只核对首批集合数量及是否还有下一页", "Check first-batch count and more-results flag only"),
    "mysql": ("list_tables", "核对首批表数，另测 InnoDB 跨表回滚", "Check first-batch count and separately test InnoDB rollback"),
    "notion": ("query_data_source", "核对数据源范围及游标翻页", "Check data source scope and cursor pagination"),
    "onedrive": ("get_item", "从同一驱动器的列表定位条目", "Resolve an item from the same drive listing"),
    "outlook": ("list_messages", "复核两个文件夹的消息范围", "Compare messages in two folders"),
    "postgres": ("read_rows", "核对不同模式下同名表，另测撤权与回滚", "Check same-name tables across schemas, revocation and rollback"),
    "redis": ("scan_keys", "核对前缀、重复键和游标终止条件", "Check prefixes, repeated keys and cursor termination"),
    "runway": ("get_task", "复核既有任务状态查询价值，跳过生成", "Assess status lookup for an existing task only"),
    "s3": ("list_objects", "核对桶、前缀及翻页，不上传对象", "Check bucket, prefix and pages without uploading"),
    "salesforce": ("query_soql", "固定 SOQL 字段，核对对象与翻页", "Pin SOQL fields and check object scope and pages"),
    "sharepoint": ("list_site_drives", "按站点核对文档库归属", "Check document library ownership per site"),
    "shopify": ("get_product", "固定查询并核对店铺与商品全局标识", "Pin query and verify store and product identity"),
    "slack": ("conversations_history", "对照频道成员资格和历史记录范围", "Check membership against channel history"),
    "sqlite": ("read_rows", "比对独立连接的可见性，另测只读文件", "Compare visibility across connections and test read-only files"),
    "stripe": ("get_balance", "仅核对测试账户的分币种余额", "Compare balances by currency on a test account only"),
    "telegram": ("get_chat", "核对会话归属和请求路径脱敏", "Check chat ownership and path redaction"),
    "tencent-cloud": ("describe_instances", "按地域及可用区复核实例", "Compare instance region and zone"),
    "tencent-meeting": ("list_user_meetings", "对照指定用户的会议列表", "Check meetings for the selected user"),
    "trello": ("list_board_cards", "核对看板范围和查询参数脱敏", "Check board scope and query redaction"),
    "volcengine-ark": ("get_video_task", "复核既有视频任务，不发起付费生成", "Check an existing video task without generation"),
    "volcengine-ecs": ("describe_instance_types", "按地域对照可用规格", "Compare available instance types per region"),
    "yuque": ("list_repo_docs", "核对知识库边界和未共享文档", "Check repository boundaries and unshared documents"),
    "zendesk": ("get_ticket", "对照列表与详情中的工单状态", "Compare ticket status across list and detail"),
    "zoho-crm": ("list_records", "核对两个模块的字段与记录范围", "Compare field and record scope across two modules"),
    "zoom": ("get_meeting", "从已有会议列表核对会议详情", "Check details against an existing meeting list"),
}

# Work order, never a runtime priority or a quality badge.
LANES = {
    "database": ("保留数据库驱动，先测原生语义", "Retain database drivers and verify native semantics"),
    "pilot": ("复核现有只读试点", "Review existing read pilots"),
    "projection": ("评估只读字段映射，逐工具迁移", "Evaluate read projections one tool at a time"),
    "native": ("保留专用驱动，验证签名与资源范围", "Retain dedicated drivers and check signatures and resource scope"),
    "review": ("先复核请求语义或凭据位置", "Review request semantics or credential placement first"),
    "hidden": ("保持搜索可见，先核实使用需求", "Keep search-only visibility pending a usage review"),
    "disabled": ("保留已有连接，停止新验收", "Preserve existing connections and stop new acceptance"),
}


def lane(row):
    if row["quality"]["status"] == "disabled":
        return "disabled"
    if not row["quality"]["listed"]:
        return "hidden"
    if row["family"] == "DB":
        return "database"
    if row["bridge"]:
        return "pilot"
    if row["family"] != "HTTP":
        return "native"
    return "projection" if row["decision"] == "Project" else "review"


# Values constructed locally. Never copy examples, credentials or customer data from a profile.
STRINGS = (
    "sample", "A", "1234567890", "appfixture1234567890", "a" * 24, "a" * 32, "a" * 36,
    "fixture@example.invalid", "2020-01-01", "2020-01-01T12:00:00Z", "sample-zone1-a",
    "text/plain", "CDEMO1", "https://example.invalid", "gid://shopify/Product/1",
)


def sample(schema):
    if schema.get("enum"):
        return schema["enum"][0]
    kind = schema["type"]
    if kind == "object":
        result = {key: sample(schema["properties"][key]) for key in schema.get("required", [])}
        if not result and schema.get("additionalProperties") is True:
            return {"label": "sample"}
        return result
    if kind == "array":
        return [sample(schema["items"]) for _ in range(max(1, schema.get("minItems", 0)))]
    if kind == "integer":
        return schema.get("minimum", 1)
    if kind == "string":
        for value in STRINGS:
            if (schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", 10000)
                    and re.search(schema.get("pattern", ""), value)):
                return value
    raise ValueError("Add a reviewed synthetic fixture for the new parameter shape")


def change_sample(kind, operation):
    args = {"operation": operation, changes.TARGET[kind]: "sample"}
    if operation in ("insert", "update", "delete"):
        if kind == "elasticsearch":
            args["id"] = "sample"
        elif operation != "insert" and kind != "redis":
            args["where"] = {"_id" if kind == "mongodb" else "id": 1}
        if operation != "delete":
            if kind == "redis":
                args["text"] = "sample"
            else:
                args["values"] = {"label": "sample"}
    elif operation == "create_table":
        args.update(columns={"id": "integer"}, primary_key="id")
    elif operation == "add_column" or operation == "create_index" and kind == "elasticsearch":
        args["columns"] = {"label": "text"}
    elif operation == "drop_column" or kind == "mongodb" and operation in ("create_index", "drop_index"):
        args["column"] = "label"
    elif operation not in ("drop_table", "create_collection", "drop_collection", "drop_index"):
        raise ValueError(f"Review the new database operation {operation}")
    return args


def cases(kind, tool):
    schema = tool["inputSchema"]
    if schema.get("additionalProperties") is not False:
        raise ValueError("Review undeclared top-level arguments")
    if tool["name"] == "database_change":
        accepted = [change_sample(kind, op) for op in schema["properties"]["operation"]["enum"]]
    else:
        accepted = [sample(schema)]
    first = accepted[0]
    invalid = [[], {**first, "undeclared_fixture": True}]
    invalid.extend({k: v for k, v in first.items() if k != name} for name in schema["required"])
    invalid.extend({**first, name: None} for name in schema["properties"])
    return {"provider": kind, "tool": tool["name"], "accept": accepted, "reject": invalid}


# Run the bundled input validator in one process. It resolves the installed schemas
# independently. No HTTP runtime, credential store or executable provider is loaded.
NODE_CHECK = """
const { provider, input } = require('./skills/mcp-tools/connectors/validation.cjs');
const cache = new Map();
const batches = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
for (const row of batches) {
  if (!cache.has(row.provider)) cache.set(row.provider, provider(row.provider));
  const schema = cache.get(row.provider).tools.find(tool => tool.name === row.tool).inputSchema;
  for (const mode of ['accept', 'reject']) {
    for (const request of row[mode]) {
      let accepted = false;
      try { input(request, schema); accepted = true; } catch {}
      if (accepted !== (mode === 'accept')) {
        throw Error('Review input contract ' + row.provider + '/' + row.tool + ' ' + mode);
      }
    }
  }
}
"""


def validate_node(batches):
    subprocess.run(["node", "-e", NODE_CHECK], input=json.dumps(batches).encode(),
                   cwd=inventory.ROOT, check=True, timeout=30)


def validate_database(doc, batch):
    for mode in ("accept", "reject"):
        for values in batch[mode]:
            try:
                args = db._arguments(doc["id"], batch["tool"], values, tools=doc["tools"])
                if batch["tool"] == "database_change":
                    changes.validate_change(doc["id"], args)
            except db.InputError:
                if mode == "reject":
                    continue
                raise ValueError(f"Database rejected fixture for {doc['id']}/{batch['tool']}") from None
            if mode == "reject":
                raise ValueError(f"Database accepted invalid fixture for {doc['id']}/{batch['tool']}")


def track(tool, candidates):
    if tool["access"] == "host":
        return "host"
    if tool["access"] == "nonread":
        return "nonread"
    if tool["name"] in candidates:
        return "business"
    if tool["name"] in ("ping", "query_sql"):
        return tool["name"]
    raise ValueError("Read tool needs a separate acceptance plan")


def review(row, doc, batches):
    key = row["id"]
    quality = row["quality"]
    target, zh, en = FOCUS[key]
    candidates = qa.quality.candidates(doc)
    if target not in candidates:
        raise ValueError(f"First case must be a business read for {key}")
    if quality["pilotTools"] and target not in quality["pilotTools"]:
        raise ValueError(f"First case must stay inside the reviewed pilot for {key}")
    by_name = {tool["name"]: tool for tool in doc["tools"]}
    tools = []
    for tool in row["tools"]:
        name = tool["name"]
        batch = cases(key, by_name[name])
        if row["family"] == "DB":
            validate_database(doc, batch)
        batches.append(batch)
        tools.append({
            "name": name, "track": track(tool, candidates), "bridged": tool["bridged"],
            "acceptedForBusinessRead": name in quality["verifiedTools"],
            "positiveInputs": len(batch["accept"]), "negativeInputs": len(batch["reject"]),
        })
    return {
        "provider": key, "revision": qa.quality.revision(doc), "lane": lane(row),
        "quality": quality["status"], "configCheckOnly": not row["probe"],
        "firstRead": None if quality["status"] == "disabled" else target, "comparison": {"zh": zh, "en": en}, "tools": tools,
    }


def matrix():
    rows = inventory.inventory()
    keys = {row["id"] for row in rows}
    if keys != set(FOCUS):
        raise ValueError(f"Review added or retired providers: {sorted(keys ^ set(FOCUS))}")
    batches = []
    providers = []
    for row in rows:
        doc = qa.connector_catalog.load_provider(inventory.SOURCES / (row["id"] + ".json"))
        providers.append(review(row, doc, batches))
    validate_node(batches)
    return {"version": 1, "mode": "offline-input-validation", "businessChecks": list(qa.quality.CHECKS),
            "providers": providers}


def markdown(data):
    providers = data["providers"]
    tools = [t for row in providers for t in row["tools"]]
    accepted = sum(t["positiveInputs"] for t in tools)
    rejected = sum(t["negativeInputs"] for t in tools)
    verified = sum(t["acceptedForBusinessRead"] for t in tools)
    tracks = Counter(t["track"] for t in tools)
    lanes = Counter(p["lane"] for p in providers)
    digest = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    lines = [
        "# 内置连接器验收顺序 · Bundled connector review order",
        "",
        "[现有清单 / Inventory](builtin-inventory.md) · [业务验收](quality.zh-CN.md) · [Acceptance](quality.md)",
        "",
        f"**{len(providers)}** 个连接器 / providers · **{len(tools)}** 个工具 / tools · "
        f"**{accepted}** 个合成输入通过 / inputs accepted · **{rejected}** 个合成输入拒绝 / inputs rejected",
        "",
        "以下是建议安排。一个连接器只进入一组。数据库组包含 MySQL 和 MongoDB 两个只读试点。"
        "计划不改变目录、账号、授权或已建连接。示例对照项需要在获准的测试环境另行核验。",
        "",
        "Each provider has one proposed work queue. MySQL and MongoDB pilots are in the database group. "
        "This plan leaves listings, grants and connections untouched. Reviewers need an approved environment "
        "to perform the comparisons below.",
        "",
        f"**{verified}** 个只读工具已有人工业务验收记录 / read tools with a recorded business review. "
        "配置检查、合成测试或驱动实测均不会自动提升质量等级。"
        "Configuration, fixtures and driver tests cannot promote a tool.",
        "",
        "## 每项工具如何验收 · Test tracks",
        "",
        "| JSON 分类 / Track | 数量 / Count | 验收动作 / Required review |",
        "|---|---:|---|",
        f"| `business` | {tracks['business']} | 获准后对照实际业务值、字段、拒绝和撤权，逐项提交证据。"
        "Compare business values, field scope, denial and revocation after authorization. Review each tool separately. |",
        f"| `query_sql` | {tracks['query_sql']} | 用独立数据库用例检查参数绑定与写入拒绝。"
        "Test parameter binding and write rejection separately. |",
        f"| `ping` | {tracks['ping']} | 仅核对连通性。Connectivity only. |",
        f"| `host` | {tracks['host']} | 核对宿主对 Agent 不暴露账号探测工具。"
        "Verify the host withholds identity probes from the Agent. |",
        f"| `nonread` | {tracks['nonread']} | 单独复核副作用、计费与失败恢复，调用方决定审批与提交。"
        "Review side effects, cost and recovery separately. The caller owns approval and commit decisions. |",
        "",
        "这些分类描述 SoduWork 的验收范围，不能作为直连权限配置。数据库事务与单次操作的边界见"
        "[直连说明](../../../../tools/connector-runtime/README.zh-CN.md)。",
        "",
        "Tracks describe SoduWork test scope. They grant no direct access. "
        "See the [direct SDK](../../../../tools/connector-runtime/README.md) for transaction boundaries.",
    ]
    for key, (zh, en) in LANES.items():
        if not lanes[key]:
            continue
        lines.extend([
            "",
            f"## {zh} · {en} ({lanes[key]})",
            "",
            "| ID | 首测 / First read | 对照项 / Comparison |",
            "|---|---|---|",
        ])
        for p in providers:
            if p["lane"] == key:
                lines.append(f'| `{p["provider"]}` | `{p["firstRead"] or "—"}` | '
                             f'{p["comparison"]["zh"]} · {p["comparison"]["en"]} |')
    lines.extend([
        "",
        "## 复现与交接 · Reproduction and handoff",
        "",
        "在仓库根目录运行。每次检查全部目录，使用 Node 输入校验器和数据库的 Python 参数校验器。"
        "合成测试覆盖声明参数、错误参数类型、缺失必填项、未声明字段和数据库变更的各操作类型。"
        "不加载账号、不执行工具、不核验上游业务结果。",
        "",
        "Run from the repository root. Every run checks the full catalog using the Node input validator "
        "and, for databases, the Python argument validator. Fixtures exercise declared shapes, invalid "
        "types, missing required fields, unknown fields and database change operations. No accounts, "
        "tool execution or service responses are involved.",
        "",
        "```sh",
        "python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --check",
        "python3 -I -B -S tools/contracts/connector-read/test_builtin_governance.py",
        "python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --provider jira",
        "python3 -I -B -S tools/contracts/connector-read/builtin_quality.py --draft jira",
        "```",
        "",
        "省略参数可导出全部 JSON 任务。对照修订摘要，只为实际核验的工具填写业务验收表。"
        "发布前须人工复核。使用 `--markdown` 生成候选清单并审核差异。新增连接器须先指定首测项。",
        "",
        "Omit arguments for the full JSON checklist. Match revisions and keep only tested tools in the evidence form. "
        "A human review is required before publication. Use `--markdown` to generate and review proposed changes. "
        "Select a first case for each new provider.",
        "",
        f"任务清单摘要 / Checklist SHA-256  `{digest}`",
    ])
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--provider", metavar="ID", help="Export tasks for one provider after checking all contracts")
    mode.add_argument("--pilots", action="store_true", help="List only the active pilot tools for human review")
    mode.add_argument("--since", metavar="COMMIT", help="List candidates for retesting after local driver changes")
    mode.add_argument("--markdown", action="store_true", help="Print the proposed review order")
    mode.add_argument("--check", action="store_true", help="Fail on drift from the reviewed checklist")
    args = parser.parse_args()
    if args.provider is not None and args.provider not in FOCUS:
        parser.error("Unknown provider ID")
    try:
        data = matrix()
        if args.check:
            if markdown(data) != REPORT.read_text(encoding="utf-8"):
                raise ValueError("Checklist changed. Compare --markdown and review before updating.")
            print("Matched reviewed checklist and passed synthetic input contracts.")
        elif args.markdown:
            sys.stdout.buffer.write(markdown(data).encode())
        else:
            if args.provider:
                data["providers"] = [p for p in data["providers"] if p["provider"] == args.provider]
            elif args.pilots:
                data = retest.select(data)
            elif args.since is not None:
                base, paths = retest.changes(inventory.ROOT, args.since)
                data = {**retest.select(data, paths), "base": base}
            sys.stdout.buffer.write((json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"Review failed: {exc}\n")


if __name__ == "__main__":
    main()
