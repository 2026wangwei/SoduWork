# 内置连接器验收顺序 · Bundled connector review order

[现有清单 / Inventory](builtin-inventory.md) · [业务验收](quality.zh-CN.md) · [Acceptance](quality.md)

**59** 个连接器 / providers · **221** 个工具 / tools · **258** 个合成输入通过 / inputs accepted · **1119** 个合成输入拒绝 / inputs rejected

以下是建议安排。一个连接器只进入一组。数据库组包含 MySQL 和 MongoDB 两个只读试点。计划不改变目录、账号、授权或已建连接。示例对照项需要在获准的测试环境另行核验。

Each provider has one proposed work queue. MySQL and MongoDB pilots are in the database group. This plan leaves listings, grants and connections untouched. Reviewers need an approved environment to perform the comparisons below.

**0** 个只读工具已有人工业务验收记录 / read tools with a recorded business review. 配置检查、合成测试或驱动实测均不会自动提升质量等级。Configuration, fixtures and driver tests cannot promote a tool.

## 每项工具如何验收 · Test tracks

| JSON 分类 / Track | 数量 / Count | 验收动作 / Required review |
|---|---:|---|
| `business` | 135 | 获准后对照实际业务值、字段、拒绝和撤权，逐项提交证据。Compare business values, field scope, denial and revocation after authorization. Review each tool separately. |
| `query_sql` | 3 | 用独立数据库用例检查参数绑定与写入拒绝。Test parameter binding and write rejection separately. |
| `ping` | 4 | 仅核对连通性。Connectivity only. |
| `host` | 24 | 核对宿主对 Agent 不暴露账号探测工具。Verify the host withholds identity probes from the Agent. |
| `nonread` | 55 | 单独复核副作用、计费与失败恢复，调用方决定审批与提交。Review side effects, cost and recovery separately. The caller owns approval and commit decisions. |

这些分类描述 SoduWork 的验收范围，不能作为直连权限配置。数据库事务与单次操作的边界见[直连说明](../../../../tools/connector-runtime/README.zh-CN.md)。

Tracks describe SoduWork test scope. They grant no direct access. See the [direct SDK](../../../../tools/connector-runtime/README.md) for transaction boundaries.

## 保留数据库驱动，先测原生语义 · Retain database drivers and verify native semantics (7)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `clickhouse` | `read_rows` | 按排序键重复值核对分页，保留原生写入语义 · Check duplicate sort keys and native write semantics |
| `elasticsearch` | `search_documents` | 核对指定索引的命中与返回字段 · Check hits and projected fields for one index |
| `mongodb` | `list_collections` | 只核对首批集合数量及是否还有下一页 · Check first-batch count and more-results flag only |
| `mysql` | `list_tables` | 核对首批表数，另测 InnoDB 跨表回滚 · Check first-batch count and separately test InnoDB rollback |
| `postgres` | `read_rows` | 核对不同模式下同名表，另测撤权与回滚 · Check same-name tables across schemas, revocation and rollback |
| `redis` | `scan_keys` | 核对前缀、重复键和游标终止条件 · Check prefixes, repeated keys and cursor termination |
| `sqlite` | `read_rows` | 比对独立连接的可见性，另测只读文件 · Compare visibility across connections and test read-only files |

## 复核现有只读试点 · Review existing read pilots (4)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `gmail` | `get_message` | 仅核对收件箱详情的主题与日期 · Check inbox subject and date only |
| `google-drive` | `get_file_metadata` | 核对修改日期且排除回收站文件 · Check modification dates and exclude trashed items |
| `hubspot` | `get_contact` | 核对生命周期阶段及已归档联系人 · Check lifecycle stages and archived contacts |
| `jira` | `get_issue` | 核对分派给本人的工单状态与日期 · Check status and date for an assigned issue |

## 评估只读字段映射，逐工具迁移 · Evaluate read projections one tool at a time (26)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `airtable` | `list_records` | 按表复核可见行及隐藏字段 · Check visible rows and hidden fields per table |
| `asana` | `list_tasks` | 比对两个工作区的任务范围 · Compare tasks across two workspaces |
| `canva` | `list_designs` | 核对共享与私有设计的可见性 · Compare shared and private design visibility |
| `clickup` | `list_tasks` | 比对指定列表和空列表 · Compare a populated and an empty list |
| `confluence` | `search_content_cql` | 固定查询，复核受限空间结果 · Pin the query and check restricted spaces |
| `discord` | `list_channel_messages` | 用两种频道角色对照消息范围 · Compare message visibility for two channel roles |
| `excel-online` | `get_used_range` | 在同一工作簿内核对空表和有效区域 · Check empty sheets and used ranges in one workbook |
| `figma` | `get_file` | 核对项目内文件及访问撤销 · Check a project file before and after revocation |
| `github` | `list_repository_issues` | 对照仓库中议题和拉取请求的统计口径 · Compare issue and pull request counting rules |
| `gitlab` | `list_project_issues` | 核对不同项目中的同号议题 · Compare identical issue numbers across projects |
| `google-calendar` | `list_events` | 比对日历边界与跨时区事件 · Check calendar scope and events across time zones |
| `google-meet` | `get_space` | 使用既有会议空间，不创建会议 · Read an existing space without creating a meeting |
| `google-sheets` | `get_values` | 核对 A1 范围和尾部空单元格 · Check an A1 range and trailing empty cells |
| `intercom` | `list_conversations` | 核对工作区归属和会话分页 · Check workspace ownership and conversation pages |
| `mailchimp` | `list_audiences` | 按账号核对受众列表，不新增成员 · Compare audiences by account without adding members |
| `microsoft-teams` | `list_channel_messages` | 比对团队与频道对应关系 · Check team and channel pairing |
| `miro` | `list_board_items` | 核对指定画板的条目与末页 · Check board items and final page |
| `onedrive` | `get_item` | 从同一驱动器的列表定位条目 · Resolve an item from the same drive listing |
| `outlook` | `list_messages` | 复核两个文件夹的消息范围 · Compare messages in two folders |
| `sharepoint` | `list_site_drives` | 按站点核对文档库归属 · Check document library ownership per site |
| `slack` | `conversations_history` | 对照频道成员资格和历史记录范围 · Check membership against channel history |
| `stripe` | `get_balance` | 仅核对测试账户的分币种余额 · Compare balances by currency on a test account only |
| `yuque` | `list_repo_docs` | 核对知识库边界和未共享文档 · Check repository boundaries and unshared documents |
| `zendesk` | `get_ticket` | 对照列表与详情中的工单状态 · Compare ticket status across list and detail |
| `zoho-crm` | `list_records` | 核对两个模块的字段与记录范围 · Compare field and record scope across two modules |
| `zoom` | `get_meeting` | 从已有会议列表核对会议详情 · Check details against an existing meeting list |

