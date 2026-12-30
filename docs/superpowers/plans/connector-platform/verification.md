# 连接器验证记录 · Connector verification

[中文方案](README.zh-CN.md) · [English plan](README.md) · [PPM 中文](ppm.zh-CN.md) · [PPM English](ppm.md)

## 当前直连交付 · Current standalone kits

[统一调用入口](../../../../tools/connector-sdk/README.zh-CN.md) · [Unified SDK](../../../../tools/connector-sdk/README.md) · [逐项验收 / Review order](builtin-governance.md)

统一包 0.2.0 组合数据库 0.5.0 和网络 0.1.0。独立部署的即用服务端与可信插件自行决定权限、确认、事务和重试。目标系统按实际账号执行。SoduWork 宿主保留自己的 Agent 审批。声明沿用 `soduwork.connector/v1alpha1`。工具发现和本地配置检查无法证明实际账号可用。

The unified 0.2.0 candidate bundles database 0.5.0 and network 0.1.0. Standalone servers and trusted plugins own authorization, prompts, transaction decisions and retries. The target enforces account privileges. SoduWork retains its own agent approvals. Declarations use `soduwork.connector/v1alpha1`. Discovery and local checks cannot establish account access.

| 范围 / Scope | 结果与限制 / Evidence and limits |
|---|---|
| 数据库 / Database | 在 macOS arm64 上使用临时 SQLite、PostgreSQL 16.2、MySQL 8.4.13、Redis 8.12.2、MongoDB 8.3.18、Elasticsearch 8.17.6 和 ClickHouse 26.8.79.8。前三种验证显式事务，其余验证原生操作。Python 并发关闭修复后复测 SQLite 和 PostgreSQL。All seven ran on disposable instances. The first three support explicit transactions. The others used native operations. SQLite and PostgreSQL were repeated after the Python close fix. |
| 网络 / Network | 仅支持个人 Bearer、公开 HTTPS 和受支持的只读 REST 或 HTTP MCP 声明。测试临时 TLS 端点，核对字段、目录变化、连接关闭与派发前后的失败状态。Only the test harness maps synthetic names to loopback TLS. MCP handshake failures before dispatch and uncertain outcomes after dispatch have distinct codes. |
| 作者 / Author | 解压作者包后用合成资料新建设备校准、停用与采购申请工具。两次离线模拟每轮 34 项。另用解压的统一包调用三项工具并核对返回字段。受管 PPM 无个人凭据回退。An automated exercise reproduced 34 checks twice. Three new tools ran through the extracted SDK. The managed PPM draft was rejected before dispatch. External developer trials and vendor access remain open. |
| 网页 / Browser | PPM 与 ERP 合成页面在 Chrome for Testing 中各正常回放 50 次、按预期停止 35 次。未访问真实站点。Synthetic pages only, with 50 successful reads and 35 expected stops per site. |
| 内置 / Bundled | 59 个连接器、221 个工具。合成和驱动验证不改变人工业务验收状态。The 59 providers and 221 tools retain their individual review status. |

### 独立交付复测 · Standalone delivery checks

使用[候选包命令](../../../../tools/connector-delivery/README.zh-CN.md)从同一提交构建两份 ZIP。工具检查重复构建、解压后的示例和校验清单。解压 SDK 后可用 `python3 -I -B connector-runtime/doctor.py sqlite` 检查本机环境。用 `describeConnection` 读取七种数据库的配置字段，用 `validateConfig` 检查缺项。MySQL 示例只缺密码时，报告只给出字段名和敏感标记。

The [candidate builder](../../../../tools/connector-delivery/README.md) checks reproducible archives, extracted examples and checksums. The offline runtime diagnostic validates Python and module availability. The SDK reports missing or invalid fields for all seven databases. Configuration checks never establish connectivity or grant access.

在 SQLite、MySQL 8.4.13 和 PostgreSQL 16.2 的临时实例上，Node 和 Python 调用方均可在原事务内用 `query_sql` 核对未提交值。另一连接仍读到旧值，查询后可继续写入并显式提交或回滚。事务内查询失败会终止该事务。PostgreSQL 事务内查询不支持开启行级安全策略的表。

On all three engines, the Node and Python tests observed pending changes from the original transaction while another connection still saw committed values. The caller could write again before committing or rolling back. A failed query ended the transaction. Transactional PostgreSQL queries exclude tables with row-level security enabled.

### 发布、撤销与查询复测 · Publication, withdrawal and query checks

