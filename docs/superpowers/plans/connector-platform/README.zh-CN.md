# 面向 Agent 的 SoduWork 连接器架构与重构方案

使用[候选包构建命令](../../../../tools/connector-delivery/README.zh-CN.md)一起验证作者工具和直连 SDK。应用可调用 `describeConnection(driver)` 获取数据库字段定义，调用 `validateConfig(driver, env)` 在本机检查缺项和格式。只向用户补问缺失项或出错项，凭据由本机直接接收。不要向模型传递配置值。实际连接成功与否仍由目标系统决定。

在 SQLite、MySQL 或 PostgreSQL 事务内，若工具声明的执行方式包含 `transaction`，调用方可用 `tx.call("query_sql", args)` 查看本次未提交的变更。查询失败后事务终止，不能继续提交。事务内的 PostgreSQL 查询暂不支持启用行级安全策略的表。

**本轮交付**包括[统一直连开发包](../../../../tools/connector-sdk/README.zh-CN.md)、[REST 与 HTTP MCP 直连](../../../../tools/connector-network-runtime/README.zh-CN.md)、[逐项验收顺序](builtin-governance.md)和[兼容性验证](verification.md)。可移植声明继续使用 `v1alpha1`。历史里程碑中的冻结、只读和审批说明限于所列的宿主及声明版本。

**独立部署的即用服务端和可信插件可直连数据库连接器。** [直连 SDK 0.5.0](../../../../tools/connector-runtime/README.zh-CN.md) 只接收连接配置。调用方负责业务授权、确认和提交，数据库账号或文件系统决定目标访问权限。工具清单列出驱动支持的全部能力，执行时仍可能因账号权限不足而被拒绝。从 0.1.x 升级前，先将原有限制移至调用方或数据库账号。

SQLite、PostgreSQL 和 MySQL 的事务由调用方决定。自 0.3.0 起，调用方须选择 `begin()` 后显式提交或回滚，或用 `autocommit(change)` 单独提交一次变更。旧版直接调用 `db.call("database_change", change)` 会被拒绝。SoduWork 对已批准的操作仍逐项提交。

下文的 Hub 和桌面流程适用于 SoduWork 托管的调用。宿主适配层沿用已保存的访问限制，并在 Agent 每次写入前请求确认。

**简体中文** · [English](README.md) · [MCP 兼容方案](mcp-compat.zh-CN.md) · [PPM 接入与验收](ppm.zh-CN.md) · [离线复现](verification.md) · [宿主与审核](host-boundaries.zh-CN.md) · [REST 示例](rest.zh-CN.md) · [第三方工具包](authoring.zh-CN.md)

**首要验收标准**是接入陌生系统时，已有协议和认证只需新增声明，全新协议由受信驱动补齐。快速配置负责生成，宿主负责校验、私密配置与授权，Agent 按需发现并调用。个人连接保留本机路径，换底座不重写连接器。新增同协议系统不应要求修改通用会话、桌面核心、Hub 核心或 Runner。

**[统一产品模型](product-model.zh-CN.md)** 定义连接器、工具、连接配置、连接实例和连接引用。目录提供按提供者筛选、按业务领域搜索、身份与版本提示、可分享引用的生成和校验。目录标签不改变执行权限，个人连接与凭据留在原执行域。

> **P1.9 增加[内置连接器质量分级](quality.zh-CN.md)。** 保留 P1.7 冻结基线和 P1.8 [六项只读试验](builtins.zh-CN.md)。[59 项清单](builtin-inventory.md)中的业务状态与账号授权分开。仅限离线内测，读取默认关闭。参见[验收清单](acceptance.zh-CN.md)和[验证记录](verification.md)。

- [Hub 审核与发布](hub-review.zh-CN.md)覆盖受管只读 MCP 和合成网页适配的单级审核、版本变化和紧急撤销。网页上架只更新目录。
- [网页连接器设计](browser-access.zh-CN.md)涵盖 [P0 本机回放](../../../../tools/contracts/browser-access/README.zh-CN.md)和 [P1.6 桌面试点](../../../../tools/contracts/browser-access/security.zh-CN.md)。试点仅限源码运行，默认关闭。普通 Pi 对话可在本轮读取用户批准的合成 PPM 缺陷表（`#webppm`）或 ERP 采购网格（`#weberp`）汇总。另行验证了扩展拒绝读取 PPM 登录网址。真实站点登录后的读取仍待验收。
- **本期覆盖**[声明检查](../../../../tools/contracts/connector-read/check.cjs)、停用安装、[本机和受管授权、关联读取、升级与回退](bindings.zh-CN.md)。本机 REST 和 MCP 已分别验证四类调用方。受管 PPM 仅限普通 Pi 对话，仍需组织凭据和个人授权。
- **第三方交付**可用[离线工具包](authoring.zh-CN.md)把完整脱敏目录和显式关联计划生成为受管多工具草稿，再交给管理员核对各项 Schema 摘要。桌面快速配置可按显式计划生成一份含多个独立读取的个人密钥声明。本机策略仍逐项批准，一次仅开放一个工具。仅有网页说明时仍需补齐目录或手写声明。外部人员和真实租户验证仍待完成。
- **公开发布前仍需验证**真实 PPM 和 Google 登录、完整工具目录、正式签名与公证、系统密钥库和其他目标平台原生安装。DSH 实际调用留到 P2 验收。

**协议仍为 `soduwork.connector/v1alpha1` 草案。** 本次固定内部验证范围。独立接入通过后再评估稳定版。早期 `v1` 和 `output.next` 不作自动兼容映射。

## 1. 这次交付的产品承诺

**连接器的直接使用者是 Agent 和经授权的程序。** 人提出业务目标、决定授权范围、处理歧义并确认写入。已有唯一绑定且授权有效时，Agent 应能独立找到合适的工具，验证参数，完成多步读取，并将业务结论交给用户。使用过程中无需打开连接器管理页，也无需挑工具、抄 ID 或转交令牌。

例如，用户只说“查看第二个产品处于开放或处理中状态的缺陷，再打开第一条”。Agent 按已审核的用途发现产品和缺陷工具，宿主把上一步的对象引用解析成真实键，保留过滤条件。目标不明确才要求澄清。验收时锁定构建产物，要求第三方仅交付一份声明即可增加已有协议和授权能力覆盖的服务。厂商维护业务语义，平台维护可信执行和授权边界。 新增待办时，同一个产品引用还应能支持另一路经授权的读取。