## 保留专用驱动，验证签名与资源范围 · Retain dedicated drivers and check signatures and resource scope (9)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `aliyun-ecs` | `describe_instances` | 按地域核对实例，含空地域 · Compare instances by region, including an empty region |
| `aws-ec2` | `describe_instances` | 切换区域，核对实例与分页 · Verify instance pages after switching regions |
| `azure` | `list_virtual_machines` | 切换订阅，核对虚拟机归属 · Verify VM ownership across subscriptions |
| `google-cloud` | `get_instance` | 以区域区分同名实例 · Disambiguate same-name instances by zone |
| `huawei-cloud` | `list_servers` | 按项目核对服务器范围和空页 · Compare servers and empty pages per project |
| `s3` | `list_objects` | 核对桶、前缀及翻页，不上传对象 · Check bucket, prefix and pages without uploading |
| `tencent-cloud` | `describe_instances` | 按地域及可用区复核实例 · Compare instance region and zone |
| `tencent-meeting` | `list_user_meetings` | 对照指定用户的会议列表 · Check meetings for the selected user |
| `volcengine-ecs` | `describe_instance_types` | 按地域对照可用规格 · Compare available instance types per region |

## 先复核请求语义或凭据位置 · Review request semantics or credential placement first (9)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `dropbox` | `list_folder_continue` | 复用同一目录的游标并检查末页 · Check same-folder cursors and the final page |
| `ga4` | `run_report` | 与同一日期范围的指标报表对账 · Reconcile metrics over the same dates |
| `google-ads` | `search_stream` | 核对客户范围和分批结果总量 · Reconcile customer scope and streamed batches |
| `linear` | `list_issues` | 分别验收 MCP 与 GraphQL 的工单范围 · Check issue visibility separately via MCP and GraphQL |
| `notion` | `query_data_source` | 核对数据源范围及游标翻页 · Check data source scope and cursor pagination |
| `salesforce` | `query_soql` | 固定 SOQL 字段，核对对象与翻页 · Pin SOQL fields and check object scope and pages |
| `shopify` | `get_product` | 固定查询并核对店铺与商品全局标识 · Pin query and verify store and product identity |
| `telegram` | `get_chat` | 核对会话归属和请求路径脱敏 · Check chat ownership and path redaction |
| `trello` | `list_board_cards` | 核对看板范围和查询参数脱敏 · Check board scope and query redaction |

## 保持搜索可见，先核实使用需求 · Keep search-only visibility pending a usage review (4)

| ID | 首测 / First read | 对照项 / Comparison |
|---|---|---|
| `elevenlabs` | `list_voices` | 复核声音列表价值，跳过收费合成 · Assess voice listing without paid synthesis |
| `kling` | `get_video_task` | 核对账号类型，仅检查既有任务 · Check account type using an existing task only |
| `runway` | `get_task` | 复核既有任务状态查询价值，跳过生成 · Assess status lookup for an existing task only |
| `volcengine-ark` | `get_video_task` | 复核既有视频任务，不发起付费生成 · Check an existing video task without generation |

## 复现与交接 · Reproduction and handoff

在仓库根目录运行。每次检查全部目录，使用 Node 输入校验器和数据库的 Python 参数校验器。合成测试覆盖声明参数、错误参数类型、缺失必填项、未声明字段和数据库变更的各操作类型。不加载账号、不执行工具、不核验上游业务结果。

Run from the repository root. Every run checks the full catalog using the Node input validator and, for databases, the Python argument validator. Fixtures exercise declared shapes, invalid types, missing required fields, unknown fields and database change operations. No accounts, tool execution or service responses are involved.

```sh
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --check
python3 -I -B -S tools/contracts/connector-read/test_builtin_governance.py
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --provider jira
python3 -I -B -S tools/contracts/connector-read/builtin_quality.py --draft jira
```

省略参数可导出全部 JSON 任务。对照修订摘要，只为实际核验的工具填写业务验收表。发布前须人工复核。使用 `--markdown` 生成候选清单并审核差异。新增连接器须先指定首测项。

Omit arguments for the full JSON checklist. Match revisions and keep only tested tools in the evidence form. A human review is required before publication. Use `--markdown` to generate and review proposed changes. Select a first case for each new provider.

任务清单摘要 / Checklist SHA-256  `97bfe74365f89105b76842cfa57e839ad264eff10f44be8253efc362937f4f15`