- [PPM 离线复测](ppm.zh-CN.md#离线复测发布与下架)从作者包生成声明，经 Hub 审核、桌面安装与重新加载后，用 Pi 工作进程完成四次模拟读取。缓存回查及下架后的下一轮请求均未新增上游读取。[Offline PPM verification](ppm.md#reproduce-publication-and-withdrawal-offline) covers the extracted author kit, Hub review, desktop import, service restart and Pi worker. Both cache retrieval and a new turn after withdrawal left the synthetic upstream count at four.
- 在临时 PostgreSQL 16.2 实例上复跑 18 项 Hub 审核测试，另用 7 项本机专项检查验证并发发布与撤销、等待锁期间的证据变更、备份恢复和双进程一致性。两个迁移分支都可升级至 0108，含浏览器撤销历史时拒绝有损回退。A disposable PostgreSQL instance passed 18 review tests and seven additional local checks for decision races, policy changes during lock waits, snapshot restoration and two local Hub processes. Both migration paths reached 0108. The downgrade guard preserved browser revocation history. Production cluster consistency still requires deployment checks.
- [实测脚本](../../../../tools/connector-runtime/test_live.py)在 MySQL 8.4.13 和 PostgreSQL 16.2 上通过。验证了 CTE、`ROW_NUMBER`、别名大小写、`UNION` 去重、跨分支参数顺序及两种结果上限。The extracted SDK ran the same queries on both engines. Separate tests cover caller and SQL limits, rejected writes, explicit transactions and permission changes. Malformed parameter counts now fail before connection with `INVALID_REQUEST`.

在仓库根目录使用 Node.js 24、Python 3.11+、OpenSSL 和客户端锁定的依赖。每次打包使用新目录。Use Node.js 24, Python 3.11+, OpenSSL and the locked client dependencies. Build into a fresh directory.

```sh
export SODUWORK_DIRECT_PYTHON="$(command -v python3)"
release="$(mktemp -d)"
"$SODUWORK_DIRECT_PYTHON" -I -B -S tools/connector-sdk/build.py "$release/connector-sdk.zip"
"$SODUWORK_DIRECT_PYTHON" -I -B -S -m zipfile -e "$release/connector-sdk.zip" "$release/kit"
node "$release/kit/connector-sdk/example.cjs"
node --test tools/connector-sdk/node.test.cjs tools/connector-network-runtime/node.test.cjs
client/node_modules/.bin/tsc --strict --noEmit tools/connector-sdk/index.d.ts
"$SODUWORK_DIRECT_PYTHON" -I -B -S tools/contracts/connector-read/builtin_governance.py --check
"$SODUWORK_DIRECT_PYTHON" -I -B -S tools/contracts/connector-read/test_builtin_governance.py
"$SODUWORK_DIRECT_PYTHON" -I -B tools/connector-runtime/test_live.py --help
```

可选的[数据库实测脚本](../../../../tools/connector-runtime/test_live.py)只在源码仓库中提供。以普通用户运行，指定 `--kit "$release/kit/connector-runtime"` 和本机测试程序，如 `--pg-bin` 后加 PostgreSQL bin 绝对路径。需在选定解释器中安装相应驱动。测试新建临时服务并清理，不接收现有服务地址或业务账号。

The optional live script is source-only. Run unprivileged with `--kit "$release/kit/connector-runtime"`, the matching Python driver and an explicit local server binary or PostgreSQL bin directory. It creates and removes temporary services. Existing endpoints and business accounts are outside this test.

## 独立数据库调用基线 · Direct database baseline (0.3.0)

从仓库根目录使用 Python 3.11+ 和 Node.js 22+。使用全新的临时输出目录。0.3.0 测试解压独立包，并在仓库外使用临时 SQLite 运行即用服务端和插件。仅凭文件路径完成增删改查和结构变更，插件拒绝删除时不会调用驱动。只读文件拒绝写入后不会重试。七种数据库均检查工具定义和旧配置拒绝行为。事务测试覆盖提交前的内外可见性、显式回滚、漏提交、第二步失败、工作进程断连和提交应答丢失。六种网络数据库的真实部署须另行验收。

From the repository root, use Python 3.11+ and Node.js 22+ with a fresh temporary output directory. Version 0.3.0 tests extract the SDK and run the app server and plugin against a temporary SQLite database outside the checkout. A file path alone supports reads, mutations and schema changes. The plugin rejects deletion before dispatch. A read-only file prevents writes without a retry. Offline checks cover discovery and legacy configuration rejection for all seven drivers. Transaction tests cover isolation, explicit rollback, missing commit, second-step failure, worker disconnect and lost commit replies. The six network databases need separate live verification.

```sh
export SODUWORK_DIRECT_PYTHON="$(command -v python3)"
export SODUWORK_DIRECT_KIT="$(mktemp -d)/kit"
"$SODUWORK_DIRECT_PYTHON" -I -B -S tools/connector-runtime/test_runtime.py
"$SODUWORK_DIRECT_PYTHON" -I -B -S tools/connector-runtime/build.py "$SODUWORK_DIRECT_KIT"
node --test tools/connector-runtime/node.test.cjs
"$SODUWORK_DIRECT_PYTHON" -I -B -S "$SODUWORK_DIRECT_KIT/example.py"
```

## 参数化单行变更 · Parameterized single-row changes

在 macOS arm64 上使用临时 SQLite、MySQL 8.4.13 和 PostgreSQL 17.12，客户端使用合成身份、模拟策略与加密存储替身。通过本机私有通道调用源码 Runner。Agent 提议由测试代码构造。未接入外部模型、业务库、远程 TLS 或发布版程序。

On macOS arm64, the desktop used synthetic identities, test policy and a substitute for the OS credential store. A source Runner accessed disposable SQLite, MySQL 8.4.13 and PostgreSQL 17.12 databases over the local execution path. Tests supplied the agent proposals. They did not use a live model, business database, remote TLS or packaged application.

| 验证 / Check | 结果 / Result |
|---|---|
| 三种数据库 / All three | 取消后无写入。批准后新增、修改、删除成功。改动参数被拒，冲突后原数据保留。 / Cancellation preserved data. Approved inserts, updates and deletes succeeded. Changed proposals and constraint violations left existing data intact. |
| 账号和主键 / Scope and keys | 实库验证缺少确认、错误授权和缺失复合主键时拒绝执行。 / The Runner denied missing approval, out-of-scope targets and incomplete composite keys. |
| PostgreSQL | 修复前复现父表操作影响未授权子表。修复后阻止关联列更新与级联删除，普通列仍可修改。 / A reproduced cascade changed a child table outside the intended scope. The fix blocked the referenced-column update and delete while allowing unrelated column edits. |
| 界面 / Desktop | Electron 模拟确认请求，检查 SQL 预览、主题、焦点和确认按钮。手输确认不能批准。 / Electron fixtures verified the preview, themes, focus and explicit approval controls. Typed confirmation could not authorize a write. |

本机复测可在 `client` 内执行 `node --test tests/connector-sql-change.test.cjs tests/connector-write-confirmation.test.cjs tests/personal-connector-runtime.test.cjs` 并配置 `SODUWORK_TEST_PYTHON` 指向 Hub 测试虚拟环境的解释器。MySQL 和 PostgreSQL 另需隔离测试实例。详见[执行边界](../../../../hub-backend/README.zh-CN.md#结构化变更)。

To reproduce the compiler, confirmation and SQLite checks, run the command above from `client` with `SODUWORK_TEST_PYTHON` set to the Hub test interpreter. MySQL and PostgreSQL require separate disposable servers. See [execution limits](../../../../hub-backend/README.md#structured-changes).

## MySQL 和 PostgreSQL 自定义查询 · MySQL and PostgreSQL custom queries

在 macOS arm64 本机回环地址启动临时 MySQL 8.4.13、PostgreSQL 17.12、Hub 与独立源码 Runner。只使用合成数据。桌面端使用模拟服务验证 1.15.0 原生问答、授权和保存。执行端另用真实数据库验证以下行为。目录更新为 59 个连接器、221 个工具，DSH 试点仍为 10 个只读工具。

On macOS arm64, temporary MySQL 8.4.13, PostgreSQL 17.12, Hub and a standalone source Runner used loopback and synthetic data. Desktop fixtures covered the 1.15.0 question dialog, grants and saving. The execution checks below used both database servers. The catalog now contains 59 providers and 221 tools. Ten read tools remain in the DSH pilot.

| 验证 / Check | 结果 / Result |
|---|---|
| 账号和表 / Accounts and tables | 独立只读账号可查询已授权普通表。读写账号、可读视图、未授权表、凭据字段和写语句均被拒绝。 / A dedicated reader could query granted tables. A writer, a readable view, ungranted tables, credential fields and writes were denied. |
| 查询 / Query | 两表连接、绑定参数、分组、聚合和排序得到 150、80。限制一行时标记截断。 / A bound join grouped and sorted totals of 150 and 80. A one-row limit set `truncated`. |
| 撤权 / Revocation | 原配置不变，撤销数据库 SELECT 后下一次调用被拒。清空连接查询范围后 Runner 拒绝再次执行。 / Revoking SELECT denied the next call with the same configuration. The Runner also rejected calls after clearing the query scope. |
| 输出 / Output | 保留 NULL。验证单值 4,096 字节、结果 65,536 字节、100 行和 16 列边界，包含中文。 / NULL survived. Checks covered 4,096-byte values, 65,536-byte results, 100 rows and 16 columns, including UTF-8 text. |

在 `hub-backend` 测试环境执行 `python -m unittest test_connector_query_compiler test_connector_network_query` 可离线复测语法与权限。复测数据库时为两个临时普通表 `customers(id,name)`、`records(id,customer_id,amount)` 授予独立账号读取权限。第一位客户两条记录的金额分别为 100、50，第二位一条为 80。在连接器分别授权这两张表，通过 `query_sql` 发送以下参数。

For offline grammar and authorization checks, run `python -m unittest test_connector_query_compiler test_connector_network_query` in the Hub test environment. For the database check, grant a dedicated reader access to two disposable ordinary tables, `customers(id,name)` and `records(id,customer_id,amount)`. Use amounts of 100 and 50 for the first customer and 80 for the second. Grant both tables on the connection and call `query_sql` with the following arguments.

```json
{"sql":"SELECT c.name, SUM(r.amount) AS total FROM records r JOIN customers c ON r.customer_id = c.id WHERE r.amount > ? GROUP BY c.name ORDER BY total DESC","params":[0],"limit":1}
```

本次未验收远端 TLS、第三方托管数据库、生产负载或发布版二进制。详情见[账号要求与查询限制](../../../../hub-backend/README.zh-CN.md#mysql-和-postgresql-自定义查询)。

Remote TLS, managed databases, production workloads and packaged executables were outside this run. See [account requirements and query limits](../../../../hub-backend/README.md#mysql-and-postgresql-custom-queries).

## SQLite 自定义只读 SQL · SQLite custom read queries

使用 macOS arm64、Node.js 24、独立用户目录和临时 SQLite 文件。没有使用真实业务库、外部模型或企业站点。该阶段目录有 59 个连接器、219 个工具，新增的 `query_sql` 需要单独授权。DSH 只读试点仍为 10 个工具。

The macOS arm64 run used Node.js 24, isolated profiles and disposable SQLite files. It used no production data, external models or enterprise sites. At that stage the catalog had 59 connectors and 219 tools. The new `query_sql` required an independent grant. The DSH read pilot remained at ten tools.

| 验证 / Check | 结果 / Result |
|---|---|
| [原生问答](../../../../client/e2e/conversation-creation.cjs) / Native questions | Electron 验证授权、拒绝通配符、关闭、重新授权、测试与保存。授权表名和文件路径不进入会话。Electron covered grant, wildcard rejection, opt-out, reauthorization, test and save without sending setup values to chat. |
| [本机执行](../../../../client/tests/personal-connector-runtime.test.cjs) / Local execution | 实际文件上的参数化 CTE、连接和分组查询返回预期值。撤权后旧许可失效，普通读取仍可用。A parameterized CTE with a grouped join returned expected data. Revocation invalidated the prior lease and preserved ordinary reads. |
| [独立 Runner](../../../../hub-backend/e2e_runner_connectors.py) / Standalone Runner | 未授权调用和 SQL 写入均被拒绝。只读查询成功且原数据未变。The Runner rejected implicit grants and SQL writes. The read succeeded and original data stayed intact. |
| [执行限制](../../../../hub-backend/test_connector_sqlite_query.py) / Execution limits | 核对来源表、敏感列、函数、参数、结果上限和执行预算。受限操作未修改文件。Checked source tables, sensitive columns, functions, bindings, result limits and execution budgets. Denied operations left the file unchanged. |
| [授权策略](../../../../hub-backend/test_connector_sqlite_policy.py) / Policy | 测试旧配置、禁用清单、导入导出和撤权。Covered legacy accounts, disabled tools, imports, exports and grant removal. |

本轮没有开放自定义写入、脚本或其他 SQL 方言。执行预算采用 SQLite 进度回调，未验证独立进程级资源隔离或其他操作系统。

Custom writes, scripts and other dialects remain disabled. SQLite progress callbacks enforce the execution budget. This run did not verify process isolation or other operating systems.

## 数据库分项权限与原生问答 · Database permissions and native questions

在 macOS arm64、Node.js 24 和隔离数据目录中，使用临时 SQLite 文件验证个人连接。MySQL、PostgreSQL、MongoDB、Redis、Elasticsearch 和 ClickHouse 使用离线样例。未连接外部数据库或企业站点。这些结果不改变供应商业务验收等级。

The isolated macOS arm64 run used Node.js 24 and a temporary SQLite database for personal connections. MySQL, PostgreSQL, MongoDB, Redis, Elasticsearch and ClickHouse used offline fixtures. No external database or enterprise site was contacted. Supplier acceptance levels remain unchanged.

| 验证 / Check | 结果 / Result |
|---|---|
| [Electron](../../../../client/e2e/conversation-creation.cjs) | 1.15.0 原生问答、手填范围、拒绝手输通配符、上一步、取消、测试与保存通过。Native questions, typed scopes, wildcard rejection, Back, Cancel, test and save passed. |
| [个人连接](../../../../client/tests/personal-connector-runtime.test.cjs) / Personal connection | SQLite 新增和更新经确认落库。越界操作在确认前被拒绝。SQLite persisted approved inserts and updates. Out-of-scope requests stopped before confirmation. |
| [独立 Runner](../../../../hub-backend/e2e_runner_connectors.py) / Standalone Runner | 未确认的写入及超出授权范围的删除记录、删表均被拒绝，原数据不变。Unconfirmed writes and unauthorized deletes and drops left the data unchanged. |
| [权限回归](../../../../hub-backend/test_connector_database_scopes.py) / Regression | 桌面五组共 16,123 项通过、71 项跳过、0 失败。后端专项 327 项通过。Five desktop shards passed with 71 skips. All 327 focused backend checks passed. |

更换目标或账号、从写入退回只读时，确认旧范围没有带入保存请求。工具清单仅描述授权操作。此阶段尚未开放自定义 SQL。

Changing the target or account and switching back to read-only did not carry old grants into saved requests. Tool descriptions reflect granted operations. Custom SQL was not yet available at this stage.

## 产品模型与引用交付 · Product model and reference delivery

[产品模型](product-model.zh-CN.md) · [Product model](product-model.md) · [作者工具包](../../../../tools/contracts/connector-read/kit/README.zh-CN.md) · [Author kit](../../../../tools/contracts/connector-read/kit/README.md)

macOS arm64，Node.js 24，五组桌面回归使用独立数据目录和解析软链接后的临时路径。使用合成账号、临时数据库、本机协议替身。未接触企业站点或真实凭据。结果不改变业务验收等级。

macOS arm64 and Node.js 24 with isolated profiles, canonical temporary paths, synthetic identities, disposable databases and local peers. No enterprise site or real credential was used. Business evidence levels remain unchanged.

| 验证 / Check | 结果 / Result |
|---|---|
| Desktop | 五组 `npm test` 共 16,022 通过、70 跳过、0 失败。Five shards passed with 70 skips. |
| Electron | `client/e2e/connector-directory.cjs` 与 `client/e2e/connector-definitions.cjs` 验证领域与搜索组合、四种身份、版本来源、权限增加、键盘焦点和七套主题。全量目录测试覆盖四种语言。Directory and declaration checks covered filters, identity, version evidence, access changes, focus, seven skins and four directory locales. |
| Hub | 258 项定向测试通过。管理摘要增加身份模式，普通会话契约保持原样。258 focused checks passed for managed profiles, OAuth, MCP management, catalog policy, review and read projection. |
| Kit | 190 项契约与工具测试及 9 项归档测试通过。解压后验证合成 PPM 四步回放。两个隔离账号各安装一次同一引用的插件与技能，四个安装主体互异。190 contract checks and 9 archive tests passed. Extracted kit replayed four synthetic PPM operations. One reference yielded four distinct plugin and skill principals across two profiles. |

**陌生系统验证。** [到港预约案例](../../../../tools/contracts/connector-read/kit.test.cjs)只给解压后的工具包一份合成 OpenAPI 和显式计划。生成声明和引用后，用真实 Cordis 桌面服务、合成授权与本机 HTTPS 替身验证。普通对话按“到港预约”发现工具，可见泊位和状态。个人方法插件、技能、即用在批准前均拒绝，分别批准后只见状态。四次 GET，撤销插件后不再发送请求，技能仍能打开。此测试未使用真实模型，也未验证从任意文档自动推断授权。另一项 Electron 回归直接导入工具包生成的合成 PPM 草稿，核对摘要、停用安装和无授权卸载。

**Unknown system trial.** The [dock visit case](../../../../tools/contracts/connector-read/kit.test.cjs) supplies synthetic OpenAPI and an explicit plan to the extracted kit. Its declaration and reference run through the desktop Cordis service, synthetic consent and a local HTTPS peer. Chat discovers the operation by business terms and sees bay and status. A plugin, skill and page fail before approval and see only status after individual grants. Four GETs occur. Plugin revocation sends no new request and the skill still opens. The test uses no live model and does not infer permission from arbitrary documents. Electron also imported a synthetic PPM draft from the kit, verified the digest, installed it disabled and removed it without a grant.

[负向用例](../../../../tools/contracts/connector-read/kit.test.cjs)覆盖同一声明下替换槽位或工具、夹带账号或策略、重复键、超长文件、升版摘要变化、重复输出和受管声明误用。目录、第三方依赖、文档、主题及 Gitleaks 当前源码检查通过。外部开发者盲测、真实业务接入和跨产品发行仍待验证。

[Negative tests](../../../../tools/contracts/connector-read/kit.test.cjs) cover changed slots or tools within one definition, extra account or policy data, duplicate keys, oversize files, updated digests, overwrite attempts and unsupported managed references. Source inventory, third-party, documentation, theme and current-source Gitleaks checks passed. External author trials, live access and cross-product distribution remain open.

## P1.9 业务验收分级 · Business acceptance

[分级与验收](quality.zh-CN.md) · [Acceptance workflow](quality.md) · [目录 / Inventory](builtin-inventory.md)

本轮使用独立 macOS 工作区、合成账号、隔离数据库和本机替身，验证分级与停用流程。59 项中 6 项试验中、53 项待验证，后者含 4 个默认收起项。没有将合成成功案例登记为真实业务验收。未连接真实供应商或发布安装包。

An isolated macOS worktree, synthetic accounts, disposable databases and local doubles exercised grading and retirement. Six providers are in the pilot and 53 are pending, including four hidden by default. No synthetic pass was recorded as live evidence. No live providers or release builds were used.

| 层级 / Layer | 结果 / Results |
|---|---|
| 桌面 / Desktop | npm test 五组共 16,013 通过、70 跳过、0 失败。659 项专项全部通过，与全量重叠。Five shards passed with 70 skips. The 659 focused checks overlap the full suite. |
| Hub | 后端 234 项专项和管理端 701 项测试通过。管理端构建与国际化检查通过，构建提示部分分块超过 500 kB。234 backend and 701 admin checks passed. The admin build and localization audit passed with a build warning for large chunks. |
| Electron | 桌面目录、编辑器与声明安装覆盖七个主题、键盘操作和三种窗口宽度。管理界面使用 Hub 实际模板和模拟管理员，覆盖四种语言、390 与 1420 像素宽度。Desktop checks covered seven skins, keyboard use and three widths. The admin UI used actual Hub templates and a synthetic operator in four languages at two widths. |
| 目录与证据 / Catalog and evidence | 188 项合同与工具测试通过。59 份未填表单逐份拒绝。通过案例仅为合成测试，未发布。All 188 contract and tooling tests passed. All 59 incomplete forms were rejected. Positive fixtures stayed unpublished. |

源码清单、第三方依赖、文档、主题及扫描策略测试通过。本机缺少 Gitleaks，有限的离线规则检查无法替代完整扫描。Public source, third-party, documentation, theme and scanner policy checks passed. The limited offline scan does not replace the unavailable Gitleaks check.

## P1.8 内置只读迁移 · Bundled read pilot

[中文试点](builtins.zh-CN.md) · [English pilot](builtins.md) · [59 项清单 / Inventory](builtin-inventory.md)

在 macOS 独立工作区的 P1.7 源码基础上验证。只放开内置只读迁移。下方冻结产物未重打包。未访问真实服务，未使用真实用户凭据，未验证生产密钥链。

Checks ran in an isolated macOS worktree over the P1.7 sources. The frozen artifacts below were left intact. These checks used no live provider or personal credentials and did not exercise the production keychain.

| 层级 / Layer | 结果 / Results |
|---|---|
| 静态目录 / Catalog | Hub、桌面与 Runner 均识别 59 项、218 个工具，10 个桥接工具符合只读策略。All three loaders agreed on the inventory. Every bridge passed the host read policy. |
| 桌面 / Desktop | 五组 npm test 共 16,007 通过、70 跳过、0 失败。随后增加单模块故障隔离并复跑 650 项专项，全部通过。Five shards passed with 70 skips. All 650 targeted checks passed after adding module isolation. Counts overlap. |
| 本机执行 / Execution | 合成账号通过本机目录、真实 Runner 配置检查、独立授权与撤销。上游使用替身。Gmail 和 Drive 另经 Pi worker 与模拟模型验证。Synthetic accounts exercised the local directory, Runner preparation, approval and revocation. Gmail and Drive also used the Pi worker with a local model double. |
| UI | Electron 覆盖建议入口、焦点、停用安装、授权、撤销、移除和七个主题。原生确认框使用替身。Real Electron covered suggestion, focus, disabled installation, consent, revocation, removal and seven skins. A dialog double verified the native disclosure. |
| 工具 / Tooling | 188 项 Node 合同与工具测试、9 项归档测试通过。新生成的本机作者包通过 ZIP 校验。All 188 contract and tooling checks and nine archive tests passed. The local kit passed ZIP integrity checks. |

复跑时采用短、真实、无符号链接的临时目录。长路径会改变队列压缩样例的上下文预算，macOS 的临时目录别名会影响路径边界断言。未调整这些断言。完整 Gitleaks 扫描仍缺本机工具。

Reruns used short, canonical temporary directories. Longer paths affected the compaction fixture's context budget. The macOS temporary directory alias affected path assertions. These tests were unchanged. Gitleaks remains unavailable locally.

## P1.7 冻结复核 · Freeze checks

[验收清单](acceptance.zh-CN.md) · [Acceptance checklist](acceptance.md)

冻结后只调整说明和回归测试。再次解压离线作者包和附带任务书的盲测包，分别核对 161 项清单、11 次命令记录和三份回放摘要，结果与下方基线一致。独立人类开发者尚未参加。macOS arm64 内测镜像的 SHA-256 和镜像校验通过。没有重新签名或安装。

The freeze changes only documentation and regression checks. Both the standalone kit and the trial handout reproduced the 161 inventory checks, 11 command records and three replay digests. Human onboarding is still pending. The internal macOS arm64 disk image passed SHA-256 and image verification without a new signature or installation.

- **Hub**　[双站回放](../../../../tools/contracts/browser-access/hub-replay.py)使用 Chrome、ASGI 和隔离 SQLite。移走证据后记录仍为 `published`，没有有效目标。恢复原有效证据后目标重新有效。下架或撤销后再恢复证据，两站均保持停用。每站核对六项审核事件，上游业务调用为零。
- **Hub**　The two-site Chrome, ASGI and isolated SQLite run confirmed that the review stays `published` when evidence is missing. Restoring valid evidence reactivated the listing only while published. Offline and revoked listings stayed inactive. Six audit actions matched per site, with no upstream business calls.
- **运行时 / Runtime**　81 项通过，零跳过。源码测试覆盖父进程崩溃后清理真实隔离 Node 子进程。下方安装包退出告警仍待另验。All 81 checks passed with no skips, including actual Node child cleanup after a parent crash. This source test leaves packaged process cleanup open.

在仓库根目录用隔离的测试环境执行。Run from the repository root in an isolated test environment.

~~~sh
(cd client && node --test --test-concurrency=1 main/agent-runtime/process-tree.test.js main/agent-runtime/process-host.test.js main/agent-runtime/process-session.test.js tests/installed-client-smoke.test.cjs)
hub-backend/.venv/bin/python -I -B tools/contracts/browser-access/hub-replay.py
~~~

## P1.7 合成网页审核与交付 · Synthetic browser review and delivery

本轮沿用 `7630cd37`，macOS arm64，Node.js 24.18.0，Chrome for Testing 159.0.8154.112，Electron 44.9.3，Python 3.12.13。所有回放使用合成数据和隔离目录，未登录或访问真实业务系统。以下测试有重叠，不合计。

The desktop pilot and the author kit use the same five PPM states and discovery dates. The reported scope is always the selected page. Unknown creation dates and the unresolved formula are never inferred. Browser publication is metadata only. A revoked or expired catalog entry cannot authorize a read. The independent desktop pilot still requires its own local controls.

| 验收范围 / Scope | 结果 / Results |
| --- | --- |
| [作者工具包](../../../../tools/contracts/connector-read/kit/README.zh-CN.md) | 186 contract tests and nine archive tests passed. Personal multi-tool generation rejects partial drafts and verifies each MCP record. Local policy still grants one tool per binding |
| [独立交付](authoring.md) | An independent AI session used the extracted kit and its own namespace. PPM status only passed two reads and four stops. Adding discovery date passed four reads and three stops. ERP passed four reads and five stops. Narrow-to-broad diff detected the added field. Downgrade was rejected. Rechecked 161 inventory entries and all replay digests after a guide clarification |
| [跨组件回放](../../../../tools/contracts/browser-access/hub-replay.py) | Separate author and operator extractions, two profiles, Chrome, native host, ASGI and isolated SQLite. Real replay digests matched Hub. Missing evidence prevented publication. Removing evidence deactivated the target while preserving the review decision. MCP access remained denied |
| [桌面和扩展](../../../../tools/contracts/browser-access/security.md) | 30 browser and native tests, two report tests, 26 desktop tests, six Pi cases and an Electron handoff passed. Scripted loopback model, simulated OS storage and consent choices. Seven desktop themes and 1100/420 px layouts checked |
| 双站回归 / Regression | 100 accepted, 270 row observations, 600 encrypted business frames, 70 expected stops and ten credential risk cases. No unexpected site requests |
| 桌面全量 / Desktop | Five isolated `npm test` shards passed 15,976 tests with 70 skipped and no failures. Theme check passed |
| Hub | Frontend build, four-language check and 697 tests passed. 125 backend tests and 197 migration checks passed. Electron and loopback Hub tested separate author and reviewer accounts with synthetic evidence. The separate cross-component test above uses actual measured evidence |
| macOS arm64 内测 / Internal package | Offline build with a loopback Hub default. Ad hoc signature, disk image checksum and five payloads inside the image verified. Checked 41 source files, seven runtime files, 302 skill files and bundled runtime self-tests. Browser pilot disabled. No Developer ID signature or notarization |
| 包体启动 / Packaged startup | Default and connector modes both passed first launch and restart in isolated profiles. Workspace and overlay ready in all four runs. Mock Keychain round trip and persistence passed. Active mode verified isolated calls and revocation. Tests ran against the packaged application without installing it into the user’s Applications directory |
| [耗时](../../../../tools/contracts/browser-access/benchmark.mjs) | PPM cold/warm P95 1,318/170 ms and ERP 1,162/133 ms. Each site used 20 fresh profiles and 40 repeated actions. Includes scripted approval, excludes human time and model inference. Local measurements during other development work, no service-level guarantee |

**包体验收边界**　隔离启动使用本机地址、模拟钥匙串和临时配置，保留 Electron 沙箱。四次退出码均为 0，但均有运行时退出告警。诊断复现显示外层测试沙箱拒绝 `ps` 快照（`spawn EPERM`）。退出后按本次包路径检查未见残留进程。完整进程树回收仍需另验。

**Packaged startup limits**　The test used a loopback endpoint, a mock Keychain, separate profiles and the native Electron sandbox. All four runs exited with code zero and logged a runtime shutdown warning. A diagnostic run traced it to the outer test sandbox denying the `ps` snapshot with `spawn EPERM`. No processes matching the package path remained. Full process tree cleanup remains unverified.

**本地检查**　源码清单、第三方依赖和文档检查通过。8 项凭据扫描规则测试通过。离线环境缺少 Gitleaks，未下载。有限的本机规则命中 4 行，均为原有合成测试样例。发布前仍需完整扫描。

**Local checks**　Public source, third-party inventory, documentation and eight secret policy tests passed. Gitleaks was unavailable offline and was not downloaded. Limited local patterns matched four pre-existing synthetic test lines. Full scanning remains open.

**边界**　此轮未验证真实外部开发者、站点许可、企业登录、正式密钥库、PostgreSQL 并发、Windows 和 Linux 原生安装或 DSH 执行。网页作者只能选择两套已审核样例，新增站点仍需受信模板。支持的操作范围见[审核说明](hub-review.zh-CN.md)。

**Limits**　A human external developer, live site permission, enterprise sign-in, production OS storage, PostgreSQL concurrency, native Windows and Linux packages and DSH execution remain open. New sites require trusted profiles. See [review and deployment](hub-review.md).

## PPM 本机离线验收 · Offline PPM acceptance

[复现步骤](../../../../tools/contracts/browser-access/README.zh-CN.md#ppm-离线验收台) · [Reproduction](../../../../tools/contracts/browser-access/README.md#offline-ppm-acceptance-report) · [Runner](../../../../tools/contracts/browser-access/acceptance.mjs)

基线 `7630cd37`，macOS arm64，Chrome for Testing 159.0.8154.112。合成页面 7 个视图分别选取状态、状态与发现日期。14 次汇总与独立预期一致，核对 84 个加密业务帧。本机站点未收到非预期请求。12 次范围异常、4 次预览失效、1 次取消均未连接本机宿主。报告在 1200 和 390 像素宽度下通过交互检查。此次未访问真实站点。尚无许可及登录后业务数据验证。

The offline run checked 14 summaries across seven views, with and without discovery dates, and verified 84 encrypted business frames. Loopback fixtures received zero unexpected requests. Twelve scope mismatches, four stale previews and one cancellation opened no native connection. Report interactions passed at widths of 1200 and 390 pixels. The exercise used synthetic accounts only. Live site permission and authenticated data remain unverified.

原有两站回归 / Existing two-site regression included 100 accepted, 70 stopped, 10 credential risks blocked, 600 encrypted business frames. Browser and native tests passed 29/29, report tests 2/2, desktop policy tests 21/21, Cordis and Pi tests 6/6 with a loopback model. Electron 44.9.3 delivery and revocation passed. The desktop checks use the original fixtures.

## P1.6 主线同步与网页边界 · Main sync and browser boundary

基线 `7630cd37`，macOS arm64、Node 24.18.0、Electron 44.9.3、Chrome for Testing 159.0.8154.112。旧树的 290 个暂存路径保持不变。合并后 12 个重叠文件中，桌面入口保留主线能力服务、即用桥、DSH 扩展和连接器共用的 Cordis 根。拆分派发器后一度丢失来源事件，已在 Electron 复现并修复。桌面从可信 IPC 单独传递主框架，停用桥接器会撤销在途调用。

Baseline `7630cd37`. The initial merge preserved all 290 staged paths and integrated 12 overlapping files. The desktop entry keeps the capability service, application bridge, DSH extensions and connectors on one Cordis root. The extracted dispatcher lost its IPC source. Electron reproduced the failure. The fix passes the trusted frame privately and cancels pending calls on bridge shutdown.

| 范围 / Scope | 复核结果 / Observations |
|---|---|
| Desktop | Five isolated `npm test` shards using real temporary paths. 15,970 passed, 70 skipped, zero failed. The oversized Runner history test passes with the same listener warning on unmodified upstream. Theme check passed |
| Hub and Runner | 344 passed with isolated SQLite and test accounts. Connector suites, task notifications and Runner event scope |
| [Electron 页面 / Page](../../../../client/e2e/connector-page.cjs) | REST and MCP each passed via Cordis and standalone preview. Real preload, IPC and installed page. Loopback services and simulated authorization. [Declaration, consent and seven themes](../../../../client/e2e/connector-definitions.cjs) passed |
| [网页回归 / Browser](../../../../tools/contracts/browser-access/security.md) | 23 tests including redirect, wrong document and HTTP error checks. 100 accepted replays, 70 stops, 10 credential risks blocked, 600 sealed frames. Separate Electron revocation check passed |
| [Pi](../../../../client/e2e/connector-browser-pilot.cjs) | Six cases with a real Pi worker and scripted loopback model. Five chat requests per approved site. Zero after refusal, cancellation while waiting or an OTP field. No remaining leases |

**单独联网验证。** [PPM 登录网址检查](../../../../tools/contracts/browser-access/security.zh-CN.md)只验证拒绝行为。主文档 HTTP 200，扩展 `SCOPE_DENIED`，扩展脚本注入、业务读取和本机通信均为 0。未输入真实账号、登录或查询业务。网页适配仍仅允许合成站点。真实租户、企业 SSO、系统钥匙串、外部模型和本轮安装包尚未验收。

**Separate network check.** The supplied PPM login document returned HTTP 200. The extension refused it with zero script injections, business reads and native dispatches. No login or authenticated business query occurred. The pilot still supports synthetic sites only. Live tenant access, enterprise SSO, OS key storage, external models and a new packaged build remain unverified.

## P1.4 主线对齐 · Desktop integration

基线 `1da80180`，SoduWork 1.15.0 内部构建。桌面宿主与连接器共用一个 Cordis 根，连接器读取由受信桌面插件管理。声明、驱动与账号授权仍独立处理。以下各组有重叠，不能相加。

Baseline `1da80180`, internal build 1.15.0. The desktop and connectors share a Cordis root. A trusted desktop plugin manages reading. Declarations, drivers and account grants remain separate. The groups below overlap.

| 范围 / Scope | 结果 / Result |
|---|---|
| macOS arm64, Node 24.18.0, Electron 44.9.3 | Six isolated `npm test` shards. 15,899 passed, 62 skipped, zero failed. Final connector selection 598 passed |
| Desktop and Runner | Shared root, rollback and retry, bridge replacement, grant cancellation, filtered explicit labels and owner isolation. Pi → DSH → Pi with simulated Runner. Matching DSH reads returned `UNSUPPORTED` before dispatch |
| Electron | 600 desktop plugin cycles plus warmup, 1,980 starts and 1,980 releases. Declaration IPC, disabled import of an independent author's file, seven skins, consent, upgrade, rollback, revocation, removal and restart of the read plugin |
| Hub | 122 tests, isolated SQLite and synthetic identities. Managed graph, projection, MCP HTTP, TLS, authorization and OAuth |
| Author kit | 184 Node tests and 9 Python archive tests. An independent simulated author received no PPM example answer. A second simulated operator verified a four-tool draft and eight schema digests. Changes to each digest and seven incomplete authentication inputs failed. Reordered secondary tools remained valid |
| Internal DMG | Read-only mount and strict signature verification. Default and opt-in runs each passed first launch and restart with isolated profiles and a mock keychain. The opt-in probe found the active plugin on the desktop root, performed one fixture read and revoked it |
| Packaged code | Bundled Node 22.23.3, Pi worker, local Ollama `qwen3.6:27b`, isolated Hub from source and a synthetic upstream. Two earlier independent author declarations required three then four business reads. After explicit upgrade consent the old lease failed. Another independent declaration used three reads. Cross-account ticket and reference tests dispatched zero unauthorized calls |
| Local REST | 120 loopback TLS reads with the extracted client, no tool exposure for unrelated turns and zero idle child handles before and after |

复跑时使用全新的用户目录、临时目录和合成身份。客户端全量分别设置 `SODUWORK_TEST_SHARD=1/6` 到 `6/6` 运行 `npm test`。参见[作者说明](authoring.zh-CN.md)、[宿主边界](host-boundaries.zh-CN.md)及下文 P1.1 的 Hub 测试。打包方式沿用 P1.3，使用当前版本与独立配置。安装检查同时保留默认模式和显式 `--connectors`。版本回退优先停用插件、撤权或以更高声明版本恢复旧行为。

Use a fresh home, temporary paths and synthetic accounts. Run `npm test` in the client with `SODUWORK_TEST_SHARD` from `1/6` through `6/6`. See [authoring](authoring.md), [host boundaries](host-boundaries.md) and the P1.1 Hub selection below. Repeat P1.3 packaging with the current version and isolated profiles. Run the default and explicit `--connectors` smoke checks. For rollback, disable reads, revoke access or restore behavior in a higher declaration version.

```sh
node client/e2e/desktop-plugin-lifecycle.cjs
node client/e2e/connector-definitions.cjs
node client/e2e/connector-performance.cjs
node --test tools/contracts/connector-read/*.test.cjs
python3 -B tools/contracts/connector-read/test_build_author_kit.py
```

| 文件 / Artifact | SHA-256 |
|---|---|
| Internal macOS arm64 DMG | `6c4b60c7f14d09241029d447aad5d24eddcfcd4a03ce7090dc68419dd025aca2` |
| app.asar | `201d74c6b0fc91850eeac0a889097f9e1579304ae0f49b64ac0a7a9da60ec4d8` |
| Offline author ZIP | `ffc1b487dadd575845b66db330bf02dde1cb65ec504125efd3aca0255c8a68d3` |

外部角色由独立 AI 会话模拟，非操作系统沙箱。新四工具声明单独验证了离线生成、审核比对、回放和 Electron 停用导入。测试管理员补充合成部署信息、收窄字段后，用原声明和包内模块直接经隔离 Hub 执行四次读取，回查结果一致。撤权后旧票被拒绝，业务调用数保持为四。模型试验使用此前独立交付的声明。没有访问真实 PPM 或 Keycloak。没有验证真实外部开发者、DSH 正向调用、Windows/Linux 原生安装或生产签名和公证。

Independent AI sessions simulated the outside roles without operating system sandboxing. The new four-tool draft passed offline generation, candidate comparison, replay and disabled Electron import. A test operator supplied synthetic deployment data and narrowed the visible fields. The packaged modules then used the unchanged declaration for four direct reads through an isolated Hub. Cached results matched and the revoked ticket was denied with the call count still at four. The model trial used earlier independent declarations. Live PPM and Keycloak, human external onboarding, positive DSH calls, native Windows/Linux installs, distribution signing and notarization remain unverified.

## P1.3 及更早记录 · P1.3 and earlier evidence

基线 `4be951f6`，macOS arm64，Node 24.18.0、Python 3.12.13。本文记录当前代码和设计样例的离线证据。全部例子只用合成身份、进程内替身或隔离测试资源。Electron 44.9.3 使用隔离桌面和测试接口。没有使用真实 PPM、Keycloak 或生产数据。本地真实模型试验单列在 P1.3 发布验收中。Windows 和 Linux 仅做非原生检查。

Baseline `4be951f6` on macOS arm64, Node 24.18.0 and Python 3.12.13. These examples use synthetic accounts, in-process fakes and isolated test resources. Electron 44.9.3 ran in isolated profiles. No live PPM, Keycloak or production data was used. The P1.3 release section identifies runs using a real local model. Windows and Linux checks were non-native.

| 范围 / Scope | 实际结果 / Observed result |
|---|---|
| 内置目录 / Bundled catalog | 59 providers, 218 tools, `credentialsIncluded: false` |
| 桌面专项 / Desktop selection | 191 + 128 + 25 = 344 passed, 0 skipped |
| Hub 受管授权 / Managed authorization | 65 passed |
| 存储、写入、数据库、任务 / Storage, writes, database, tasks | 6 + 38 + 49 + 7 + 12 = 112 passed in separate processes |
| 声明与兼容性 / Declaration and compatibility | 117 passed including 111 shared vectors. Current login draft accepted, static bundle refused |
| 旧界面 / Legacy Electron | 21 editor + 26 directory + 4 authoring + 10 template + 21 generated skill + 19 management. Four new legacy-editor cases reported separately |
| Agent 合成回放 / Agent fixture | 42 passed including 1/3/4 planned reads, 2 branch revocations, 23 pre-dispatch denials, 9 invalid responses and 1 late revocation. No model used |
| 新版报文 / Modern messages | 3 synthetic exchanges, 9 encoding vectors, 3 path checks and 17 negative cases. No live MCP 2026 test |
| [REST 离线对照 / REST vectors](rest.md#offline-check) | 2 environments, separate digests, 3 invalid manifests, response drift, projection and row limit |
| 现有 Cordis / Current Cordis | A borrowed bridge now releases its own registrations. Its sibling survives until the owner stops the root |
| PPM 模拟 / Simulated PPM | 5 initializations, 5 initialized notifications, 4 catalog reads, **1 business call**. No business call from denial paths |

旧链路专项 521 项和 6 组 Electron 的 101 项分别通过。新增 159 项离线测试包含 117 项声明与兼容性测试和 42 项合成回放，另加 4 项 Electron 拒绝测试。各项按测试入口计数，分组内的断言不重复累加。

The legacy selection passed 521 checks plus 101 checks in six Electron suites. The 159 new offline tests comprise 117 declaration and compatibility tests and 42 scripted replays. Four additional Electron cases exercise rejection. Counts exclude nested assertions.

## P1.3 发布验收 · Release checks

**结论。** macOS arm64 内部包通过隔离启动、重启和包内连接器检查。真实本地模型在 Pi 上自主完成了两项合成 PPM 任务。可继续内部试用。正式发行、真实业务连通性与跨底座兼容性尚未验收。

**Result.** The internal macOS arm64 package passed isolated launch, restart and installed connector checks. A local model independently completed two synthetic PPM tasks in Pi. This supports internal trials. Public distribution, live service connectivity and cross-runtime compatibility remain open.

### 安装包与宿主 · Installed application

- 在独立快照中使用 Runner 构建依赖、`SODUWORK_INTERNAL_BUILD=1`、`SODUWORK_MACOS_ARCH=arm64`、仅回环的默认 Hub 和 `npm run build:mac` 生成 1.14.3 验收包。首次构建因已缓存的依赖未运行安装钩子，缺少 `cpu-features` 的 `buildcheck.gypi`。在构建副本执行该依赖自带的生成步骤后，原生模块正常重建。临时签名，未做 Developer ID 签名或公证。
- 对 DMG 执行校验、只读挂载、复制到空目录、卸载和严格签名校验。应用及 Runner 都为 arm64。通过 7 个运行时文件、随包 Node 和 Python 自检、302 个 Runner 技能文件校验。使用独立配置和模拟钥匙串，普通模式和连接器模式分别验证首次启动、重启、工作台、覆盖窗、加密标记及正常退出。未替换系统应用。
- [安装检查](../../../../tools/ci/installed-connector-read.cjs)从实际运行的应用读取模块和 15 项 Studio 资源。检查服务注册、依赖来源、三种驱动、拒绝写方法、PPM 新工具识别及两种作者输入的生成摘要。首轮误把手写 REST 1.0.0 与生成的 1.1.0 比较。二者参数别名不同，已按离线作者包的生成摘要校验。单独创建的只读服务使用内存授权与执行器，读取一次订单，检查字段投影、缓存及撤权。没有修改应用账户或介入真实对话。

Built 1.14.3 in a separate snapshot with a loopback default Hub, internal build settings, Runner build dependencies and ad hoc signing. Reproducing the cached dependency's missing `cpu-features` setup step allowed the native rebuild to complete. Verified the DMG checksum, read-only mount and extraction, strict signature, both arm64 executables, seven runtime files, bundled Node and Python, and 302 Runner skill files. Normal and connector-enabled launches each passed fresh and restart checks with mock Keychain, both windows, persistence and graceful shutdown. Developer ID, notarization and real Keychain migration remain untested.

The [installed check](../../../../tools/ci/installed-connector-read.cjs) verifies services, dependencies resolved inside the package, three drivers, rejection of a write method, PPM extension detection, 15 Studio resources and both generated digests in the running application. The initial probe mistakenly compared the handwritten REST 1.0.0 aliases to generated 1.1.0. It now pins the offline kit's 1.1.0 digest. A separate in-memory grant and executor exercise one projected order read, cached retrieval and revocation without touching an application account.

| 产物 / Artifact | Bytes | SHA-256 |
|---|---:|---|
| DMG | 323209526 | `dddc2c3e5430a84fa746fbb833f6726cb986924c836cce0acbdbfa411e0fda30` |
| app.asar | 55963151 | `ed8e846b87db889c2328ddcfcba5e5fc5b56ed18f12b8bf7d9c39984ef1affdd` |

### 本地模型与只读性能 · Local model and read performance

[模型试验](../../../../client/e2e/connector-agent.cjs)使用解包后的应用代码、包内 Node 22.23.3、Pi 工作进程与 SDK、本机离线 Ollama `qwen3.6:27b`。请求经过回环代理，温度为零，仅转发四个通用只读接口。未给模型预设步骤或专属 PPM 工具。账号、审核和业务响应来自[合成样例](agent-read.examples.json)。它从中文问题自主搜索、查看参数、调用并利用行引用。检查第二个产品、开放或处理中的缺陷过滤、第一条详情的编号与优先级，以及同产品待办原文。缺陷和待办分支可交换顺序。曾因测试固定两条独立分支的先后而误报，现校验依赖、参数、调用次数和最终回答。

The [model trial](../../../../client/e2e/connector-agent.cjs) ran the extracted application code with bundled Node 22.23.3, Pi worker and SDK, and local Ollama `qwen3.6:27b` at temperature zero. The loopback proxy forwards only the four generic read interfaces. A [synthetic scenario](agent-read.examples.json) supplies identity, approvals and upstream responses. The model chose the sequence from a Chinese prompt. Assertions cover the second product, status filter, first issue detail, priority and to-do text. An initial fixed-order check rejected a valid order of independent branches. The test now checks dependencies, arguments, counts and answers.

| 最后一次包内运行 / Final package run | 模型请求 / Inferences | 业务读取 / Reads | 观察 / Observed |
|---|---:|---:|---|
| 无关对话 / Unrelated | 1 | 0 | 0 connector tools |
| 产品、缺陷、详情 / Product, issues, detail | 7 | 3 | `BUG-000903`, `P1`, 41.416 s |
| 加同一产品的待办 / Add to-dos for that product | 9 | 4 | `Review export`, 65.120 s |
| 两次撤权后 / Both revoked turns | 0 | 0 | Blocked before inference |

每次相关模型请求的工具数组为 1,952 个 UTF-8 字节。耗时是单次观察，包含本地推理，不能据此估计成功率或外部服务延迟。源码侧也独立通过。解包侧另有 12 项升级和故障恢复测试通过。使用随包资源布局后复跑，避免源码模式错误寻找开发脚本和依赖。

The serialized tool array was 1,952 UTF-8 bytes per relevant request. These are individual elapsed times including inference. They do not measure success rate or external service latency. The source trial passed independently. Twelve upgrade and recovery tests also passed against extracted code after aligning the test layout with bundled resources instead of source-only paths.

[性能试验](../../../../client/e2e/connector-performance.cjs)对同一摘要的解包代码使用 Node 24.18.0，模拟 Pi 会话和系统密钥库，使用实际加密记录及回环 TLS。计时从按轮授权准备到发现、描述和读取投影，不含应用启动、模型、界面、工作进程和远端网络。共发出 120 次 GET，撤权后不再派发。四个工具的名称、说明和参数合计 1,828 字节，无关轮次为零。该 Node 进程在空闲采样点的子进程句柄均为零。

The [benchmark](../../../../client/e2e/connector-performance.cjs) used the same extracted archive digest, Node 24.18.0, a simulated Pi session and keychain, encrypted records and loopback TLS. It measures turn preparation through discovery, description and projected data, excluding application startup, inference, UI, worker and remote network. There were 120 GETs, none after revocation. Tool names, descriptions and parameters totaled 1,828 bytes on relevant turns and zero otherwise. The benchmark process had zero child handles at idle samples.

| 范围 / Scope | n | P50 ms | P95 ms |
|---|---:|---:|---:|
| 每次 Cordis 重挂后的首轮 / First turn per remount | 30 | 3.360 | 4.189 |
| 同宿主热轮 / Warm turn | 90 | 2.414 | 3.228 |
| 热轮缓存回查 / Warm result lookup | 90 | 0.211 | 0.268 |
| 无关请求准入 / Unrelated turn admission | 90 | 0.026 | 0.038 |

从 DMG 再次提取的 `app.asar` 摘要与上表一致。独立复测的首轮和热轮 P95 分别为 4.486 和 2.912 毫秒。客户端 `npm test` 六个隔离分片共 15,872 项，15,810 项通过，62 项跳过，0 项失败。全库 HTML 检查仍有 21 个文件的 `innerHTML` 写入点数量超过基线，输出与上一轮逐字节一致。

A second extraction from the DMG yielded the same `app.asar` digest. The independent run measured first and warm turn P95 of 4.486 and 2.912 ms respectively. Across six isolated client `npm test` shards, 15,810 of 15,872 tests passed, 62 were skipped and none failed. The repository HTML check still flags 21 files exceeding the `innerHTML` baseline. Its output matches the previous run byte for byte.

### 复跑 · Reproduction

在仓库根目录使用自建的可信验收包。下例为 macOS，`bundle` 指向从 DMG 复制的应用。`SODUWORK_DEFAULT_HUB_URL` 须与构建值一致。最后一条命令需预先设置 `SODUWORK_TEST_MODEL_URL` 为本机离线服务的 `http://127.0.0.1:<port>/v1` 和 `SODUWORK_TEST_MODEL` 为已安装的模型名。模型测试仅在手动运行时启动。纯源码测试可省略 `--app` 和 `--resources`。

Run from the repository root against a trusted internal build. On macOS set `bundle` to the copied app and use the same `SODUWORK_DEFAULT_HUB_URL` as the build. For the last command export `SODUWORK_TEST_MODEL_URL` for the local offline endpoint at `http://127.0.0.1:<port>/v1` and `SODUWORK_TEST_MODEL` for an installed model. The model trial is opt-in. Omit `--app` and `--resources` for source runs.

```sh
set -eu
: "${bundle:?Set bundle to an absolute path to SoduWork.app}"
resources="$bundle/Contents/Resources"
tmp="$(mktemp -d)"
profile="$tmp/soduwork-acceptance-profile-connectors"
version="$(node -p "require('./client/package.json').version")"
for mode in write read; do
  node tools/ci/installed-client-smoke.cjs "$bundle/Contents/MacOS/SoduWork" \
    "$(dirname "$bundle")" "$profile" "$tmp/$mode.json" "$version" "$mode" --connectors
done
client/node_modules/.bin/asar extract "$resources/app.asar" "$tmp/app"
ln -s "$resources/node_modules" "$tmp/node_modules"
node client/e2e/connector-performance.cjs --app "$tmp/app"
"$resources/node/bin/node" --no-global-search-paths client/e2e/connector-agent.cjs \
  --app "$tmp/app" --resources "$resources"
```

**跨平台边界。** 在 macOS 执行 431 项打包和运行时契约测试，415 通过、16 跳过。14 项需要 Windows，2 项依赖公开源码不含的私有 CI 配置。模拟三平台载荷检查均覆盖 31 个连接器模块文件、8 个关联入口和 7 个外部模块。未验证 Windows、Linux、Intel Mac 原生安装、完整工具目录、DSH 正向调用或真实 PPM。

**Platform limits.** Of 431 packaging and runtime contract tests on macOS, 415 passed and 16 skipped. Fourteen require Windows and two require private CI configuration. Layout simulations covered 31 platform module files, eight related entry points and seven external modules for each target. Native Windows, Linux and Intel Mac installs, full tool catalog, positive DSH calls and live PPM remain open.

## P1.3 声明升级与回退 · Upgrade and rollback trial

[授权与恢复第 10 节](bindings.zh-CN.md) · [Grant and recovery guide, section 10](bindings.md)

```sh
(cd client && node --test tests/connector-upgrade-*.test.cjs tests/connector-definition-install.test.cjs tests/connector-definitions-ui.test.cjs tests/connector-bindings.test.cjs)
node client/e2e/connector-definitions.cjs
node client/e2e/connector-page.cjs
(cd hub-backend && .venv/bin/python -B -m unittest test_connector_read_channel test_connector_read_projection)
```

| 验证层 / Layer | 结果 / Evidence |
|---|---|
| 桌面专项 / Desktop | 119/119 above, included in 444/444 selected tests. Six isolated `npm test` shards reported 15,868 tests, 15,806 passes, 62 skips and zero failures |
| Electron | File import, Studio, native consent with scripted answers, cancellation, downgrade rejection, old reader denial and Agent search for 3 → 4 → 3 tools. Seven skins, keyboard focus and `check:theme` passed. Verified app reads over REST and MCP |
| Hub | 60/60 channel and projection tests. Five release gates passed for the read channel, projection, linear MCP, managed bindings and discovery |
| 作者工具 / Author kit | 181/181 contract tests. Nine builder tests on each Python version. Identical ZIPs from Python 3.9.6 and 3.12.13, 132 entries verified by checksum. All three external inventory fixtures matched their earlier reports |

[桌面专项](../../../../client/tests/connector-upgrade-managed.test.cjs)使用两个合成账号和模拟 Hub。甲重新授权并切换，乙保留原读取。旧租约与结果引用不可用，迟到响应丢弃。恢复三工具时使用更高版本和全新授权。[Hub 路由测试](../../../../hub-backend/test_connector_read_channel.py)另用隔离 SQLite、ASGI 路由、模拟 OIDC 和 MCP。同一主体、端点和槽位可并行使用两个策略 ID。登录和授权阶段零业务调用。撤旧后旧结果不可读，新版仍可查待办。总共两次产品查询和一次待办查询，均携带两类合成凭据。

[本机故障注入](../../../../client/tests/connector-upgrade-local.test.cjs)分别让暂存授权、替换目录、替换目录及清理、仅清理四处写入失败。重新装配宿主后通过回环 TLS 核对唯一生效的凭据。清理失败时，停用记录在下一次成功写入授权库时移除。另取升级前的 P1.2 源码，在相同四种状态下读取，再回到新版撤权，4/4 通过。首次互操作试验混用了两版 TLS 测试辅助模块，导致函数身份断言失败。换成对应源码的辅助模块复跑，未修改产品校验。

[Desktop tests](../../../../client/tests/connector-upgrade-managed.test.cjs) used two synthetic accounts and a simulated Hub. One account switched after consent while the other kept reading. Old grants and result references expired on switch. Late replies were discarded. Restoration required a higher version and fresh consent. A [separate Hub test](../../../../hub-backend/test_connector_read_channel.py) used isolated SQLite, ASGI routes and simulated OIDC and MCP. Two policy IDs coexisted for the same subject, endpoint and slot. Sign-in and consent triggered zero business calls. Withdrawing the old policy blocked old results and left the new to-do branch working. Two product reads and one to-do read carried both synthetic credentials.

[Local fault injection](../../../../client/tests/connector-upgrade-local.test.cjs) covered failed grant staging, directory replacement, replacement plus cleanup, and cleanup alone. Each remount verified the single selected credential over loopback TLS. Inactive ciphertext after failed cleanup disappeared on the next successful grant write. A separate P1.2 source snapshot read the same four states, followed by revocation on the new code. All four passed after matching the TLS helper to the corresponding source snapshot. The first attempt had mixed helper modules and failed a function identity assertion. Production checks stayed unchanged.

**范围 / Limits.** 单桌面进程、合成数据和模拟上游。未测试旧版安装包、系统断电、真实密钥库、多设备并发、外部账号或真实 PPM。全库 HTML 检查仍报告 21 个文件超出登记数量，与上一轮输出逐字节一致。Single desktop process with synthetic data. Previous binaries, power loss, real keychains, cross-device concurrency, external accounts and live PPM remain untested. The HTML check still reports the same 21 files above inventory, byte for byte.

## P1.2 第三方离线工具包 · Third-party author kit

[中文指南](authoring.zh-CN.md) · [English guide](authoring.md)

```sh
python3 -B tools/contracts/connector-read/test_build_author_kit.py
node --test tools/contracts/connector-read/*.test.cjs
node client/e2e/connector-definitions.cjs
```

本机以 Python 3.9.6 和 3.12.13 构建，逐字节比较 ZIP。打包器测试两版各 9 项通过，Node 契约测试 181 项通过。测试在临时目录解压，仅给子进程本地目录的文件权限，停用全局模块查找，拦截套接字连接和 DNS 查询。两种语言的操作命令一致。桌面专项 408 项通过，六组全量共 15,848 项，15,786 项通过，62 项跳过，0 项失败。另用 Electron 验证独立声明导入与卸载，并回归七种皮肤与即用页面。

Python 3.9.6 and 3.12.13 builds were compared byte for byte. Nine builder tests passed on each version and 181 Node contract tests passed. The archive tests extract to a temporary directory, restrict subprocess file access to local test data, disable global module lookup and intercept socket connections and DNS lookups. Both guides use identical commands. All 408 selected desktop tests passed. The six full desktop shards reported 15,848 tests, 15,786 passes, 62 skips and no failures. Electron covered external draft import and removal, seven skins and the app page.

- [PPM 三步](ppm.cases.example.json)与[四步](ppm.extended.cases.example.json)按相同产品引用验证缺陷与待办。三步旧用例对扩展版返回 `COVERAGE_INCOMPLETE`。换成其他产品或误用缺陷引用均被拒绝。两项凭据需求保留，未登录真实服务。
- 独立 Agent 只用试验包说明和示例制作了包外库存接口的三版声明。查询上限从 5 改为 3 和新增可见列分别触发 `INPUTS_CHANGED`、`EXPOSURE_ADDED`。旧声明与修改后资料不匹配，旧用例也分别因输入越界和投影差异失败。根据试用反馈补充新目录操作与错误提示。最终工具包重新验证这三版输入。
- 另用首版库存声明和独立合成策略验证宿主。Electron 复算摘要，确认安装后保持停用，卸载不残留授权。对话、个人插件、技能和即用读取接口经独立授权后各发一次模拟 HTTPS GET。只向允许的入口返回库存数或货号，未返回库位或内部键。越界和撤权不发请求，扩大可见范围后不能沿用首版策略。

The [three-step](ppm.cases.example.json) and [four-step PPM cases](ppm.extended.cases.example.json) reuse the same product reference for defects and to-dos. The earlier fixture leaves coverage incomplete after extension. Wrong parents and defect references fail. Both credential requirements remain intact.

A separate Agent used only the trial kit instructions and samples to author three versions of an inventory service absent from the kit. Lowering the query maximum from 5 to 3 and exposing another field changed the input and exposure reports. Old declarations failed source comparison. Previous cases failed on argument bounds and expected projection respectively. Fresh-directory examples and diagnostic guidance incorporate feedback. All three versions were rechecked with the final kit.

Electron recomputed the first inventory digest and verified disabled installation and removal. With a separate synthetic policy, chat, personal plugin, skill and page interfaces each issued one simulated HTTPS GET. The location and raw key stayed private. Invalid and revoked reads issued none. The expanded version could not use the original review. This was a simulated author trial. Independent vendor acceptance, live PPM and signed distribution remain outstanding.

## P1.2 快速配置 · Quick Setup authoring

[接入步骤](authoring.zh-CN.md)和[英文步骤](authoring.md)使用同一份脚本与两份合成计划。桌面专项 408 项通过，其中 18 项直接验证声明生成。契约检查 162 项通过。六个隔离分组运行桌面全量共 15,848 项，15,786 项通过，62 项跳过，0 项失败。专项与全量有重合，不合计。

The [author walkthrough](authoring.md) uses the same script and synthetic plans in both languages. All 408 selected desktop tests passed, including 18 authoring tests. All 162 contract checks passed. The six isolated desktop shards reported 15,848 tests, 15,786 passes, 62 skips and no failures. The selected and full runs overlap.

```sh
node --test tools/contracts/connector-read/*.test.cjs
cd client
node --test tests/connector-author*.test.cjs
node e2e/connector-definitions.cjs
node e2e/connector-page.cjs
npm run check:theme
```

- OpenAPI 3.1 样例经实际插件资源、文件生成、宿主预检、安装、模拟审核与独立同意后，普通对话、插件、技能、即用的读取接口各发一次 HTTPS GET。越界、未授权和撤权后的拒绝合计零次出站。审批只选两列，技能只能读时长，插件和即用只能读观测站。未暴露记录键和观察者。
- Electron 从插件缓存执行 MCP 生成脚本，第二轮只出现一张有效声明卡。定义摘要与手写版、独立审核样例一致。安装保持停用，确认授权时展示参数镜像。保留七种皮肤的焦点检查和已有授权、撤销、卸载用例。主题检查无新增问题。
- 本次验证从事先准备的作者计划开始。没有让真实模型读文档、自动选择计划或调用 PPM，未开展外部作者盲测。没有修改 Hub、Runner、通用会话或 DSH 适配。

The packaged OpenAPI flow used actual file generation, preflight, installation, fixture policy and separate consent. Chat, plugin, skill and page read interfaces each issued one HTTPS GET. Invalid arguments, missing permission and revoked page access issued none. The grant allowed two columns. Only the skill received minutes alone. Plugin and page received the dome alone. Record identifiers and observers stayed private.

Electron ran the MCP generator from the plugin cache. Only one declaration card remained eligible after a second turn. Its digest matched both the manual declaration and the separate review example. Installation left it disabled. Consent disclosed the header mapping. Existing grant, revocation, removal and seven-skin focus checks passed. The theme check found no new issues.

These runs start from explicit author plans. They do not verify a live model interpreting documents or choosing a plan, a live PPM call or an independent third-party acceptance run. No Hub, Runner, general conversation or DSH integration changes were needed for this step.

## P1.2 外部 MCP 四入口试验 · External MCP via local execution

以[观测记录声明](observations.mcp.connector.json)与[远端工具记录](observations.tool.example.json)验证本机执行。以下命令在仓库根目录运行。所有服务地址和账号都是合成数据。真实 Pi 工作进程连接脚本化模型，Electron 使用隔离配置目录。测试保留实际桌面授权、SDK、IPC、HTTPS 和 TLS 校验路径，替换域名解析、对端、凭据存储与系统弹窗。

Use the [observations declaration](observations.mcp.connector.json) and [advertised tool](observations.tool.example.json) from the repository root. The real Pi worker uses a scripted model. Electron uses isolated profiles. Consent logic, SDK, IPC, HTTPS and TLS verification run locally with synthetic accounts, DNS, peers, credential storage and system dialogs.

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/review-mcp.cjs \
  "$base/observations.mcp.connector.json" "$base/observations.tool.example.json" limit=Limit
node --test tools/contracts/connector-read/*.test.cjs
export SODUWORK_TEST_PYTHON="$PWD/hub-backend/.venv/bin/python" PYTHONDONTWRITEBYTECODE=1
cd client
node --test tests/connector-{read-service,bindings,local-rest,account-read,definition-install,definitions-ui}.test.cjs \
  tests/connector-{recipients,recipient-turn,installed-recipient,local-http,local-mcp,mcp-recipients}.test.cjs \
  tests/pi-connector-reader.test.cjs tests/work-preview-app-reader.test.cjs tests/app-sdk-{contract,types}.test.cjs \
  tests/personal-skill*.test.cjs tests/mcp-stdio-read.test.cjs
node e2e/connector-definitions.cjs
node e2e/connector-page.cjs
npm run check:theme
```

| 范围 / Scope | 证据 / Evidence |
|---|---|
| 离线核对 / Offline comparison | The [comparison tests](../../../../tools/contracts/connector-read/review-mcp.test.cjs) matched both digests in the [v2 policy example](observations.policy.example.json). Missing or extra header grants, duplicate JSON and managed credential substitution failed. A passing check grants no access. |
| 四种身份 / Caller isolation | [Service tests](../../../../client/tests/connector-mcp-recipients.test.cjs) returned `status` and `station` to chat, `status` to the plugin, `station` to the skill and `status` to the page. Cross-caller references, unauthorized resources and late replies were rejected. Withdrawal during discovery, listing or execution stopped delivery without retry. |
| 传输 / Transport | [Protocol tests](../../../../client/tests/connector-local-mcp.test.cjs) and [HTTPS tests](../../../../client/tests/connector-local-http.test.cjs) covered discovery, single-page catalog checks, explicit mirrors, JSON, SSE, unsupported versions, malformed streams, refusals, changed schemas, reflected keys and uncertain results. |
| 桌面 / Desktop | [Pi](../../../../client/tests/pi-connector-reader.test.cjs) exercised chat with SSE and a cached lookup, then separate selected-plugin and skill scenarios. [Electron](../../../../client/e2e/connector-page.cjs) called the same MCP service via SDK 1.8. Each successful read sent three POSTs with exactly one `tools/call`. The [approval UI](../../../../client/e2e/connector-definitions.cjs) showed the protocol and `limit → Mcp-Param-Limit` before approval and on review. Seven themes passed. |
| 回归 / Regression | Six isolated desktop shards recorded 15,830 tests with 15,768 passes, 62 skips, zero failures and zero cancellations. The overlapping desktop selection passed 296 tests. The separate offline contract suite passed 162 tests. |

本轮未使用真实外部服务、真实 PPM 凭据或自主模型。未验证 Windows、Linux、冻结构建上的外部作者盲测或 DSH 正向调用。受管 PPM 仍要求组织凭据与个人 OAuth，四入口试验不开放受管授权。

This exercise excludes live services, PPM credentials, autonomous models, Windows, Linux, independent author acceptance on a frozen build and successful DSH execution. Managed PPM retains its organization credential and personal OAuth requirements. Its grants remain outside the four-caller pilot.

## P1.2 本机 REST 四入口试验 · Local REST caller pilot

在仓库根目录执行以下命令。Electron 用例各自创建临时配置目录。Pi 工作进程连接脚本化的本机模型服务。TLS 测试使用测试证书、模拟 DNS 和回环服务器。没有读取开发者的连接器账号。

Run from the repository root. The Electron scenarios use disposable profiles. Pi runs in a real worker with a scripted local model endpoint. HTTPS uses a test certificate, simulated DNS and loopback servers. No developer connector account is used.

```sh
node tools/contracts/connector-read/check.cjs < docs/superpowers/plans/connector-platform/observatory.connector.json
node --test tools/contracts/connector-read/*.test.cjs
export SODUWORK_TEST_PYTHON="$PWD/hub-backend/.venv/bin/python" PYTHONDONTWRITEBYTECODE=1
cd client
node --test tests/connector-{read-service,bindings,local-rest,account-read,definition-install,definitions-ui}.test.cjs \
  tests/connector-{recipients,recipient-turn,installed-recipient}.test.cjs tests/pi-connector-reader.test.cjs \
  tests/work-preview-app-reader.test.cjs tests/app-sdk-{contract,types}.test.cjs tests/personal-skill*.test.cjs
node e2e/connector-definitions.cjs
node e2e/connector-page.cjs
```

| 范围 / Scope | 证据 / Evidence |
|---|---|
| 授权与撤销 / Consent | [Credential and caller tests](../../../../client/tests/connector-recipients.test.cjs) verified no permission by inheritance, smaller field and resource sets, rejection of stale dialogs, revocation during delivery, independent readers, cached-reference denial, Cordis shutdown and restoration with fresh leases. |
| 执行 / Pi | [Real worker](../../../../client/tests/pi-connector-reader.test.cjs) resolved an installed plugin and skill separately. Each received exactly four native methods and one projected order field. The next unrelated turn lost the tools. After withdrawal the selected recipient could no longer reach the model or service. |
| 桌面 / Electron | [Desktop approval](../../../../client/e2e/connector-definitions.cjs) verified grant, revoke and keyboard focus on seven skins. [Installed package](../../../../client/e2e/connector-page.cjs) ran SDK 1.8, preload, IPC, a single authenticated GET, field filtering, revocation and navigation invalidation. System dialogs and encryption were replaced by fixtures. |
| 声明迁移 / Portability | [Observatory](observatory.connector.json) was introduced without a new adapter. Two isolated account and origin combinations each executed nine GETs. Chat saw three fields. The plugin saw only `dome`, the skill only `minutes` and the page only `available`. The string key stayed private. This second sample exercises the service boundary. |
| 回归 / Regression | 254 selected desktop tests, 159 offline contract tests and 32 selected Hub quality checks passed. The six desktop shards totalled 15,799 tests with 15,737 passes, 62 skips and zero failures. The selection overlaps the full suite. |
| 静态检查 / Static checks | Public source, catalog, licenses, secret scanning, paired documentation and strict AgentReader types passed. The separate HTML check still reports the same 21 existing findings. Its full output matched the pre-P1.2 baseline. |

首次全量运行发现通用发送层直接依赖连接器专用模块，原有分层测试失败。移出这条直接依赖后，原测试及定向复测通过。检查普通个人技能的依赖时改用已校验文件名和流式摘要，避免把无关附件读入内存。以上为仓库内合成验证。独立作者基于固定构建接入陌生服务、真实模型自主选择、DSH 正向调用与真实 PPM 登录仍待验收。

An existing layering test caught a direct dependency from generic send code to the connector turn module during the first full run. Removing the direct dependency restored the unchanged test. Dependency checks now use verified member names and streamed hashes so ordinary personal skills do not buffer unrelated assets. These are internal synthetic results. External authors on a frozen build, autonomous tool selection, successful DSH reads and live PPM authentication remain open.

## P1.1 受管客户端登记与本机账号 · Managed registration and local account pilot

本轮按[授权指南](bindings.zh-CN.md)第 6、7 节验证。保留下方前轮结果便于比较。各组测试存在重叠。以下命令使用隔离的本机目录、测试签名密钥、合成账号和临时数据库，网络替身只在测试进程中使用。

Follow sections 6 and 7 of the [grant guide](bindings.md). Earlier runs below provide a baseline. Test groups overlap. Use isolated local directories, disposable test keys, synthetic accounts and temporary databases. Transport substitutes are confined to the tests.

```sh
export SODUWORK_TEST_PYTHON="$PWD/hub-backend/.venv/bin/python"
export PYTHONDONTWRITEBYTECODE=1
(cd client && node --test tests/connector-{account-read,bindings,read-paging,read-contract,read-service,declaration,definition-install,definitions-ui,continuity,results}.test.cjs tests/{personal-connector-oauth,pi-connector-reader,runner-connector-reader}.test.cjs)
(cd client && node e2e/connector-definitions.cjs && npm run check:theme)
node --test tools/contracts/connector-read/*.test.cjs
(cd hub-backend && export DATABASE_URL=sqlite+aiosqlite:///:memory: && export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets; print(secrets.token_hex(32))')" && .venv/bin/python -B -m unittest test_connector_read_channel test_connector_read_projection test_mcp_read_http test_mcp_read_tls test_managed_bindings test_managed_oauth test_managed_discovery test_personal_oauth)
```

| 范围 / Scope | 结果与边界 / Results and limits |
| --- | --- |
| 客户端 / Desktop | 253 selected tests and 159 separate offline contract tests passed. Six isolated `npm test` shards reported 15,755 tests, 15,693 passed, 62 skipped and zero failures on the final full run. A previous parallel run exited unexpectedly in `model-save-outcomes`. Its 45 cases passed separately and the full run passed with at most three shards running concurrently. |
| Hub | 164 selected tests passed. All 23 selected backend quality-gate shards passed. Verified public document routing, signed-in binding, exact issuer and resource, support withdrawal before code exchange and refresh, revocation, and unchanged revisions for pre-registered clients. A managed MCP fixture still required both credentials. |
| 部署 / Deployment | Checked both language editions, offline preflight, the registered single-tool and linked examples, plus the linked example with managed client metadata. Each candidate passed sealing and deployment validation. No external issuer fetched the public document. |
| 本机 / Local | [Account test](../../../../client/tests/connector-account-read.test.cjs) used browser loopback with simulated Google endpoints, the real private worker for preparation, encrypted storage with an OS key substitute, and the bundled provider with simulated HTTP. Revoking during token refresh prevented the next business dispatch. A separate isolated Python dispatch through the Node bridge confirmed three GETs and a pre-dispatch send refusal with substituted fetch. |
| Pi | [Real worker with a scripted model](../../../../client/tests/pi-connector-reader.test.cjs) restored the grant, read two simulated pages, selected the first real key of page two by reference, read the subject and retrieved the cached page. No account ID, raw cursor or message key entered the recorded model requests. No model autonomy or live Gmail access was tested. |
| Electron | Two simulated local accounts, explicit selection, native consent with scripted responses, withdrawal and uninstall. Keyboard focus passed in seven skins. |
| 分页与路由 / Routing | [Paging cases](../../../../client/tests/connector-read-paging.test.cjs) cover argument, slot and turn isolation, invalid envelopes, concurrent reuse and reflection. The explicit pilot selector exceeds the legacy tag length. Conflicting services and write requests cannot open the new grant. |
| 历史检查 / Baseline | `node tools/check-unsanitized-html.cjs` still reports 21 files. Its full output matched the unchanged baseline. |

受管客户端元数据文档和本机 Gmail 为两条独立授权路径。真实 Google、PPM 和企业签发方的互操作、Windows、Linux、模型自主选择和凭据跨入口使用仍需另行验证。受管部署仍要求同一工作进程处理一轮请求。

Managed client metadata and local Gmail are independent authorization paths. Live Google, PPM and enterprise issuer interoperability, Windows, Linux, autonomous choice and cross-caller access to these credentials remain open. Managed tickets still require one worker per turn.

## P1.1 受管关系与跨轮重查 · Linked reads and follow-ups

使用[三工具样例](ppm.linked-policy.example.json)、隔离数据库与模拟上游。按下方 P0.5 的客户端命令运行，Hub 专项使用以下命令。不同分组存在重叠。

Use the [three-tool example](ppm.linked-policy.example.json), isolated databases and a simulated upstream. Repeat the P0.5 desktop commands below. Use the following Hub selection. Test groups overlap.

```console
(
  cd hub-backend
  export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets; print(secrets.token_hex(32))')"
  export DATABASE_URL=sqlite+aiosqlite:///:memory:
  .venv/bin/python -B -m unittest test_connector_read_channel test_connector_read_projection test_mcp_read_http test_mcp_read_tls test_managed_bindings test_managed_oauth
)
```

| 范围 / Scope | 实际结果 / Observed result |
|---|---|
| 客户端 / Desktop | Six isolated `npm test` shards, 15,736 tests, 15,674 passed, 62 skipped, zero failures. 150 focused tests and 159 offline contract tests passed |
| 授权 / Consent | Electron imported the linked declaration and displayed the root, both children and their separate field grants. Native confirmation, encrypted storage, revocation, seven themes and keyboard focus passed with synthetic identity and simulated OS dialogs |
| 受管读取 / Hub | 118 selected tests passed, including 44 channel tests. 23 selected backend quality-gate shards passed. The v2 example matched the test catalog and passed sealing and validation |
| 单轮 / One turn | Pi worker, scripted model and ASGI peer. Three business reads, two cache lookups, one turn ticket. The Hub supplied both credentials and used product 71, status `OPEN,PROCESSING` and defect 903 |
| 相邻两轮 / Adjacent turns | Two tickets, five business reads. The second turn repeated both parent queries with new private references before fetching details. Cached page retrieval never dispatched a business read |
| 反例 / Denials | Wrong relationship, literal or conflicting key, stale account or policy, cancellation, skipped turn, row disappearance, changed filter state, hidden fields, reflected markers, repeated selections and overlapping dispatches. Reordering preserved identity |
| 撤权竞态 / Withdrawal race | Paused before the second network dispatch. Closing the lease, removing the policy or expiring the lease each left exactly one upstream query. Discard replies to requests already sent |

**复核发现。** Pi 的[生命周期钩子](../../../../client/main/pi-session/tool-lifecycle.js)在首调后包装执行函数。新增检查只认可同一对象上由宿主安装的取消包装，任意替换仍会被拒绝。传输层在线程开始业务派发前再次检查本地策略、租约和关闭状态。首次授权与每次派发均复核受审工具目录。第四工具分支仅通过 Hub 集成测试。

**Review findings.** Pi's [lifecycle hook](../../../../client/main/pi-session/tool-lifecycle.js) wraps the executor after its first use. Admission recognizes only the host-installed cancellation wrapper on the same object. The transport checks local policy, lease expiry and closure again at the outbound thread boundary. The login probe and each dispatch verify the reviewed catalog. The fourth-tool branch was exercised in Hub integration tests only.

**未验证 / Still open.** 真实 PPM 租户、真实模型自主选择、跨运行时与多入口执行仍待验证。Live PPM login, autonomous model choice, cross-runtime and multi-caller execution remain open. The desktop and ASGI peer use separately authenticated synthetic sessions as described below.

## P0.5 授权与首次读取 · Consent and first read

按[授权指南](bindings.zh-CN.md)区分本机和受管路径。以下命令从仓库根目录运行，使用客户端锁定依赖和 Hub 测试虚拟环境。各组有重叠，不能相加。下方 P0.2 至 P0.4 的未接通事项与数字保留各轮当时的状态。

See the [grant guide](bindings.md) for local and managed setup. Run from the repository root with locked desktop dependencies and a Hub test virtual environment. Selections overlap. Earlier milestone sections retain the results and limitations observed at each step.

```console
(
  cd client
  node --test tests/connector-bindings.test.cjs tests/connector-local-rest.test.cjs tests/connector-definitions-ui.test.cjs tests/connector-definition-install.test.cjs tests/connector-read-service.test.cjs tests/pi-connector-reader.test.cjs tests/connector-read-contract.test.cjs
  node e2e/connector-definitions.cjs
)
node --test tools/contracts/connector-read/*.test.cjs
(
  cd hub-backend
  export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets; print(secrets.token_hex(32))')"
  export DATABASE_URL=sqlite+aiosqlite:///:memory:
  .venv/bin/python -B -m unittest test_connector_read_channel test_connector_read_projection
)
```

| 验证项 / Check | 观察结果 / Observed outcome |
|---|---|
| 客户端 / Desktop | 120 focused tests and 159 offline contract tests passed. Six isolated `npm test` shards totalled 15,706 tests, with 15,644 passes, 62 skips and zero failures |
| 本机读取 / Local read | Electron covered seven themes, missing managed policy without a key prompt, native consent and cancellation, encrypted persistence, one synthetic ERP read, withdrawal and uninstall. The driver separately used synthetic DNS and loopback TLS |
| 受管读取 / Managed read | 22 channel tests cover OAuth, discovery-only login probe, device proof, sealed policy, scope, cached delivery and withdrawal. 17 selected backend quality-gate shards passed, including two extended transport checks |
| 进程边界 / Process boundary | Recreated the desktop context after consent. A real Pi worker executed search, describe, call and result. Exactly one simulated upstream `product_list` carried both credentials. Only name, status and temporary references reached the Agent. A second call in the same turn was denied in the desktop tests |

**验证边界。** Electron 使用真实 preload 与 IPC，文件选择、原生确认结果、操作系统密钥库和 ERP 请求由测试替身提供。[跨进程用例](../../../../client/tests/pi-connector-reader.test.cjs)检查回环 HTTP 的设备会话与签发证明，将请求体交给独立认证的 [ASGI 测试端](../../../../hub-backend/test_connector_read_channel.py)。两侧使用各自的合成凭据。工作进程使用脚本模型，未覆盖真实用户登录、真实模型自主选择、外部网络部署或 DSH 执行。

**Limits.** Electron used real preload and IPC with simulated file selection, native confirmation responses, OS key storage and ERP requests. The [process test](../../../../client/tests/pi-connector-reader.test.cjs) checked the desktop session and issuance proof on loopback HTTP, then passed request bodies to an independently authenticated [ASGI peer](../../../../hub-backend/test_connector_read_channel.py). Each side used its own synthetic credentials. The Pi worker used a scripted model. Live login, autonomous selection, external deployment and DSH execution remain unverified.

## P0.4 MCP 双协议 · MCP transport compatibility

以下均在独立工作树执行，测试进程内部临时启用新驱动。HTTP 使用内存对端及真实回环 HTTPS，证书和凭据临时生成。stdio 启动真实 Node 桥及合成服务子进程。以下分组有重叠。

Run from the separate worktree. Only test processes enable the new drivers. HTTP uses in-memory peers and real loopback HTTPS with ephemeral certificates and synthetic credentials. The stdio checks launch the bundled Node bridge and synthetic child processes. Selections overlap.

```console
(
  cd client
  node --test tests/mcp-stdio-read.test.cjs tests/mcp-transport.test.cjs tests/mcp-bridge.test.cjs tests/app-mcp-transport.test.cjs tests/mcp-studio.test.cjs tests/api-connector.test.cjs
  node e2e/connector-definitions.cjs
)
(
  cd hub-backend
  export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets;print(secrets.token_hex(32))')"
  export DATABASE_URL=sqlite+aiosqlite:///:memory:
  .venv/bin/python -B -m unittest test_managed_bindings test_managed_discovery test_managed_grant_cleanup test_managed_oauth test_managed_renewal test_managed_resume test_connector_model_policy test_connector_read_projection test_mcp_param_headers test_mcp_read_http test_mcp_read_tls test_mcp_sse_leading_bom
)
```

| 范围 / Scope | 实际结果 / Observed result |
|---|---|
| 客户端 / Desktop | Six isolated `npm test` shards, 15,656 tests, 15,594 passed, 62 skipped, zero failed. The focused bridge selection passed 85 tests including 11 new stdio tests |
| stdio | Modern and legacy tools, independent probe timeout, late reply isolation, incomplete UTF-8, reverse requests, exact catalog checks, cancellation, at most one business dispatch per process. Checked inclusion in Runner build inputs and loading from a temporary copy |
| Hub | 133 passed in the command above. This includes 11 header tests, 15 HTTP fault and protocol tests, 6 TLS tests and 13 managed page tests. The quality gate also passed 14 selected release scripts and 2 extended scripts |
| HTTPS | Real loopback TLS with hostname and pinned destination, JSON/SSE, UTF-8 mirror values, rejected redirects and wrong certificate. Incomplete framing cannot select legacy or publish a valid JSON prefix |
| 合成 PPM / Synthetic PPM | Probe → empty HTTP 400 → initialize at `2025-06-18` → initialized → list → one `product_list`. Verified both credentials, projection and cached retrieval in an isolated signed Hub flow. Separately verified session DELETE over TLS |
| 失败行为 / Failures | A header mismatch triggers at most one catalog refresh without replay. A denied refresh cannot trigger a business retry. Explicit 401 may renew a reviewed managed read once while preserving the negotiated version. 403, 202 and lost replies never replay. Disabling the new path invalidates subsequent access to a managed page |
| 兼容 / Compatibility | Existing personal and Runner leases retain their own handshake. Private RPC dispatch checks used a synthetic grant and broker. Electron installation and revocation passed across seven skins. All 159 offline contract tests passed |

**范围限制。** 每次读取重新核查目录。当前仅实现一个新版，收到 `-32022` 即停止。模拟授权在测试中提供，未新增生产签发、桌面到 Hub 的业务路由或对外登录能力。没有打包安装、访问真实 PPM 或进行真实模型和 DSH 验收。

**Limits.** Catalogs are checked anew on every read. Only one modern revision is supported, so `-32022` stops the read. Fixtures supply trusted approvals. No production issuer, new desktop-to-Hub business route or external login was added. No installation package, live PPM, live model or DSH acceptance run was exercised.

## P0.3 按轮读取 · Turn-scoped reads

在独立工作树根目录运行。下面的专项与全量回归部分重叠。Hub 测试使用临时数据库和合成账号。系统密钥库、外部模型和业务服务均由测试替代。没有连接真实 PPM 或启动真实 DSH。

Run from the separate worktree root. The selections overlap with the full suite. Hub tests use temporary databases and synthetic accounts. Fixtures replace the OS keyring, external model and business services. No live PPM or actual DSH process was used.

```console
(
  cd client
  node --test tests/connector-read-contract.test.cjs tests/connector-read-service.test.cjs tests/pi-connector-reader.test.cjs tests/runner-connector-reader.test.cjs
  node e2e/connector-definitions.cjs
)
(
  cd hub-backend
  export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets;print(secrets.token_hex(32))')"
  export DATABASE_URL=sqlite+aiosqlite:///:memory:
  .venv/bin/python -B -m unittest test_managed_bindings test_managed_discovery test_managed_grant_cleanup test_managed_oauth test_managed_renewal test_managed_resume test_connector_model_policy test_connector_read_projection
)
```

| 范围 / Scope | 已验证事项 / Evidence |
|---|---|
| 桌面 / Desktop | Six isolated `npm test` shards, 15,645 tests, 15,583 passed, 62 skipped and zero failed. The four new files passed 50 tests, including a focused rerun after tightening slot matching |
| Pi | Real Pi SDK, session bridge, worker process and RPC. Scripted local model selected `search`, `describe`, `call`, `result`. One ERP dispatch. No private ID or hidden fields in model requests. Cancellation revoked the grant before a delayed reply arrived |
| 读取服务 / Reader | The PPM example exercised three linked reads and a fourth branch in an in-memory authority. Foreign references, stale slots, unauthorized fields, changed account, cancelled requests, denied cache reads and excess budgets were rejected |
| Electron | A disabled PPM installation exposed no tools. A separate ERP fixture received a host-only test binding. Exactly one read, one cached retrieval and denial after uninstall. A renderer attempt to register a binding failed |
| Hub | 91 passed including 6 new projection tests. Real ASGI, signed device and gateway tickets, independent review, isolated database. OIDC and upstream MCP replaced. Network connections blocked during the new cases |
| Runner | Local discovery and explicit refusal before dispatch. The ACP adapter sent empty `mcpServers` for new, load and resume in a simulated peer check. No end-to-end DSH tool call |

**边界与复跑。** 初轮回归发现旧测试会截取开会话函数单独运行，缺少可选的装配参数。改为按函数类型判断后，在全新的主目录和临时目录中重跑六个分片。受管网关旧入口的反例仍在第 4 节。新增的 Hub 内部读取与 Pi 机器调用是分别验证的两段。新格式没有开放生产授权入口。模型调用顺序由测试指定，未验证模型能从自然语言自主完成选择。授权仅在当前轮内有效，撤权后既有聊天记录仍保留。

**Boundaries and rerun.** An initial run exposed a legacy test that extracts the conversation opening function without its optional composition argument. Check the function type and rerun all six shards with fresh home and temporary directories. Section 4 still documents the legacy gateway counterexample. The new internal Hub read and Pi machine interface were tested separately. There is no production authorization entry for this format. The model sequence was scripted. Autonomous tool choice from natural language remains unverified. Access ends with the turn. Existing chat messages remain after revocation.

## P0.2 停用安装 · Installation in a disabled state

在仓库根目录运行下列命令。新增 39 项测试涵盖声明、安装、界面和 Cordis 生命周期。安装前不访问上游，不授予 Agent 权限。验证了拒绝重复 ID、原文件变化、过期、重复确认、页面重载、换账号、旧归档、锁定存储和停用开关后的卸载。另在隔离目录装入打包清单中的 Ajv 及四个传递依赖，两份样例预检通过，五份许可声明均可收集。未制作发布安装包。

Run these commands at the repository root. The 39 tests cover declarations, installation, UI and Cordis lifetimes. Checks include duplicate IDs, mutated files, expiry, repeated confirmation, reloads, account changes, stale archives, locked storage and removal with import off. No upstream call or Agent grant is required. Both fixtures passed preflight with only the packaged Ajv dependency set in an isolated directory. All five notices were collected. No release installer was built.

```console
cd client
node --test main/agent-runtime/application-context.test.cjs tests/connector-declaration.test.cjs tests/connector-definition-install.test.cjs tests/connector-definitions-ui.test.cjs
node e2e/connector-definitions.cjs
npm run check:theme
```

[Electron 用例](../../../../client/e2e/connector-definitions.cjs)跑通 PPM 手动导入与 Studio 冻结归档卡片，覆盖取消、源变更、确认安装、卸载和七套主题下的键盘焦点。测试使用真实 preload、IPC、安装器和加密文件，以合成账号、模拟系统文件选择器和内存密钥库运行。测试页显式绑定卡片处理函数，未覆盖完整桌面启动、真实模型生成、操作系统密钥库或线上登录。敏感文本筛查属于启发式检查，声明不能据此取得信任。

The [Electron fixture](../../../../client/e2e/connector-definitions.cjs) exercised PPM file import and a frozen Studio card, cancellation, source mutation, confirmation, removal and keyboard focus in seven themes. It used the real preload, IPC, installer and encrypted files with a synthetic account, a simulated file picker and an in-memory keyring. The test page bound the card handler directly. It did not exercise full application startup, model generation, the OS keyring or live authentication. Text screening is heuristic and establishes no trust.

**整套客户端回归。** 在隔离主目录中分别以 `SODUWORK_TEST_SHARD=1/6` 至 `6/6` 执行 `npm test`。最终同一轮共 15,595 项，15,533 通过，62 跳过，0 失败。上面的 39 项包含在总数中。早期运行发现安装器挂载影响旧测试、打包许可夹具遗漏及关闭弹窗后列表未刷新的问题，均已修正。并行测试时旧版进程宿主的一次 RPC 断言返回 `lost`，最终整轮复跑通过。未修改其断言。`node tools/check-unsanitized-html.cjs` 仍报告 21 个文件超出登记数量，与 `4be951f6` 完整输出逐字节一致，未改动登记基线。

**Full desktop regression.** Ran `npm test` with isolated home directories and `SODUWORK_TEST_SHARD=1/6` through `6/6`. The final run counted 15,595 tests including the 39 above, with 15,533 passes, 62 skips and zero failures. Earlier runs exposed a legacy test affected by installer placement, missing license fixtures and a stale list after modal dismissal. All were corrected. One pre-existing process host RPC test reported `lost` during a parallel run and passed in the final run with its assertion unchanged. The report of 21 files above inventory from `node tools/check-unsanitized-html.cjs` matches the output at `4be951f6` byte for byte. The baseline remains unchanged.

## 1. 专项回归 · Selected checks

在新工作树按项目开发指南装好客户端依赖和 Hub 的隔离 Python 环境。旧链路依赖来自本机离线缓存。以下为 macOS/Linux 命令，从仓库根目录开始。测试专用目录中临时生成的密钥不能用于部署。

Use a fresh worktree with client dependencies and an isolated Hub Python environment from the project's development guide. Legacy checks used cached dependencies. The commands use a macOS/Linux shell from the repository root. Keep generated test secrets out of deployments.

```sh
set -eu
node tools/build-connector-catalog.cjs --check
(
  cd client || exit 1
  export PYTHONDONTWRITEBYTECODE=1
  node --test tests/mcp-studio-authoring.test.cjs tests/connector-draft.test.cjs tests/connector-chat-service.test.cjs tests/personal-plugin-local-connector.test.cjs tests/connector-continuity.test.cjs tests/connector-write-confirmation.test.cjs tests/personal-connector-oauth.test.cjs
  node --test tests/plugin-grant.test.cjs tests/app-sdk-contract.test.cjs tests/automation-connector-probe.test.cjs tests/plugin-draft-cards.test.cjs tests/personal-connector-runtime.test.cjs tests/app-mcp-transport.test.cjs tests/app-mcp-change.test.cjs tests/app-sdk-types.test.cjs main/agent-runtime/agent-runtime.test.js
  node --test tests/plugin-install-setup.test.cjs tests/plugin-local-archive-install.test.cjs tests/personal-plugin-approval.test.cjs tests/personal-plugin-capability-package.test.cjs
)
(
  cd hub-backend || exit 1
  export AUTH_SECRET="$(.venv/bin/python -B -c 'import secrets; print(secrets.token_hex(32))')"
  export DATABASE_URL="sqlite+aiosqlite:///:memory:"
  export PYTHONDONTWRITEBYTECODE=1
  .venv/bin/python -B -m unittest test_managed_bindings test_managed_discovery test_managed_grant_cleanup test_managed_oauth test_managed_renewal test_managed_resume
  for module in test_connector_storage test_mcp_personal_write test_connector_database_regressions test_connector_database_protocols test_task_mcp_dispatch
  do
    .venv/bin/python -B -m unittest "$module" || exit 1
  done
)
```

**旧版 Electron。** 以下是 macOS 复跑方式，使用独立 HOME、临时目录、合成身份、回环 Hub 和模拟上游。现有管理测试通过实际 IPC 访问本机存储和私有 Runner，密钥环使用内存替身。核对取消不安装、明确确认后导入停用模板、个人读取、禁止 Hub 代调、禁止写入和卸载撤权。仅在临时目录保留测试结果。

**Legacy Electron on macOS.** Use an isolated home, temporary paths, synthetic identities, a loopback Hub and a simulated upstream. The management suite exercises desktop IPC, local storage and the private Runner with an in-memory keychain. Check cancellation, disabled import after confirmation, personal reads, denied Hub delegation and writes, and revocation on removal. Keep evidence in temporary storage.

```sh
(
  set -eu
  cd client
  ev="$(mktemp -d "$PWD/node_modules/connector-qa.XXXXXXXX")"
  mkdir -p "$ev/home" "$ev/tmp"
  env -i PATH="$PATH" HOME="$ev/home" CFFIXED_USER_HOME="$ev/home" TMPDIR="$ev/tmp" \
    LANG=en_US.UTF-8 PYTHONDONTWRITEBYTECODE=1 SODUWORK_TEST_PYTHON="$PWD/../hub-backend/.venv/bin/python" \
    sh -eu -c '
      ev="$1"
      electron="$(node -p "require(\"electron\")")"
      "$electron" e2e/connector-editor.cjs "$ev/editor"
      node e2e/plugin-authoring-intent.mjs "$ev/authoring"
      "$electron" e2e/plugin-mcp-template.cjs "$ev/template"
      "$electron" e2e/connector-directory.cjs "$ev/directory"
      node e2e/created-skill-install.cjs "$ev/skill"
      MCP_E2E_OUTPUT="$ev/management" node e2e/mcp-management.mjs
    ' sh "$ev"
)
```

**已知测试隔离问题。** 初次将后五个模块同进程运行，112 个测试中出现 21 个失败和 135 个错误，含多个子测试。单独诊断发现 `test_mcp_personal_write` 运行后，`skills.bundled_root()` 不再指向原目录，MySQL 定义文件不可见，紧接着运行数据库用例可复现。参见 [`hub-backend/skill_test_support.py:116–126`](../../../../hub-backend/skill_test_support.py#L116-L126)、[`test_mcp_personal_write.py:93–102,847`](../../../../hub-backend/test_mcp_personal_write.py#L93-L102) 的临时替换与清理顺序。依照质量门禁按模块分进程运行全部通过。未修改旧测试。上表仅计成功复跑的用例，初次缺少工作树依赖的启动失败不计入。

**Known test isolation issue.** Running the last five modules together gave 21 failures and 135 errors across 112 tests including subtests. After `test_mcp_personal_write` the bundled root differed from the initial path and the MySQL definition was missing. Following it with database cases reproduced the failure. See the fixture cleanup references above. Running each module in its own process as in the quality gate passed. The legacy tests remain unchanged. Counts use the successful runs after installing missing worktree dependencies.

## 2. 离线检查、跨语言对照与旧草稿 · Offline contract and legacy draft

在仓库根目录用 Node 24 和客户端锁定依赖中的 Ajv 8.20.0 运行[声明检查](../../../../tools/contracts/connector-read/check.cjs)。只读标准输入。使用单独的 Python 3.12 测试环境安装一次参考校验依赖，已有环境可用 `CONNECTOR_CONTRACT_PYTHON` 指定解释器。P0.2 将已锁定的 Ajv 纳入桌面运行依赖，Hub 依赖保持不变。准备依赖后，检查与对照均可断网执行。

Run the [author check](../../../../tools/contracts/connector-read/check.cjs) with Node 24 and Ajv 8.20.0 from the locked client dependency tree. It reads standard input only. Prepare the separate Python 3.12 test environment once, or point `CONNECTOR_CONTRACT_PYTHON` at an equivalent interpreter. P0.2 includes the locked Ajv version in the desktop runtime. Hub dependencies are unchanged. The checks work offline after setup.

```sh
uv venv --python 3.12 .local/connector-read
uv pip install --python .local/connector-read/bin/python 'jsonschema==4.25.1'
```

```sh
node tools/contracts/connector-read/check.cjs < docs/superpowers/plans/connector-platform/ppm.connector.json
node --test tools/contracts/connector-read/check.test.cjs tools/contracts/connector-read/replay.test.cjs
node tools/contracts/connector-read/legacy-editor.e2e.cjs
```

| 阶段 / Stage | 预期与实测 / Expected and observed |
|---|---|
| `parse` | 22 rejections. Require UTF-8 without BOM, at most 1 MiB and 32 container levels. Reject duplicate decoded keys, non-ASCII keys, reserved object properties, unpaired surrogates, fraction or exponent notation and integers outside the safe range |
| `shape` | 35 rejections. Use the two local schemas. Include the trailing newline and Unicode whitespace cases where regular expression engines differ, and duplicate reserved search terms |
| `semantics` | 33 rejections. Cover one capability per tool, private keys, unique incoming links, reachability, matching filter and object checks, GET query coverage, bounds and cardinality |
| `disabled` | 21 accepted vectors including binding variants. Verify identical canonical definition bytes, digests and separate synthetic instance digests where supplied. Zero grants |

[跨语言测试](../../../../tools/contracts/connector-read/check.test.cjs)把相同原始字节交给 Node 和[独立 Python 参考程序](../../../../tools/contracts/connector-read/reference.py)，分别对照预设结果。两端都使用固定在仓库里的 Schema。标识符只允许 ASCII 键，阻止 `__proto__`、`prototype`、`constructor`、`valueOf` 和 `toString` 作为对象键。允许中文用途和术语。对象键排序，数组顺序和字符串码点保持不变。绑定对照逐一变更目标、范围、实例 ID、代次、主体、认证配置、审核、策略和授权。合成目标已预先规范化。Python 仅用于测试，不接收生产配置。

The [cross-language suite](../../../../tools/contracts/connector-read/check.test.cjs) feeds identical bytes to Node and an [independent Python reference](../../../../tools/contracts/connector-read/reference.py). Both use repository schemas and independent expected outcomes. Object keys are ASCII and cannot be `__proto__`, `prototype`, `constructor`, `valueOf` or `toString`. Unicode terms and purposes are allowed. Sort keys and retain array order and Unicode code points. Vary target, scope, instance ID, generation, principal, auth profile, review, policy and grant separately. Targets are already canonical synthetic values. Keep production data out of this test harness.

CLI 只输出静态检查结论。有效声明返回 `valid: true`、`enabled: false`、`AUTH_POLICY_REQUIRED` 和可移植定义摘要。无效声明无摘要。报告用 `/tools/0` 等位置定位问题，避免回显自定义字段或值。检查通过无法证明来源、真实远端 Schema、只读性、敏感文本清理或授权，仍需独立审核。此阶段没有新执行入口，不能比较真实新旧派发计划。

The CLI reports static checks only. A passing declaration returns `valid: true`, `enabled: false`, `AUTH_POLICY_REQUIRED` and a portable definition digest. Failures omit the digest. Paths such as `/tools/0` locate problems without echoing arbitrary names or values. Origin, live schema, read-only behavior, sensitive text and access still require independent review. Live dispatch comparisons await a new execution path.

[新增 Electron 用例](../../../../tools/contracts/connector-read/legacy-editor.e2e.cjs)需要本地 Electron 二进制。先填一份未保存的旧配置，再逐一粘贴四份新声明。旧编辑器报错，预检、探测和保存各零次。改回合法地址后各一次，无旧凭据。使用真实编辑器、隔离配置目录和内存接口替身，阻止渲染器联网。下面另验旧草稿登录提示和静态打包拒绝。

The [new Electron cases](../../../../tools/contracts/connector-read/legacy-editor.e2e.cjs) require an installed local binary. Paste each new declaration over an unsaved legacy configuration. The editor rejects it before preflight, probe or save. A valid replacement then triggers each step exactly once without the old headers. This uses the existing editor in an isolated profile, in-memory APIs and blocked renderer network. The next check covers the existing login hint and refusal to build a static bundle.

```sh
node <<'JS'
const assert = require('node:assert/strict')
const studio = require('./skills/mcp-studio/scripts/mcp-config.cjs')
const { prepare } = require('./client/main/conversation/connector-draft.cjs')
const input = './docs/superpowers/plans/connector-platform/ppm.draft.json'
const doc = require(input)
const { servers, report } = studio.normalize(doc)
assert.equal(report.connectionTested, false)
assert.equal(servers.ppm.enabled, false)
assert.deepEqual(servers.ppm.enabledTools, ['product_list'])
assert.deepEqual(Object.values(servers.ppm.headers), ['', ''])
const output = prepare(Buffer.from(JSON.stringify(doc)))
assert.equal(output.summary.authHint, 'login')
assert.equal(JSON.parse(output.text).mcpServers.ppm.authHint, undefined)
assert.throws(() => studio.bundle(input), /登录/)
console.log('PASS: disabled login draft, static bundle refused')
JS
```

## 3. 桌面宿主装配 · Desktop host composition

先按逆序卸载，再把第二个宿主挂到已有的根 Context，先关闭借用方。基线会误停同级服务。P0.2 反转了该断言，要求同级服务存活到根所有者退出，且只释放一次。另有[桥重建测试](../../../../client/main/agent-runtime/application-context.test.cjs)。本例未加载 DSH。

Dispose in reverse order, then close a second host using a borrowed root before its sibling. At baseline this removed a sibling. P0.2 reverses that assertion. Only the root owner releases the sibling, once. [Bridge recreation](../../../../client/main/agent-runtime/application-context.test.cjs) is tested separately. This example loads no DSH runtime.

```sh
node <<'JS'
const assert = require('node:assert/strict')
const { createCordisHost } = require('./client/main/agent-runtime/cordis-host')
const { AgentRuntimeRegistry } = require('./client/main/agent-runtime/registry')
;(async () => {
  const host = createCordisHost(new AgentRuntimeRegistry())
  const events = []
  const scope = host.context.plugin({
    name: 'connector-fixture', provide: ['fixtureConnector'],
    apply(ctx) {
      ctx.provide('fixtureConnector')
      ctx.set('fixtureConnector', Object.freeze({ describe: () => 'fixture' }))
      ctx.on('dispose', () => { events.push('released') })
    }
  })
  const bridge = host.context.plugin({
    name: 'consumer-fixture', inject: ['fixtureConnector','soduWorkAgentRuntime'],
    apply(ctx) {
      assert.equal(ctx.soduWorkAgentRuntime, host.registry)
      events.push(ctx.fixtureConnector.describe())
      ctx.on('dispose', () => { events.push('detached') })
    }
  })
  assert.deepEqual(events, ['fixture'])
  await bridge.dispose()
  await scope.dispose()
  assert.deepEqual(events, ['fixture','detached','released'])
  assert.equal(host.context.fixtureConnector, undefined)
  assert.equal(host.context.soduWorkAgentRuntime, host.registry)
  await host.dispose()
  const root = new (require('./client/node_modules/@cordisjs/core').Context)()
  let releases = 0
  root.plugin({ name:'app-fixture', provide:['fixtureConnector'], apply(ctx) {
    ctx.provide('fixtureConnector')
    ctx.set('fixtureConnector', {alive:true})
    ctx.on('dispose', () => { releases++ })
  }})
  const borrowed = createCordisHost(new AgentRuntimeRegistry(),root)
  assert.equal(root.fixtureConnector.alive,true)
  await borrowed.dispose()
  assert.equal(root.fixtureConnector.alive,true)
  assert.equal(releases,0)
  await root.stop()
  assert.equal(root.fixtureConnector,undefined)
  assert.equal(releases,1)
  console.log('PASS: reverse disposal, borrowed root preserved, owner released sibling once')
})().catch(err => { console.error(err); process.exitCode = 1 })
JS
```

## 4. Hub 与 PPM 形状的模拟服务 · Hub and a simulated PPM service

用现有 `Discovery`、`ResourceFixture` 的临时数据库、合成设备会话、OIDC 元数据与令牌替身，保留真实 ASGI 鉴权、策略解析、连接保存、签发临时授权、Gateway、MCP 序列化、版本协商与响应解析。恢复夹具原本替换掉的 `list_tools` 和 `call`，仅在 MCP 网络传输边界拦截请求。额外阻止 socket 建连。没有模拟真实 TLS、令牌验签、用户映射或 PPM 内部权限。

The existing `Discovery` and `ResourceFixture` supply an isolated database, device sessions, fake OIDC metadata, token exchange and DNS responses. ASGI authorization, policy parsing, persistence, grant issuance, gateway checks, MCP serialization, negotiation and parsing run through the current implementation. The test restores the real MCP list and call functions and substitutes the HTTP transport. Socket connections are blocked. Live TLS, token verification, user mapping and PPM business authorization remain outside the exercise.

验证组织密钥和用户令牌只在业务调用域组合，UserInfo 仅接收用户令牌。无权用户、仅按名称派发、未批准的 `bug_claim`、多余字段、新增必填项、缺失密钥和策略变更均不得产生额外业务调用。单独轮换合成密钥后只探测目录，再单独更新策略让旧票失效。最后三组 Schema 为按文档构造的假设，未抓取真实 `tools/list`。另复现旧网关返回未投影字段和大结果预览的行为。两项是现有实现的反例，P0 需另验新旧入口均只返回已授权投影或拒绝。

Both credentials must reach resource requests, while UserInfo receives only the user token. A second user, name-only dispatch, an unapproved tool, extra arguments, required-field drift, missing key and changed policy must yield no extra business calls. Probe only the catalog after rotating the synthetic key alone. Then change policy separately to invalidate the ticket. The final schemas are hypotheses. The extra assertions reproduce legacy unprojected fields and preview truncation. P0 must separately test projection or denial through both gateways.

```sh
(
cd hub-backend || exit 1
.venv/bin/python -B - <<'PY'
import io, json, os, secrets, unittest
from pathlib import Path
from unittest.mock import patch
os.environ.update(DATABASE_URL="sqlite+aiosqlite:///:memory:", AUTH_SECRET=secrets.token_hex(32))
from test_managed_discovery import Discovery
from test_managed_bindings import gateway, models, mcp_servers, protocol, verify_claims, mcp_http, managed_bindings
from app.services import connector_model_policy as policy

fixture = Path("../docs/superpowers/plans/connector-platform/ppm.policy.example.json")
listed, invoked = mcp_http.list_tools, mcp_http.call

class Ppm(Discovery):
    async def test_ppm(self):
        data = json.loads(fixture.read_text())
        self.item, = data["bindings"]
        self.issuer = data["authorizationServers"]["company"]
        self.metadata["userinfo_endpoint"] = self.base + "/userinfo"
        self.publish()
        self.assertEqual(managed_bindings.check_deployment(), 1)
        self.assertFalse(await self.providers("bob"))
        get = self.enterContext(patch.object(protocol, "get_json", return_value={"sub": "subject-7"}))
        status = await self.callback(await self.begin(), self.base)
        self.assertEqual(status["state"], "connected")
        bearer = "Bearer " + self.exchange.return_value["access_token"]
        get.assert_awaited_once_with(self.metadata["userinfo_endpoint"], {"Authorization": bearer})

        rpc = []
        schema = {"type": "object", "properties": {}}
        product = {"name": "product_list", "inputSchema": schema, "annotations": {"readOnlyHint": True}}
        def reply(req, timeout):
            self.assertEqual(req.full_url, self.item["url"])
            headers = {k.lower(): v for k, v in req.header_items()}
            self.assertTrue(headers["authorization"] == bearer)
            self.assertTrue(headers["x-mcp-key"] == self.key.read_text().strip())
            msg = json.loads(req.data)
            method = msg["method"]
            rpc.append(method)
            if method == "initialize":
                result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                          "serverInfo": {"name": "fixture", "version": "1"}}
            else:
                self.assertEqual(headers["mcp-protocol-version"], "2025-06-18")
                if method == "notifications/initialized":
                    response = io.BytesIO()
                    response.status = 202
                    return response
                if method == "tools/list":
                    result = {"tools": [product, {"name": "bug_claim", "inputSchema": schema}]}
                else:
                    self.assertEqual(method, "tools/call")
                    self.assertEqual(msg["params"], {"name": "product_list", "arguments": {}})
                    result = {"content": [{"type": "text", "text": '{"products":[{"id":71,"name":"Example","members":[{"name":"FixtureMember"}],"owners":[{"name":"FixtureOwner"}],"status":"ACTIVE","unresolvedBugCount":2}]}'}]}
            response = io.BytesIO(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}).encode())
            response.status, response.headers = 200, {"Content-Type": "application/json"}
            return response

        self.enterContext(patch.object(mcp_http, "list_tools", listed))
        self.enterContext(patch.object(mcp_http, "call", invoked))
        opener = self.enterContext(patch.object(mcp_http, "_opener"))
        opener.return_value.open.side_effect = reply
        item = {"id": "one", "name": "one", "oauth": status["oauth"], "templateKey": "managed:demo",
                "url": self.item["url"], "approvedTarget": self.item["url"], "type": "http",
                "enabled": True, "approved": True, "enabledTools": ["product_list"]}
        for route, body in [("preflight", item), ("probe", item), ("upsert", {"server": item})]:
            r = await self.req("POST", "/mcp-servers/" + route, "alice", json=body)
            self.assertEqual(r.status_code, 200, route)
            if route == "probe":
                self.assertTrue(r.json()["ok"])
        rows = (await self.req("GET", "/mcp-servers?conversation=true", "alice")).json()["personal"]
        row, = [r for r in rows if r["id"] == "one"]
        self.assertFalse(row["headers"])
        body = {"pluginIds": [], "personalMcpServers": ["one"], "conversationId": "fixture-chat",
                "connectorSelection": {"kind": "personal", "name": "one", "id": "one",
                                       "mode": "read", "revision": row["readRevision"]}}
        r = await self.req("POST", "/plugins/conversation-grant", "alice", json=body)
        self.assertEqual(r.status_code, 200)
        claims = verify_claims(r.json()["mcpGrant"]["ticket"], token_type="plugin-mcp")
        async with self.sessions() as session:
            device = await session.get(models.Client, "device-alice")
            with self.assertRaises(ValueError):
                await mcp_servers.runtime_for_dispatch(session, ["one"], client=device, materialize=False)
            view = await gateway.list_tools(session, device, claims, "one")
            self.assertEqual([t["name"] for t in view["tools"]], ["product_list"])
        result = await self.call(claims, name="product_list")
        self.assertEqual(result["result"]["products"][0]["id"], 71)
        fields = set(result["result"]["products"][0])
        # Negative baseline only. Replace with positive projection checks when the new path ships.
        approved = {"name", "status", "unresolvedBugCount"}
        self.assertEqual(fields - approved, {"id", "members", "owners"})
        big = {"products":[{"id":71, "members":[{"name":"FixtureMember"}] * 1000, "name":"Example"}]}
        capped = gateway._bounded_result(policy.check_output({},big),1000)
        self.assertIn("FixtureMember", capped["preview"])
        self.assertNotIn("Example", capped["preview"])
        print("OBSERVED: legacy gateway lacks the proposed field projection")
        with self.assertRaises(ValueError):
            await self.call(claims, name="bug_claim")
        with self.assertRaises(ValueError):
            await self.call(claims, name="product_list", owner="someone")
        schema.update(properties={"extra": {"type": "string"}}, required=["extra"])
        with self.assertRaises(ValueError):
            await self.call(claims, name="product_list")
        schema.clear()
        schema.update(type="object", properties={})
        self.key.unlink()
        with self.assertRaises(ValueError):
            await self.call(claims, name="product_list")
        self.key.write_text(secrets.token_hex(24))
        # Rotate the synthetic key alone. The transport assertion checks the current mount.
        before = rpc.count("tools/list")
        probe = await self.req("POST", "/mcp-servers/probe", "alice", json=item)
        self.assertEqual(probe.status_code, 200)
        self.assertTrue(probe.json()["ok"])
        self.assertEqual(rpc.count("tools/list"), before + 1)
        self.assertEqual(rpc.count("tools/call"), 1)
        # Change only the policy revision for the stale ticket case.
        self.item["version"] += 1
        self.publish()
        with self.assertRaises(ValueError):
            await self.call(claims, name="product_list")
        self.assertTrue(all(x.args[1] == {"Authorization": bearer} for x in get.await_args_list))
        self.assertEqual(rpc.count("tools/call"), 1)
        self.assertGreaterEqual(rpc.count("tools/list"), 2)
        self.assertEqual(rpc.count("initialize"), rpc.count("notifications/initialized"))
        print("PASS: Hub managed read and denials", rpc)

        cases = [("product_list", {}, True, True),
                 ("bug_list", {"productId": {"type": "number"}}, True, False),
                 ("bug_detail", {"bug": {"anyOf": [{"type": "number"}, {"type": "string"}]}}, False, False)]
        for name, props, static, oauth in cases:
            tool = dict(product, name=name, inputSchema={"type":"object","properties":props,"required":list(props)})
            spec = {"enabledTools":[name]}
            self.assertEqual(bool(policy.project_read_input(tool, spec, [])), static)
            self.assertEqual(bool(policy.project_read(tool, spec, [])), oauth)
        print("PASS: current local schema projections")

with patch("socket.socket.connect", side_effect=AssertionError("Network forbidden")):
    run = unittest.TextTestRunner().run(unittest.TestSuite([Ppm("test_ppm")]))
    raise SystemExit(int(not run.wasSuccessful()))
PY
)
```


## 5. Agent 调用契约回放 · Agent contract replay

[合成用例](agent-read.examples.json)覆盖[单工具](ppm.product-only.connector.json)、[三工具](ppm.connector.json)与[新增待办](ppm.extended.connector.json)。每个版本独立创建测试宿主，四工具版在同一授权内复用产品引用。检查中文词条的最小召回、枚举编码、关联传参、响应一致性、投影、缓存与拒绝后派发次数。对在途撤权与错响应，已派发的那一次请求必须记账，之后不得生成新引用或派发后续请求。

脚本只模拟本例的字段类型、静态作用域和来回消息。上下文状态由测试提供，短 ID 只在独立回放中使用。生产引用必须由宿主随机生成并绑定完整作用域。输入步骤已给定，零交互是验收目标。真实授权、意图判定、用户界面和真实模型均未运行。[宿主验收](host-boundaries.zh-CN.md)另用原始中文目标测试，不向 Agent 提供测试预期、原始响应、步骤或预填参数。Pi 自主调用的结果见上方 P1.3，DSH 正向验收归入 P2。

Replay [synthetic inputs](agent-read.examples.json) against independent one-, three- and four-tool fixtures. Reuse a product reference only within the new four-tool grant. Check minimal Chinese term matches, enum encoding, links, response consistency, projection, cache and dispatch counts. Count an already dispatched request on late revocation or mismatch. Publish no new references or follow-up calls.

This script models fixture types, static contexts and messages only. Short deterministic IDs belong to a single replay. Production needs unpredictable, fully scoped references. The steps are scripted. Zero interaction is a target. Real authorization, intent detection, UI and model behavior remain untested. Separate [blind host tests](host-boundaries.md) use the original request without expectations, raw responses, preselected steps or arguments. See P1.3 above for the autonomous Pi trial. Successful DSH calls belong to P2.

[可执行回放](../../../../tools/contracts/connector-read/replay.test.cjs)还验证通道与调用方、撤销、重排、空结果和请求发出后篡改原始筛选。按第 2 节运行或单独执行下列命令。

The [executable replay](../../../../tools/contracts/connector-read/replay.test.cjs) also tests channel and caller restrictions, revocation, reordering, empty pages and mutation of the original filter after dispatch. Run it with section 2 or on its own.

```sh
node --test tools/contracts/connector-read/replay.test.cjs
```

## 6. 现代 MCP 报文 · Modern MCP messages

[HTTP 样例](mcp-http.examples.json)覆盖发现、工具清单与一次合成订单读取。独立于线上报文的 `reviewedMirrors` 和 `encodingVectors` 分别模拟字段批准记录和编码预期。先验证注解再让严格模式 Ajv 识别该关键词。嵌套与缺值样例仅检查传输规则。`null` 不发镜像头，不能据此通过非空入参校验。这是有限的离线断言，未执行产品传输、授权或代理。真实驱动仍须通过[兼容矩阵](mcp-compat.zh-CN.md)。

The [HTTP fixture](mcp-http.examples.json) exercises discovery, listing and one synthetic order read. Separate test data in `reviewedMirrors` and `encodingVectors` models field approvals and expected encodings outside the wire messages. Check annotations independently before registering the keyword with strict Ajv. Nested and omitted values exercise transport rules only. A null omits the header and still fails a non-nullable input schema. These bounded offline assertions do not execute production transport, authorization or proxies. The driver still needs the [compatibility matrix](mcp-compat.md).

```sh
node <<'JS'
const assert = require('node:assert/strict')
const Ajv = require('./client/node_modules/ajv/dist/2020').default
const {protocolVersion, exchanges, reviewedMirrors, encodingVectors} =
  require('./docs/superpowers/plans/connector-platform/mcp-http.examples.json')
const [discovery, catalog, call] = exchanges
const tool = catalog.response.result.tools[0]
assert.equal(protocolVersion, '2026-07-28')
assert.deepEqual(exchanges.map(e => e.request.method), ['server/discover', 'tools/list', 'tools/call'])

// Walk these small synthetic schemas. Only properties chains can carry a mirror.
function inspect(schema) {
  const paths = [], names = new Set()
  function visit(node, path) {
    if (!node || typeof node !== 'object') return
    if (Object.hasOwn(node, 'x-mcp-header')) {
      const suffix = node['x-mcp-header']
      assert.ok(path?.length && ['string', 'boolean', 'integer'].includes(node.type))
      assert.ok(typeof suffix === 'string' && suffix.length && !/[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(suffix))
      assert.ok(!names.has(suffix.toLowerCase()))
      names.add(suffix.toLowerCase())
      paths.push({path, type: node.type, suffix})
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' && path && node.type === 'object') {
        for (const [name, child] of Object.entries(value)) visit(child, [...path, name])
      } else visit(value, null)
    }
  }
  visit(schema, [])
  return paths
}

function encode(value) {
  if (value == null) return null
  if (typeof value === 'number') assert.ok(Number.isSafeInteger(value))
  const s = String(value)
  if (/[^\x20-\x7e]|^\s|\s$/.test(s) || (s.startsWith('=?base64?') && s.endsWith('?=')))
    return '=?base64?' + Buffer.from(s, 'utf8').toString('base64') + '?='
  return s
}
function mirrors(schema, args, approved) {
  const paths = inspect(schema)
  const index = entries => new Map(entries.map(entry => [entry.suffix.toLowerCase(), entry]))
  assert.deepEqual(index(paths), index(approved))
  const headers = {}
  for (const {path, type, suffix} of paths) {
    const value = path.reduce((obj, key) =>
      obj != null && Object.hasOwn(obj, key) ? obj[key] : undefined, args)
    if (value == null) continue
    assert.ok(type === 'integer' ? Number.isSafeInteger(value) : typeof value === type)
    headers['mcp-param-' + suffix.toLowerCase()] = encode(value)
  }
  return headers
}

function check(e) {
  const {request: q, response: r, headers} = e
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  assert.equal(Object.keys(h).length, Object.keys(headers).length)
  assert.equal(e.httpMethod, 'POST')
  assert.equal(e.responseStatus, 200)
  assert.equal(h['content-type'], 'application/json')
  assert.ok(h.accept.includes('application/json') && h.accept.includes('text/event-stream'))
  assert.equal(q.jsonrpc, '2.0')
  assert.equal(r.jsonrpc, '2.0')
  assert.equal(r.id, q.id)
  assert.equal(r.result.resultType, 'complete')
  assert.equal(h['mcp-method'], q.method)
  assert.equal(h['mcp-protocol-version'], protocolVersion)
  assert.equal(q.params._meta['io.modelcontextprotocol/protocolVersion'], protocolVersion)
  assert.deepEqual(q.params._meta['io.modelcontextprotocol/clientCapabilities'], {})
  assert.ok(!Object.hasOwn(h, 'mcp-session-id'))
  const actual = Object.fromEntries(Object.entries(h).filter(([k]) => k.startsWith('mcp-param-')))
  if (q.method === 'tools/call') {
    assert.equal(h['mcp-name'], encode(q.params.name))
    assert.equal(tool.name, q.params.name)
    assert.deepEqual(actual, mirrors(tool.inputSchema, q.params.arguments, reviewedMirrors))
  } else {
    assert.deepEqual(actual, {})
    assert.equal(r.result.cacheScope, 'private')
    assert.equal(r.result.ttlMs, 0)
  }
}
exchanges.forEach(check)
assert.ok(discovery.response.result.supportedVersions.includes(protocolVersion))
assert.ok(discovery.response.result.capabilities.tools)
const ajv = new Ajv({strict: true}).addKeyword({keyword: 'x-mcp-header', schemaType: 'string'})
assert.ok(ajv.compile(tool.inputSchema)(call.request.params.arguments))
assert.ok(ajv.compile(tool.outputSchema)(call.response.result.structuredContent))
assert.deepEqual(JSON.parse(call.response.result.content[0].text), call.response.result.structuredContent)
assert.equal(call.response.result.isError, false)

for (const {value, expected} of encodingVectors) assert.equal(encode(value), expected)
const nested = {type: 'object', properties: {filter: {type: 'object', properties: {
  active: {type: 'boolean', 'x-mcp-header': 'Active'}
}}}}
const reviewed = [{path: ['filter', 'active'], type: 'boolean', suffix: 'Active'}]
assert.deepEqual(mirrors(nested, {active:true, filter:{active:false}}, reviewed), {'mcp-param-active':'false'})
assert.deepEqual(mirrors(nested, {active:true}, reviewed), {})
assert.deepEqual(mirrors(nested, {filter:{active:null}}, reviewed), {})

const invalidCalls = [
  x => x.headers['Mcp-Name'] = 'other',
  x => x.headers['MCP-Protocol-Version'] = '2025-11-25',
  x => x.response.result.resultType = 'input_required',
  x => x.response.id = 99,
  x => delete x.headers['Mcp-Param-Limit'],
  x => x.headers['Mcp-Param-Region'] = 'west',
  x => x.headers['mcp-param-limit'] = '1',
  x => x.headers['Mcp-Param-Other'] = '1',
  x => x.request.params.arguments.limit = 2 ** 53
]
for (const mutate of invalidCalls) {
  const sample = structuredClone(call)
  mutate(sample)
  assert.throws(() => check(sample), assert.AssertionError)
}
const invalidSchemas = [
  s => s.properties.limit['x-mcp-header'] = '',
  s => s.properties.limit['x-mcp-header'] = 'Bad\nName',
  s => s.properties.limit['x-mcp-header'] = 'rEGion',
  s => s.properties.limit.type = 'number',
  s => s['x-mcp-header'] = 'Root',
  s => s.properties.other = {type:'array', items:{type:'string','x-mcp-header':'Item'}},
  s => s.allOf = [{properties:{tag:{type:'string','x-mcp-header':'Tag'}}}]
]
for (const mutate of invalidSchemas) {
  const schema = structuredClone(tool.inputSchema)
  mutate(schema)
  assert.throws(() => inspect(schema), assert.AssertionError)
}
assert.throws(() => mirrors(tool.inputSchema, call.request.params.arguments, reviewedMirrors.slice(0,1)), assert.AssertionError)
console.log('PASS: modern HTTP', exchanges.length, 'exchanges,', encodingVectors.length,
  'encodings, 3 path checks,', invalidCalls.length + invalidSchemas.length + 1, 'negative cases')
JS
```