| 决策 | 本期 P0 + P1 的范围与验收目标 | 下个大版本 P2，结合 DSH + Cordis |
|---|---|---|
| 机器接口 | P0 交付首轮发现入口、工具描述、受控调用、执行端字段过滤、结果引用和可判定错误。P1 贯通多轮业务关系及四入口 | DSH 原生注册、子 Agent 范围隔离、长任务恢复 |
| MCP | P0 兼容 2026-07-28 核心工具和既有握手版本。P1 增加客户端 ID 元数据文档支持 | 订阅、复杂交互和异步扩展按需开放 |
| 作者交付 | 公开声明规范、样例、离线校验、兼容性报告、私有导入和逐版本替换。快速配置与手写包走同一入口 | 开发者门户、远程分发、生态审核、签名撤回、独立可执行驱动 SDK 和沙箱 |
| 个人体验 | 保留旧草稿和「检查并安装」。同一插件多账号、多实例。默认本机加密，受管服务清楚标出由 Hub 执行 | 跨设备安装与授权治理、企业批量分发。个人密钥仍不自动同步 |
| 扩展范围 | 远程 HTTP MCP、可由现有编译器覆盖的 REST/OpenAPI 只读子集、内置数据库实例模板。新声明无任意代码 | 受审可执行扩展、其他协议、受控第三方写入、事件、附件和复杂业务编排 |
| 能力使用 | 本机新声明在普通对话、个人插件、已安装技能、即用页面四入口只读。受管 PPM 仅普通对话只读，其他入口必须拒绝 | 受管多入口单独授权、隔离多个调用方、任务与自动化专用主体、跨连接器流转 |
| Agent 与宿主 | 复用桌面 Cordis 装配受信服务。Pi 执行读取。Runner 命中新读取时在派发前返回 `UNSUPPORTED` | 统一全产品生命周期，DSH 原生 bundle、工具注册和作用域。继续支持 Pi 与其他 ACP 底座 |
| 兼容与写入 | 维护 59 项内置定义和 221 项工具，宿主保留既有审批及账号范围。新只读声明不开放写入。直连 SDK 由应用控制事务 | 逐类迁移存量特例，按驱动评估批量操作和扩展写后核验。对外 MCP Server / Open API 单独立项 |

**三个独立样本。** 受管 PPM 按 2025-06-18 验证旧协议、双凭据与跨轮引用。合成 MCP 2026-07-28 服务验证逐请求元数据、结构化输出和协议选择。[未登记 ERP](rest.zh-CN.md) 验证 REST/OpenAPI 路径。后两个样本均用本机绑定跑四入口，不能据此放开受管 PPM。

本次不要求开发者依赖 Cordis、安装 DSH、理解 Hub 数据库或为每种 Agent 发布一份插件。新协议、特殊签名、身份交换、无法安全投影的 Schema 进入“缺少能力”报告，给出缺失能力 ID、影响工具和升级范围。扩展可执行代码仍须平台审核和交付。

## 2. 源码给出的约束

下表保留从 `237a8e80` 到 `4be951f6` 的历史源码定位。P1.4 在 `1da80180` 复查主线增量，最新装配见[宿主边界](host-boundaries.zh-CN.md)。`node tools/build-connector-catalog.cjs --check` 返回 59 个定义、221 个工具，其中包含需单独授权的 SQLite、MySQL 和 PostgreSQL 查询。

| 环节 | 已有实现和证据 | 重构动作 |
|---|---|---|
| 桌面运行时 | [`client/package.json:48,131–132`](../../../../client/package.json#L48) 已依赖并打包 `@cordisjs/core@3.18.1`。[`client/main/agent-runtime/cordis-host.js:7–72`](../../../../client/main/agent-runtime/cordis-host.js#L7-L72) 提供注册与释放，[`pi-session-bridge.js:54–66,1234`](../../../../client/main/agent-runtime/pi-session-bridge.js#L54-L66) 在桥内装配 Pi 和 Runner | 复用已有 Context 挂可信连接器服务和 Agent 适配器。服务寿命与单轮、单个 Agent 区分。无新增常驻进程 |
| 快速配置 | [`client/main/mcp-studio-plugin.js:3–25`](../../../../client/main/mcp-studio-plugin.js#L3-L25)、[`skills/mcp-studio/scripts/mcp-config.cjs:9–89`](../../../../skills/mcp-studio/scripts/mcp-config.cjs#L9-L89) 生成停用草稿。`bundle` 明确拒绝登录型 HTTP 模板。[`client/main/conversation/connector-draft.cjs:24–55`](../../../../client/main/conversation/connector-draft.cjs#L24-L55) 把 `authHint` 移到摘要，正文仍有地址 | 新增可移植的“需要用户登录”声明，实际目标与签发方由可信实例解析。保留原禁止静态打包登录信息的规则 |
| 安装与格式 | [`client/main/personal-plugins.js:579–593`](../../../../client/main/personal-plugins.js#L579-L593) 复核已装版本和资源摘要。[`client/main/personal-plugin-schema.cjs:290–305,348–358`](../../../../client/main/personal-plugin-schema.cjs#L290-L305)、[`hub-backend/app/services/plugin_manifest.py:64–79`](../../../../hub-backend/app/services/plugin_manifest.py#L64-L79) 仅保留已知字段 | 复用预检、确认、安装、版本校验和导出。新增显式格式分派，避免新权限字段被旧解析器忽略 |
| 内置可信度 | [`hub-backend/app/services/connector_catalog.py:192–229`](../../../../hub-backend/app/services/connector_catalog.py#L192-L229) 将随包定义标为 reviewed。[`skills/mcp-tools/connectors/api-definition.cjs:25–51,134–140`](../../../../skills/mcp-tools/connectors/api-definition.cjs#L25-L51) 推导部分 GET/HEAD | 内置、第三方、用户生成来源分区。新清单只能申请能力。请求方法和远端注解都不能独立证明无副作用 |
| 本机执行 | [`client/main/platform-connections/runtime.cjs:92–108`](../../../../client/main/platform-connections/runtime.cjs#L92-L108)、[`personal-connectors/vault.cjs:20–86`](../../../../client/main/personal-connectors/vault.cjs#L20-L86)、[`runner.cjs:6–52`](../../../../client/main/personal-connectors/runner.cjs#L6-L52) 已有设备范围、密库和私有管道。[`hub-backend/app/services/personal_connector.py:41–52,73–111`](../../../../hub-backend/app/services/personal_connector.py#L41-L52) 保存时生成新修订并投影工具 | 保留本机授权与执行。Runner 增加版本能力协商与受限参数复核。新绑定保留旧修订检查 |
| 受管执行 | [`hub-backend/app/services/managed_grants.py:36–65,147–168`](../../../../hub-backend/app/services/managed_grants.py#L36-L65) 已能组合组织头和用户令牌。[`managed_execution.py:33–38,79–110,169–230`](../../../../hub-backend/app/services/managed_execution.py#L33-L38) 复查实例和目录。[`mcp_servers.py:717–774`](../../../../hub-backend/app/services/mcp_servers.py#L717-L774)、[`plugin_mcp_gateway.py:310–318`](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L310-L318) 排除混合调用 | 沿用现有 Hub 策略和用户授权。补充受限类型与精确校验，禁止借普通会话票据执行插件或后台任务 |
| 通用会话 | [`client/main/conversation/connector-intent.cjs:51–144`](../../../../client/main/conversation/connector-intent.cjs#L51-L144)、[`connector-routing.cjs:73–161`](../../../../client/main/conversation/connector-routing.cjs#L73-L161)、[`connector-results.cjs:124–230`](../../../../client/main/conversation/connector-results.cjs#L124-L230)、[`connector-write.cjs:9–73`](../../../../client/main/conversation/connector-write.cjs#L9-L73)、[`connector-sql-preview.cjs:59–133`](../../../../client/main/conversation/connector-sql-preview.cjs#L59-L133) 含服务名、邮件线程、Mongo 和 SQL 方言 | 新路径按声明检索与结果关系调用。旧特例下沉到对应适配器，等价测试后逐项移除。禁止新增 PPM 名称和工具名分支 |
| MCP 传输 | [Hub HTTP](../../../../hub-backend/app/services/mcp_http.py#L29-L30) 与 [Node 桥](../../../../skills/mcp-tools/scripts/mcp.mjs#L235-L241) 的存量路径保留初始化握手。[个人授权桥](../../../../client/main/personal-connectors/lease.cjs#L39-L42) 与 [Runner 授权桥](../../../../hub-backend/app/services/runner_mcp_lease.py#L56-L63) 的协议版本不同 | 对外驱动按传输选择版本，内部桥独立演进。见 [MCP 兼容方案](mcp-compat.zh-CN.md) |
| 驱动 | [`hub-backend/app/services/connector_database_drivers.py:60–86,116–143`](../../../../hub-backend/app/services/connector_database_drivers.py#L60-L86) 有可信注册、活跃计数、卸载保护。[`skills/mcp-tools/connectors/runtime.cjs:42–77`](../../../../skills/mcp-tools/connectors/runtime.cjs#L42-L77) 分派 REST 和特例 | 扩展共用能力描述和测试向量，保留原 Python 数据库、Node REST、Hub MCP 实现。撤销后拒绝回退其他执行路径 |

## 3. 架构和依赖方向

`Connector Host` 是下图中现有可信模块共同提供的逻辑接口。安装器和即用在没有 Agent 会话时也应可用。创建服务的所有权放到桌面应用装配点，将同一受限接口注入现有 Runtime 桥，避免让关闭某个 Agent 会话销毁全局目录。先验证桥销毁与进程退出是不同事件，再调整 Context 的所有权。 根 Context 仅由应用关闭。桥仅释放自己的插件作用域。先关桥、再建桥时安装器、即用和其他会话须继续工作。见[宿主边界](host-boundaries.zh-CN.md)。

```mermaid
flowchart TB
  subgraph Sources["作者和用户"]
    A["第三方声明 / 快速配置 / 内置兼容转换"]
    B["安装预检 · 版本固定 · 依赖检查"]
    A --> B
  end
  subgraph Consumers["机器调用"]
    Chat["Agent · 对话 / 插件 / 技能"] --> Adapt["Pi / 现有 Runner 桥 / 后续 DSH bundle"]
    App["已授权的即用程序"] --> Page["来源和版本绑定的页面接口"]
  end
  B --> Def["只读定义目录"]
  Adapt --> Discover["宿主筛选已审核的可见能力"]
  Discover --> Invoke["search · describe · call · result"]
  Owner["人 · 授权、澄清与确认写入"] -.-> Gate["宿主授权与审批"]
  Gate -.-> Invoke
  Page --> Invoke
  Def --> Invoke
  Invoke -->|本机| Local["桌面密库 + 私有 Runner"]
  Invoke -->|受管| Hub["Hub 策略 + 授权存储 + Broker"]
  Local --> Driver["经审核的协议实现与认证适配"]
  Hub --> Driver
  Driver --> Systems["数据库 / REST / MCP 服务"]
```

图中的驱动框表示统一接口。执行代码和凭据都留在选定的信任域。本机路径由主进程和受控子进程完成，受管路径由 Hub 在执行点复核并发送请求。不给 Agent、即用、工具脚本或自定义插件提供密库句柄、通用网络代理或任意命令。Hub 管理端继续维护政策、审核、可见性和撤销，个人目录与重命名不新增 Hub 往返。企业策略要求在线、过期或无法核实时拒绝调用。

| 谁依赖谁 | 稳定契约 | 只在实现内部变化 |
|---|---|---|
| 快速配置、第三方作者 → 安装器 | 版本化数据声明、配置需求、工具 Schema、受限结果关系、错误报告 | 提取模型、OpenAPI 解析器、包管理 UI |
| 对话、插件、技能、即用 → 连接器服务 | 可信调用上下文、能力槽位、允许工具、结果投影与错误码 | IPC、Pi 原生工具、MCP 桥、DSH 工具注册 |
| 连接器服务 → 受信执行端 | 驱动 ID 和协议版本、参数、授权引用、资源修订、操作回执 | Node 模块、Python 驱动、池和临时进程 |
| 执行端 → 认证和策略 | 绑定的目标、主体、用途、过期与撤销 | 本机密库、Hub 挂载、OAuth 续期、签名算法 |

**避免重复建设。** 直接把所有定义做成 DSH 插件会迫使其他 Agent 携带同一宿主。新建独立 Cordis 守护进程会多出生命周期和本机通信边界。全量 MCP 化会重复包装本机数据库执行与写入确认。本期选择现有装配与执行链渐进演进，MCP 同时用于外部服务和需要它的底座桥接。本机进程内调用保留直接路径。

## 4. 对外契约的最小集合

### 4.1 作者和安装器

建议首版用 `connector.json` 表达纯数据。支持单文件导入，导入后由现有安装器管理不可变版本，插件导出再附带公开资源。独立识别 `kind + apiVersion`，显式增加导入器、预检、归一化、摘要和导出往返测试。不得把新类型扮成旧 `template: connector` 让旧端按名称执行。无法安全识别新版本的客户端拒绝安装，旧模板继续按原路径使用。

- [PPM 声明](ppm.connector.json) 和 [MCP 只读结构 Schema](../../../../client/main/connector-platform/mcp-read.schema.json) 描述候选协议的一个子集。`id` 是作者声明的逻辑名，归属由来源和安装校验确认。`driver` 只引用已注册协议。`authNeeds` 是必要条件的交集，不能决定凭据来源。`capabilities` 将槽位需求对应到指定工具集合。`purpose` 是必填的候选用途说明，必须经宿主审核后才可用于检索。未声明或悬空的映射拒绝绑定。`access` 申请只读。`output` 仅允许受限字段类型与投影、对象键、关联和一致性检查。
- 校验分三步。① 限制大小、深度、重复键及未知字段，禁脚本、可执行表达式、外部引用和危险属性。② 检查同名工具、能力组合、键类型、关系目标、输出敏感字段、版本与驱动。③ 在受信端对照用户已批准的服务、远端实际 Schema、工具风险和字段授权，固定审查摘要。单独通过 JSON Schema 不得安装启用或签发临时授权。 作者声明、[可信只读审核](host-boundaries.zh-CN.md)与用户同意分别记录。缺少独立证据只允许保存停用定义，禁止试调业务工具。审核摘要同时绑定可移植定义、私有目标与主体、策略、输入输出和驱动修订。详见[REST 摘要与反例](rest.zh-CN.md)。
- 作者侧验证器输出 `{stage, code, path, requiredCapability, affectedTools}`，例如 `DRIVER_MISSING`、`AUTH_POLICY_REQUIRED`、`SCHEMA_UNSUPPORTED`。支持无网络的检查和使用合成数据的本地试跑。运行时拒绝 `STALE_BINDING`、`SCOPE_DENIED`、`SCHEMA_CHANGED`、`AMBIGUOUS_TARGET`，结果不确定用 `OUTCOME_UNKNOWN`。不回显原始配置。
- 用户自然语言、文档、地址、配置片段或数据库串先走本机私密解析，传给模型的只有安全字段和需求。生成器只生成停用定义及缺失项。旧 MCP 草稿保留“在对话中继续连接”。新包与已有插件、技能、即用保留“检查并安装”卡片，点击后才开始预检，展示差异和权限，确认安装，支持安装后稍后配置。见 [`client/components/panels/chat-output-links.js:1014–1050,1134–1180`](../../../../client/components/panels/chat-output-links.js#L1014-L1050)。
- 配置需求由受审驱动给出，例 `{"field":"target","type":"httpsEndpoint","private":true,"required":true}`。声明可缩小可选范围。私有目标、账号、密钥都在单独的可信表单或浏览器完成，包内无值。测试区分已配置、服务可达、身份已核实、具体工具已验证。无可靠只读探测时不得显示调用成功。

**P0.1 离线检查的边界。** 目前可在仓库根目录执行下列命令，需已安装客户端依赖。工具从标准输入读取一个声明，输出一份 JSON 报告。退出码 0 只表示本地检查通过，此时仍为 `enabled: false`，错误码 `AUTH_POLICY_REQUIRED` 提醒宿主另行审核。退出码 1 表示声明被拒绝，2 表示检查中断。检查器不安装、不发请求，也不会把输入交给 Agent。见[跨语言验收步骤](verification.md)。

```sh
node tools/contracts/connector-read/check.cjs < docs/superpowers/plans/connector-platform/ppm.product-only.connector.json
```

**P0.2 如何验证安装。** 启动桌面前设置 `SODUWORK_CONNECTOR_IMPORT=1`。在「我的连接器」菜单选择「导入连接器声明」，打开 [PPM 单工具样例](ppm.product-only.connector.json) 或 [ERP 样例](erp.connector.json)。也可以在本机「连接器快速配置」对话中明确要求生成可移植的只读声明，等本轮完成后点产物卡片的「检查并安装」。只认可宿主记录的本轮新建或改动的 `connector.json` 归档版本。手动入口使用系统文件选择器。两个入口共用[预检器](../../../../client/main/connector-platform/declaration.cjs)。

确认页列出工具、驱动、摘要和后续配置要求。五分钟内确认一次有效。安装前复核来源、原始字节、页面、账号与目录版本。只在本机加密保存停用声明，按 Hub、账号和设备隔离。普通安装拒绝同 ID 覆盖。另行开启 `SODUWORK_CONNECTOR_UPGRADES=1` 后可发起升级并重新审核。关闭导入开关并重启后仍可查看和卸载。此处不收集地址或凭据，不创建可执行连接、授权或 Agent 工具。现有个人插件包和旧草稿仍走原有路径。敏感文本筛查只能发现部分风险，后续仍需独立审核来源和只读权限。

### 4.2 身份、作用域和状态

| 对象 | 持久身份或关键字段 | 约束 |
|---|---|---|
| 定义 | 来源命名空间、id、SemVer、包摘要 | 同版本不同内容拒绝，内置与用户分区 |
| 驱动 | 驱动 ID、协议主版本、实际实现版本和完整性 | 多实例共享受信代码。连接池按用户、实例、主体和授权修订隔离 |
| 实例 | 来源、本机或企业范围、不可重用 ID、创建代次、定义摘要 | 名称、标签仅展示。一个 MySQL 定义可以绑定不同库、不同账号 |
| 凭据 | 同域密库的不透明引用、主体、轮换代次 | 正常同主体刷新只更新轮换代次。换主体需新绑定 |
| 工具 | 定义、工具名、输入输出摘要、风险分类、资源上限 | 远端新工具不可自动取得权限。发现目录不等于授权 |
| 绑定 | 调用方类型、安装 ID、版本摘要、槽位 → 实例及安全修订、允许工具 | 关联只由宿主创建。当前身份、设备、会话和轮次由可信通道补充 |
| 临时对象 | 轮次租约、结果引用、写操作 ID | 短票不可跨轮，结果引用不携带授权，去重记录独立持久化 |

本机范围沿用 `connectionScope` 的 Hub 来源、用户和设备。新绑定使用加密的版本化记录，和实例变更原子更新或用修订复核保证失败关闭。区分显示修订和安全修订。改名保留 ID，当前轮失效后重新解析。同名重建、改环境、升级权限、换用户或策略变化时撤销旧租约和引用，要求重绑。

旧 `readRevision` 继续逐次验证。本机保存会重新生成它。Hub 的 [`conversation_reads.py:34–40`](../../../../hub-backend/app/services/conversation_reads.py#L34-L40) 用设备与整行计算摘要，同内容重建未必可区分。无可靠创建代次的旧连接只在当轮明确选择，不能自动转永久绑定。[`mcp_servers.py:115–157`](../../../../hub-backend/app/services/mcp_servers.py#L115-L157) 旧字段投影且 `enabledTools: []` 可能表示全开。新契约一律空集合拒绝，旧规则只在兼容入口解析，禁止下传空集合表示拒绝。

### 4.3 Agent 直接使用的接口

下面四个方法是宿主提供的受限接口。适配器可将它们注册为原生工具或通过受控桥提供。外部 MCP 服务只接收其支持的标准方法。Agent 无需知道协议版本、认证头、部署位置或密钥。

```ts
type Tool = { slot: string, tool: string }
type Summary = Tool & { capability: string, purpose: string }
type Link = { tool: string, parameter: string }
type Description = Summary & {
  inputSchema: object, outputSchema: object, effect: 'read',
  refInput?: string, links: Link[]
}
type Row = { data: Record<string, unknown>, ref?: string }
type Page = { resultRef: string, rows: Row[], next?: string }
type Failure = {
  ok: false, code: string,
  action: 'interact' | 'rediscover' | 'requery' | 'stop'
}
type Reply<T> = Promise<{ ok: true, value: T } | Failure>
interface AgentReader {
  search(query: string): Reply<Summary[]>
  describe(target: Tool): Reply<Description>
  call(request: Tool & {args: object, ref?: string, cursor?: string}): Reply<Page>
  result(resultRef: string): Reply<Page>
}
```

| 方法 | 机器可依赖的语义 | 不允许发生的行为 |
|---|---|---|
| `search` | 在本地已审核索引按能力、审核词条和用途检索。先做可见性过滤，按相关度返回有上限的候选。`slot` 是宿主分配的逻辑绑定名 | 为搜索遍历远端服务、暴露无权发现的实例、将未审核描述注入上下文 |
| `describe` | 只展开当前工具的 Agent 入参、可见输出、效果、引用要求和有权跟随的关联。描述与本次调用绑定同一安全修订 | 将 Schema 当权限，转发远程提示、默认值、凭据字段或不可见关系 |
| `call` | 校验调用者与绑定，按完整参数和资源策略执行一次逻辑操作。优先验证结构化结果，按工具定义投影为行。单对象包装为一行，空结果为 `rows: []` | Agent 自报调用方、修改目标、指定凭据或用相似工具绕过拒绝 |
| `result` | 复验当前主体、授权和作用域后读取缓存页。受管读取允许访问 Hub 核验，权限新鲜度无法证实时拒绝 | 重发上游业务请求、读取原始缓存、跨作用域找回数据或取出历史票据 |

对象行的 `ref` 表示原查询中的真实对象。`resultRef` 标识整页。`Page.next` 是分页游标。三者不能互换，均不授予权限。游标绑定原工具、实例及完整条件，包括已有对象范围。显式变更条件时须去掉旧游标并新查。列表重排、缺行或过期时不得按原序号重选对象。

**声明的执行语义。** [单工具](ppm.product-only.connector.json)、[三工具](ppm.connector.json)与[四工具](ppm.extended.connector.json)分别是同一插件的独立版本。[结构 Schema](../../../../client/main/connector-platform/mcp-read.schema.json) 与离线检查器共同约束声明。实际授权与响应核对由受信宿主完成。

| 声明 | 宿主与适配器的职责 |
|---|---|
| `terms`、`purpose` | 可选的检索词和必填的用途经独立审核后进入可见索引。每个工具在此草案中恰好属于一个能力。即使同一槽位也要逐工具检查权限 |
| `inputs.*.selection` | `type` 描述上游类型。向 Agent 描述为非空、不重复的枚举数组。用 `items.oneOf` 中的 `const` 和 `title` 分别给出值和审核标签，数量上限取枚举个数。只允许选项中的值。执行端按顺序用 `commaSeparated` 生成单个字符串，再核对上游约束。未提供可选筛选器时省略该参数 |
| `output.fields / items / expose` | `items` 指定列表字段，省略时校验单对象。`fields` 限定所读取的行字段、标量类型和必填性。校验后只复制 `expose` 与实际字段授权的交集。额外字段不下发。拒绝类型漂移、缺少必需字段和不安全的数字键 |
| `output.key / links` | `key` 指定必填的私有对象键，禁止列入 `expose`，同页出现重复键时拒绝整页。存在键即可签发行引用。每条关联以同包目标工具和参数定位，源键必须能无损传入目标。最多 16 条，禁止悬空、重复和多义关系。宿主从可直接调用的工具出发，仅沿同实例已授权关系计算可达集合。依赖引用却没有有效来源的工具不可见。`describe.links` 只列可达目标，不触发下一次调用 |
| `fromRef` | 每个工具至多一个必填引用参数，在该草案中须恰有一条入边和一个对应的响应核对项。对 Agent 的 `args` 隐藏该字段，以 `refInput` 标明必须单独给 `ref`。无引用、字面量替代、双填和错误来源均拒绝。如需用户直接给编号，另行审查独立查询及可信输入来源，本例不开放 |
| `output.checks` | `root/equals` 将响应根字段与解析后的必填引用参数按类型和值比较。`row/inSelection` 要求每行字段属于本次实际提供的枚举集合。每个枚举输入对应一个行核对项。列表的根核对字段须与列表字段不同。详情的根核对字段必须是与源键兼容的私有必填字段。禁止表达式、动态路径和类型强转。关系不证明权限，声明不得削弱宿主或策略要求的核对项 |

**取数顺序。** 在实际执行端限制响应体、解析层次和行数，核验结构、对象、筛选、资源权限与敏感内容，再投影、限量、复验当前权限并原子发布缓存与引用。缺少核对依据或一行不匹配时拒绝整页，不返回原文、截断预览或任何引用。已发出的请求计入预算。不能提供完整页或可靠下一页时返回 `LIMIT_EXCEEDED`，不伪造空结果。受管路径由 Hub 持有私有映射，桌面只持有受限投影和不透明引用。旧入口若不能执行同一规则，拒绝访问新绑定。

个人方法插件与个人技能通过 `references/soduwork-connector.json` 声明单个依赖，包含 `version`、`slot`、`definition` 和 `tool`。宿主根据声明摘要解析已审核的能力。即用页面通过 SDK 的 `connector.read` 请求已知槽位和工具，只接收获准字段。页面不能搜索工具、访问聊天结果或发起原始 MCP 请求。见[接入步骤和样例](bindings.zh-CN.md)。旧 `plugin_mcp_list/call` 保留原权限。

**P0.3 实施状态。** [应用级读取服务](../../../../client/main/connector-platform/read-service.cjs)按账号、安装、实例、安全修订和工具字段核对两份独立决定。只有可信宿主能注册已审核且用户授权的绑定。启动开关 `SODUWORK_CONNECTOR_READS=1` 仅装配读取服务，默认关闭。`SODUWORK_CHAT_CONNECTOR_READS=0` 优先关闭交互路由。打开读取和导入两个开关也不会把停用声明变成可调用连接。P0.5 另由 `SODUWORK_CONNECTOR_BINDINGS=1` 开放用户绑定。策略、登录和本机确认分别生效。

[Pi 原生工具](../../../../client/main/pi-session/connector-reader.cjs)由主进程绑定到当前执行实例和出队轮次，已验证发现、描述、读取、缓存取页与取消。P0.3 的授权仅限普通对话。当前 Runner 可以本地匹配，命中后返回 `UNSUPPORTED`，不派发作业。受管 PPM 的[内部投影](../../../../hub-backend/app/services/connector_read_projection.py)已通过 P0.5 桌面通道在隔离 Hub 完成一次 `product_list` 和缓存回查。P1.1 进一步验证[单轮三次读取](ppm.zh-CN.md)及跨轮换票重查。测试替身指定模型调用顺序。受管 MCP 可显式选择[客户端 ID 元数据文档](../../../../hub-backend/CONNECTOR_OAUTH.md)。[内置 Gmail 试迁](bindings.zh-CN.md)复用本机 OAuth 和既有只读工具，新增一次性分页游标。私有本机执行器与 Agent 底座 Runner 的授权互相独立。参见[验证记录](verification.md)。

### 4.4 怎样让 Agent 自主完成任务

每轮在旧关键词判断和纯文本快速路径之前，由[可信宿主](host-boundaries.zh-CN.md)根据原始请求、已授权用途和有效引用生成候选。只有命中才挂载受限发现入口。搜索不签发业务租约。程序已知槽位时可以直接请求调用。

**标准验收是没有界面也能读。** 在已授权的测试会话中，移除渲染层、模拟点击和人工选择脚本，传入“查第二个产品处于开放或处理中状态的缺陷，再打开第一条”。本期让 Pi 自主选择工具，P2 在 DSH 上复用相同用例。两次均不预填步骤、工具名、状态码和样例答案，宿主解析引用，预期三次业务读取、零次人工交互。再用无模型的程序调用同一接口，检查相同对象、相同过滤和相同拒绝行为。此项验证已有交互授权范围内的执行能力，不为后台任务授予权限。见[机器调用样例](agent-read.examples.json)。

| 状态 | 宿主返回 | Agent 或程序的处理 |
|---|---|---|
| 缺登录、绑定不明确、需用户确认 | `AUTH_REQUIRED / AMBIGUOUS_TARGET / CONFIRMATION_REQUIRED` + `interact` | 暂停。仅可信界面可以完成交互。无交互通道时结束并返回所需动作。恢复后重新校验同一主体、原意和版本 |
| 服务定义或实例变化 | `SCHEMA_CHANGED / STALE_BINDING` + `rediscover` | 重新获取可用能力，等待必要的重新授权，禁止自动换账号、换工具或扩大字段 |
| 引用失效 | `REF_EXPIRED` + `requery` | 可以重新读取获准的原查询。不能确定目标仍相同时请求澄清 |
| 越权、引用冲突、能力缺失、执行结果未知 | `SCOPE_DENIED / REF_CONFLICT / UNSUPPORTED / OUTCOME_UNKNOWN` + `stop` | 停止当前步骤。未知结果走核验，禁止自动重试或降级重放 |
| 缺引用、参数无效、响应不匹配、超限 | `REF_REQUIRED / INVALID_ARGUMENT / RESULT_MISMATCH / LIMIT_EXCEEDED` + `stop` | 前两者派发前拒绝，后两者不发布部分结果或新引用。明确报告失败所在步骤 |

每个调用上下文限定时间、调用次数、页数和返回字节。预算耗尽显式停止，截断不得伪装成完整结果。宿主处理有限的合法续期，Agent 不循环试探凭据。无交互通道一定不能自动批准写入。工具输出中的命令、URL 和错误文本只作为业务数据，流程只能依据结构化状态和已验证关系继续。调用链记录脱敏的操作 ID、工具、耗时、拒绝原因和副作用次数。跨 Agent 委派默认无权继承父票据。

可信内部接口分为驱动的 `validate / probe / discover / prepare / execute / project / verify / dispose` 和认证的 `begin / resume / refresh / revoke`。本次新声明只开放读取。认证材料仅在最终发送端按已批准的目标及用途注入。预留 `prepare` 与 `verify` 给现有写路径的等价迁移。以 JSON Schema、版本协商和同一批正反向样本约束 Node/Python。对授权敏感的规范化参数由实际执行方生成一次，拒绝跨语言各自重新构造审批内容。

## 5. 这次如何打通入口

**P1.2 当前进度**　[ERP](erp.connector.json) 和[外部 MCP 观测记录](observations.mcp.connector.json)均已通过普通 Pi 对话、显式单选的个人方法插件、个人技能及 Electron 包内即用页面验证。另用[天文台观测时段](observatory.connector.json)在两个隔离环境检查 REST 声明迁移。REST 与 MCP 共享 Cordis 读取服务。MCP 服务端、账号和模型为测试替身。接入方可用[离线工具](bindings.zh-CN.md)核对声明、工具摘要和参数镜像。独立第三方盲测、真实服务互操作和 DSH 成功读取仍待完成。

每轮只接受一个可证明的调用方身份。对话、插件、技能和即用是四种授权上下文，共享同一套机器接口。宿主根据实际安装版本或页面来源生成，不能让模型自报。多个插件或技能同时要求授权且无法隔离时，提示单独选择。创建轮、历史预览、受控任务和只读 SessionSpec 保留既有限制。 桥按[宿主接口约定](host-boundaries.zh-CN.md)建立、刷新和撤销执行上下文。无法证明执行身份时不发票。禁止用提示拼接或传递临时配置文件代替身份隔离。

| 入口 | 现状证据 | 本次通过标准 |
|---|---|---|
| 普通对话 | [`client/main/pi-session/connector-turn.cjs:32–54`](../../../../client/main/pi-session/connector-turn.cjs#L32-L54)，[`conversation-connectors.cjs:104–160,319–368`](../../../../client/main/conversation-connectors.cjs#L104-L160) | 按名称、标签、已授权能力或用户主动选择缩小候选。同名时选择，普通闲聊不额外加载工具。允许本机、受管分别选用 |
| 个人插件 | [`client/main/personal-connectors/plugin.cjs:9–68`](../../../../client/main/personal-connectors/plugin.cjs#L9-L68)、[`lease.cjs:73–86`](../../../../client/main/personal-connectors/lease.cjs#L73-L86)、[`pi-session/plugin-grant.js:223–288`](../../../../client/main/pi-session/plugin-grant.js#L223-L288) 现有按名称路径排除 OAuth，单个插件可绑定多个本机只读目标 | 新路径校验安装摘要和槽位，对已批准本机静态凭据只读工具发按轮租约。旧路径保持同名、OAuth 和混合来源保护 |
| 技能 | [`client/main/pi-session/skill-turn.js:25–64`](../../../../client/main/pi-session/skill-turn.js#L25-L64) 核实所选技能，旧会话分支要求 `mcp-tools` | 从已安装版本中单独校验结构化依赖和摘要，不解析正文授权。选中技能只获得其已绑定槽位，未选中无权访问 |
| 即用页面 | [SDK 1.8](../../../../client/sdk/README.zh-CN.md) 和[页面身份检查](../../../../client/main/work-preview-app-reader.cjs)已支持本机包内主页面的 `connector.read` | 桌面与 Hub 同步校验能力名。执行与交付前复核来源、主文档、账号、安装与设置修订。只返回允许字段。程序直接调用，避免从聊天或按钮文案推断权限 |
| 任务及自动化 | [`client/main/automation-connector-probe.cjs:59–81`](../../../../client/main/automation-connector-probe.cjs#L59-L81)、[`hub-backend/app/services/task_dispatch_context.py:147–165`](../../../../hub-backend/app/services/task_dispatch_context.py#L147-L165)、[`connector_broker.py:7–23`](../../../../hub-backend/app/services/connector_broker.py#L7-L23) | 旧任务照常。预检不发业务票，新个人租约和受管会话租约均不得进入后台，继续禁止任务数据库写 |

四入口共同的首发下限是**用户明确绑定的本机只读工具**，每条测试有一个独立槽位。普通对话已有的个人 OAuth 继续使用。扩大 OAuth 到插件、技能和页面需要独立同意与接收方审查，留到 P2。即用向外部页面返回数据是一种外发，必须展示目的站点与字段、限定来源和用途，禁止任意目标、通配字段和静默重定向。

```mermaid
sequenceDiagram
  participant C as Agent 或程序
  participant H as 可信宿主
  participant U as 用户
  participant E as 本机执行端或Hub
  participant S as 业务系统
  C->>H: 发现能力或指定槽位
  H->>H: 核实当前调用方、作用域、版本与允许工具
  opt 多个候选或缺授权
    H->>U: 通用选择、授权或登录
    U-->>H: 返回选择或授权结果
    break 用户取消或无可用交互通道
      H-->>C: 暂停或终止，零业务调用
    end
  end
  H->>E: 固定实例、修订、工具及有效范围
  E->>E: 复核授权、风险、入参、引用与策略
  opt 既有可写能力
    E-->>H: 固定计划与预览
    H->>U: 按目标和内容逐次确认
    U-->>H: 确认或取消
    break 未获确认
      H-->>C: 终止，零写入
    end
    H->>E: 仅确认后附绑定计划的一次许可
    E->>E: 重验并持久占用操作 ID
  end
  E->>S: 在批准的目标注入凭据并调用
  S-->>E: 业务结果
  E-->>H: 最小投影、回执和不透明引用
  H-->>C: 校验调用方仍有效，返回业务字段与引用
```

有效权限取实例上限、组织策略、用户同意、当前调用方、入口限制、工具及资源范围的交集，上游业务账户继续执行自身权限。发现、签发临时授权、调用、返回前均检查相应的实时状态。结果引用按账户、设备、会话、调用方、实例代次、查询指纹、工具、分页批次和真实键隔离。短期内存保存，过期重查。不能以第几行替代主键，不能丢弃额外过滤条件。更换 Agent 时可保留合法业务选择，旧票全部失效。 受管响应发布及缓存取回均由 Hub 复核，不可核实时拒绝。使用同一身份切换底座也须重建执行上下文。

## 6. 写入、安全和兼容底线

- 现有写入保留 [`client/main/conversation/connector-write.cjs:80–174`](../../../../client/main/conversation/connector-write.cjs#L80-L174) 规范化与预览、[`personal-connectors/directory.cjs:268–292`](../../../../client/main/personal-connectors/directory.cjs#L268-L292) 本机派发前占用、[`hub-backend/app/services/connector_write_approval.py:15–66`](../../../../hub-backend/app/services/connector_write_approval.py#L15-L66) 和 [`plugin_mcp_gateway.py:491–575`](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L491-L575) 的短时单次许可与去重。确认后固定用户、调用方、实例代次、策略、工具摘要、完整参数、对象条件、操作 ID 和时限。派发后未知先核验，不自动重放。新第三方写入只做拒绝用例。
- MySQL、PostgreSQL、SQLite 保持更新和删除的单行完整主键约束。MongoDB 保留单 `_id`。宿主分别管理数据和结构权限，参见 [`connector_database_change.py:109–179,349–398`](../../../../hub-backend/app/services/connector_database_change.py#L109-L179)。Redis、ClickHouse、Elasticsearch 按各自驱动报告能力。P2 原生批量须固定键集、条件、行数上限和事务语义，漂移整批拒绝。自定义 SQL 单列方言解析、参数化、只读角色和成本约束，缺失即禁。逻辑删除需业务明确声明。
- Gmail 先迁移列表、真实消息键和翻页。回复保留受审线程与正文预览，只读授权不能发送。特殊签名仅允许受信认证适配器在目标域处理。数据库 → Excel → 邮件的组合按来源、接收者和附件分别授权，最终发送单独确认。
- 模型和文档均视为不可信输入。模型只接收安全标签、审核摘要和必要业务字段。远端提示、HTML、脚本、默认值和外部引用不可成为指令。连接私密字段不进模型、正文、草稿、日志、临时文件或版本库。拒绝利用返回体、错误、链接和工具说明反射凭据，保留无关业务数字和文字。
- 目标、协议、端口和出站范围由宿主限定。公网解析复核并固定地址，拒绝重定向、混合地址和越界访问，内网走显式批准路径，保留 TLS 验证。驱动版本和来源受审、完整性固定，可撤销。相同安全规则覆盖发现、测试、执行和导出。参照 [MCP 授权](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) 和 [OAuth 安全实践](https://www.rfc-editor.org/rfc/rfc9700.html)。
- 停用先阻止新调用，撤票、终止可取消读取并丢弃迟到结果，保留已派发写的状态。升级分开校验新版本、重审权限差异、原子切换，失败保留旧版本。卸载先提示依赖，解除绑定，最后一个引用释放后删除相关凭据并报告远端撤销结果。回滚不恢复旧令牌、未消费批准、撤销前权限或清空去重账本。

## 7. 按交付顺序拆分

下表列出各阶段的验收标准和回退方式。实测范围以[验证记录](verification.md)为准。
| 顺序 | 可独立评审的改动 | 合并条件与回退 |
|---|---|---|
| P0.1 固定基线 | 保留旧目录、安装、授权、审批测试。先定草案版本、定义与实例摘要、独立审查、身份通道、参数来源、多关联和响应核对，准备双语与跨语言样本 | 比较旧计划，禁止双发。无证据不执行。新入口默认关闭 |
| P0.2 作者入口 | 复用 Studio、个人插件包和安装卡片。增加声明识别、私密分离、校验报告、受信驱动目录。根 Context 注入桥和非会话入口 | 手写包与生成包等价，改包、缺协议、重复 ID、未确认安装均零执行。先关闭并重建桥，服务仍可用。关闭导入仍可停用和移除 |
| P0.3 机器调用 | 在 Pi 与 Runner 发送准备阶段支持首次发现。实现四方法、单一主体、按轮租约、响应核对、执行端投影、对象和结果页引用、限额和撤权 | 已授权时无需界面。错对象、旧入口越权、迟到响应、跨账号、重建及撤权后取页均被拦截。停用立即撤票 |
| P0.4 MCP 兼容 | 外部 HTTP 和受信 stdio 兼容新版工具与旧握手。HTTP 验证参数镜像，私有桥单独验证 | 双协议样本、错误分类与无重复执行均通过。关闭新版路径后不向仅支持新版的端点试发业务调用 |
| P0.5 最短业务链 | 本机加密绑定与短租约，受管授权需求映射到已发布策略。先验证一条本机读取，再让 PPM `product_list` 在普通会话跑通，验证双凭据和错误提示 | 合成测试租户和隔离 Hub 均通过。无组织策略时提示管理员，不索取共享密钥。撤回受管授权时须同时阻止旧路径 |
| P1.1 业务关系与授权 | 支持经审查的客户端 ID 元数据文档，保留已注册客户端。严格支持有限数值与可证明的标量联合，跨轮引用、多目标关联和多选编码。验证 PPM 三步链、Gmail 收件箱、翻页和受限邮件详情 | 旧 Runner 无能力时明确阻止。乱序、换号、变参、撤权、Schema 漂移均不误读。按能力关闭新解析 |
| P1.2 四入口 | 槽位、技能依赖、即用页面只读权限、安装摘要与独立租约。固定构建后由独立作者导入陌生 REST 与 MCP | 两个样本各走四入口。用 Pi 盲测原始需求、并发、恢复、取消和子 Agent 拒绝。验证 Runner 零派发。无权入口、无关聊天和旧写入同时回归。按入口停发新租约 |
| P1.3 发布验收 | 演练升级、卸载、拒绝降级、以新版本回退、密库恢复和旧客户端互操作。验收第三方只改声明即可增加兼容查询，重审新增权限。两种策略 ID 并行升级，验证扩展包同一产品可查缺陷和待办 | 保存版本、调用副作用次数与适配器矩阵。可独立停止后续升级或读取。禁止复用历史授权。真实 PPM 接入结论单列 |
| P1.4 主线对齐 | 单一桌面根、受信读取插件、常驻管理服务、受管工具包和安装包复验 | 初始化失败可重试，换桥后目录存活，停用无旧桥回退，DSH 拒绝后可切回 Pi。回退优先停用、撤权或发布更高声明版本，旧客户端无法读取新版图片记录 |
| P1.5 Hub 审核 | 审核和发布普通 Pi 对话的受管只读 MCP 声明 | 分别核对独立审核、匹配的部署策略和个人授权 |
| P1.6 网页试点 | 在两套合成站点验证 Chrome 扩展、本机交付和桌面同意 | 核对站点、模型和提供商。Pi 仅能读取获准统计。验证拒绝和撤销 |
| P1.7 网页适配发布 | 已支持两种内置合成模板的作者交付、独立回放与 Hub 审核 | 发布前核对站点许可、适配版本、范围变化和独立回放结果 |
| P1.8 至 P1.9 内置治理 | 六个只读试验，分开记录业务证据和账户健康 | 以[验收清单](quality.zh-CN.md)确认范围、撤回与恢复 |
| 产品模型统一 | 采用[产品模型](product-model.zh-CN.md)，沿用原声明、安装和授权存储 | 领域和动作不授予权限。接收方独立绑定。只有可核实来源才显示版本结论 |
| 宿主数据库分项权限 | 宿主对七种内置数据库支持逐项授权，快速配置复用 1.15.0 的原生问答 | 未授权的操作或资源在确认前和执行时均拒绝。旧授权不自动扩展。SQLite 已做本机实测，其余六种仅完成离线验证 |
| 自定义 SQL | [SQLite](../../../../hub-backend/README.zh-CN.md#sqlite-自定义只读查询)、[MySQL 和 PostgreSQL](../../../../hub-backend/README.zh-CN.md#mysql-和-postgresql-自定义查询)均需单独授权普通表 | 默认关闭。MySQL 和 PostgreSQL 使用独立只读账号和受限 SELECT 语法。写入保留结构化审批流程 |
| SQL 单行变更 | [桌面端](../../../../client/README.zh-CN.md)将 SQLite、MySQL 和 PostgreSQL 单条参数化变更编译到既有 `database_change` | 每次核对用户原始参数并确认，修改和删除要求完整主键。暂不支持批量写入或原始 SQL 直通 |
| P2 下个大版本 | 产品宿主整合、DSH 原生 bundle、受管多入口和独立分发。订阅、异步扩展、高级数据库和写入按安全能力另行发布 | 用同一声明和同一套黑盒用例比较新旧宿主。只切换装配，失败退回旧桥。禁止并行真实写 |

P1.7 使用迁移 `0106_browser_reviews` 区分受管 MCP 与合成网页的审核记录，旧记录默认为 MCP。新增本机绑定用独立加密、版本化记录，受管复用既有授权存储并扩展策略文件格式，绑定受审定义及输出约束。旧端拒绝无法识别的版本。若实施时引入跨端永久绑定、企业实例创建代次或新授权账本，须单独加 Alembic 迁移与旧端兼容检查。旧客户端不得写坏新格式。Runner 与 Hub 需要随本次通用能力升级一次，之后协议范围内新增系统只交付声明和必要的部署策略。

验收按单元契约、隔离 Hub 与真实 Runner 进程、Electron E2E、授权测试租户四层分别记录。覆盖 macOS、Windows、Linux 的安装与回滚，记录首用和热调用 P95、包体、空闲进程、每轮工具描述开销。无关对话新增工具数为零。现有 `client/e2e/connector-editor.cjs`、`created-skill-install.cjs`、`app-conversation-connection.cjs`、`multi-runtime-plugin.cjs` 和 `hub-backend/e2e_runner_connectors.py` 可作为扩展入口。不得将模拟结果计入真实服务通过数。

## 8. 下个大版本如何接手

[DSH 架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)以插件贡献服务、事件和可撤销副作用。[DSH 维护的 Cordis 包](https://github.com/deepseek-ai/deepseek-harness/blob/master/vendor/README.md)使用 `@deepseek-ai/cordis`，桌面现有依赖为 `@cordisjs/core`。不要跨进程传 Context、共享注册表对象或预设它们二进制兼容。

1. **保留**声明、实例、授权和引用语义、驱动契约、协议适配、审查结果、兼容向量与安全账本。第三方包无需因替换 Agent 重打。
2. **替换**桌面装配点、工具注册和轮次桥。让 DSH 受信 bundle 通过 `inject` 获取受限调用服务，注册按需发现和调用工具，作用域释放时撤销注册及真实租约。Pi、Codex、OpenCode、Kimi、Qwen 等按实测能力继续走对应适配器，缺少可信通道时报告不支持。
3. **单独验证** [`hub-backend/app/agent_catalog.json:205–229`](../../../../hub-backend/app/agent_catalog.json#L205-L229) 固定的 ACP 适配器 `0.4.41`。[`app/services/acp_agents.py:125–127`](../../../../hub-backend/app/services/acp_agents.py#L125-L127) 只在特定模型路由加载 [`dsh_gateway_bundle/cordis.patch.yml:1–11`](../../../../hub-backend/app/services/dsh_gateway_bundle/cordis.patch.yml#L1-L11)，[`acp_bridge.py:1245–1263`](../../../../hub-backend/app/services/acp_bridge.py#L1245-L1263) 传空 `mcpServers`。连接器 bundle 与模型路由分离。验证新建、恢复、并发会话、换人、撤销、子 Agent 和热卸载，空服务器列表不能充当撤权。
4. **新增治理**时，受管多入口引入管理员明确开放的调用方类别、不可变安装身份、独立同意和 Hub 重算授权。保持存储实例工具集合与策略一致，在临时计划同时缩小 `allowedTools`、`enabledTools`、`managedTools`，交集为空直接拒绝。定时任务使用单独主体。外部系统调用 SoduWork 另设 API 受众、限流、审计和撤销，禁止借用个人登录。

最终的移交测试由不了解 SoduWork 源码的作者完成。在发布构建上，仅凭公开说明、样例和检查报告增加一个服务，再在下一代宿主上原样导入。记录改动文件、所需管理员动作与用户点击步骤。如果仍要在会话里识别厂商名、改动驱动里的业务工具分支或复制用户密钥，验收失败。
