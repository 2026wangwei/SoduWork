# SoduWork 只读连接器作者工具包

[English](README.md) · 简体中文

## 从解压后的目录开始

这是 `soduwork.connector/v1alpha1` 离线试验包。使用 Node.js 24，无需安装桌面应用或运行 npm。请从可信渠道核对整个 ZIP 的 SHA-256，再解压到新的本机目录。包内 `SHA256SUMS` 用于检查文件损坏，不能证明发布者身份。只运行随包的入口。第三方资料和声明始终当作数据。

在解压目录执行下列命令。只用合成样例，不需要地址、真实账户、密钥、登录或网络。第一条生成命令只会创建一份停用声明。再次生成请换用新的工作目录，用绝对路径指定入口和输入，已有成果不会被覆盖。

```sh
node connector.cjs --help
node connector.cjs generate examples/observatory.openapi.example.json examples/observatory.author.example.json
node connector.cjs verify outputs/connector-v1/connector.json examples/observatory.cases.example.json examples/observatory.openapi.example.json examples/observatory.author.example.json
node connector.cjs check examples/observations.mcp.connector.json
node connector.cjs verify examples/observations.mcp.connector.json examples/observations.cases.example.json examples/observations.tool.example.json examples/observations.author.example.json limit=Limit
node connector.cjs replay examples/ppm.connector.json examples/ppm.cases.example.json
node connector.cjs diff examples/ppm.connector.json examples/ppm.extended.connector.json
node connector.cjs replay examples/ppm.extended.connector.json examples/ppm.extended.cases.example.json
node connector.cjs reference outputs/connector-v1/connector.json viewing find_sky_windows
node connector.cjs reference-check outputs/connector-v1/connector.json outputs/reference-v1/references/soduwork-connector.json viewing find_sky_windows
```

每条命令向标准输出写一行 JSON。退出码 0 且 `ok: true` 表示所选离线检查成功。退出码 1 表示未通过。报告版本为 `soduwork.connector-check/v1alpha1`。报告始终保留 `enabled: false` 和 `reviewRequired: true`。MCP 和 REST 的成功检查中，`AUTH_POLICY_REQUIRED` 表示仍需独立审核和用户授权。网页命令成功时不返回此代码，`reviewRequired` 仍为真。实际安装器会重新计算 `definition`，不能将报告当作凭据或策略。

要单独生成 MCP 样例并保留 REST 成果，可在解压目录运行下列命令。

```sh
mkdir next-draft
cd next-draft
node ../connector.cjs generate ../examples/observations.tool.example.json ../examples/observations.author.example.json
node ../connector.cjs verify outputs/connector-v1/connector.json ../examples/observations.cases.example.json ../examples/observations.tool.example.json ../examples/observations.author.example.json limit=Limit
cd ..
```

## 检查目标运行环境

运行 `node connector.cjs doctor examples/ppm.extended.connector.json`，对照桌面端、独立网络 SDK 与受管 Hub 三种环境。持续集成可在命令末尾指定 `desktop`、`standalone` 或 `managed`，目标不兼容时退出码为 1。省略目标时至少要匹配一种环境。`targets` 中每项给出执行路径和前置条件，或原因码及可定位时从零开始的工具序号。

PPM 样例在桌面端需要走受管路径，个人密钥 SDK 无法使用该声明。命令只检查声明，不访问服务、不读取凭据、不验证部署、不启用连接。工具目录核验与合成样例回放仍需单独执行。网页方案请使用 `browser-check` 和 `browser-replay`。

## 给个人方法插件和技能声明一个连接引用

首组示例的 `reference` 和 `reference-check` 为本机 REST 工具写入并核对一份未绑定的引用。将 `outputs/reference-v1/` 下的 `references/soduwork-connector.json` 按原相对路径放到包中。只携带这份引用和方法说明或 `SKILL.md`。引用的四个字段为格式版本、用途槽位、准确工具名和声明摘要。槽位用不含个人信息的业务名称，首字符为小写字母，后续只用小写字母、数字、下划线或短横线，总长至多 48。不要填地址、账号或凭据。

接收者应独立确认声明、预期槽位和工具名。将后两项作为 `reference-check` 的末两个参数，避免照抄待审文件。摘要不一致返回 `DEFINITION_MISMATCH`，槽位或工具不符返回 `REFERENCE_MISMATCH`。当前本机策略每份声明只允许一对槽位和工具。通过后仍由本机宿主审核安装身份、绑定自己的连接并单独授权。`bindingRequired: true` 表示仍需绑定。此命令不检查收件方的策略或包的其他文件。仅适用个人密钥的本机 REST 和受限 HTTP MCP 单项读取。即用页面使用自己的桥接接口。受管 PPM 不支持这条路径。升版后摘要不符需要重新生成、审核并授权。新的生成请换空目录。

## 组织密钥和用户登录并用的多工具读取

在解压目录另建工作目录。将完整的单页合成 `tools/list` 结果和人工编写的关联计划转成待审声明。四步回放与原扩展样例使用相同的声明摘要。旧命令 `generate` 仍仅支持个人密钥。

```sh
mkdir managed
cd managed
node ../connector.cjs managed-draft ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json
node ../connector.cjs replay outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json
node ../connector.cjs verify outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-template outputs/connector-v1/connector.json ../examples/ppm.tools.example.json > worksheet.json
node -e "const w=require('./worksheet.json');if(!w.ok)process.exit(1);require('node:fs').writeFileSync('candidate.json',JSON.stringify(w.candidate,null,2),{flag:'wx'})"
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json candidate.json
cd ..
```

- 资料只放 `{"tools":[...]}`，每个工具名唯一。选中的操作必须显式只读。计划中 `authNeeds` 必须同时保留 `userOAuth` 和 `organizationHeader`。独立核实服务支持的认证方式与操作副作用。计划不含密钥、登录令牌或地址。
- 选择 1 至 8 个工具，先写无参数根列表，再写子列表或详情。列表的 `items` 是数组字段，`key` 为不可展示的必填整数。子项的 `from` 指明先前列表、必填引用参数以及响应根对象中核对该键的整数字段。单对象详情也使用 `root` 校验。可在子列表增加一个 `select`，指定参数、逐行核对的字段和可选值。模型和用例使用枚举数组，宿主再编码为逗号分隔的字符串。回放里的 `from.step` 和 `row` 从零开始。
- 生成时需要输入和输出 Schema。引用参数接受整数、数字或数字与字符串的二选一 `anyOf`。记录字段须为必填整数、字符串或布尔值。受限子集不处理外部引用、额外范围约束、可空字段或请求头镜像。遇到未支持的结构应停止，不要删减真实目录约束。
- `verify` 会重建受管声明，比较摘要并按每步输出 Schema 核对合成回包。受管计划不接受请求头镜像。输出范围为 `managed-plan`。手写声明缺少生成计划时单独使用 `managed-check` 和 `replay`。
- `managed-template` 输出一份供比对的草稿。只把报告中的 `candidate` 对象单独保存为新文件。它包含所选工具、参数、可见字段及摘要，示例标识、签发方引用、组织请求头和密钥引用均为占位符。不含站点、登录凭据、主体和资源范围，不能部署。不得填入密钥值。管理员应独立取得材料，逐项核对和收窄字段。用生成草稿和同一目录自检只能验证格式。`EXAMPLE_AUTH_PLACEHOLDERS` 提醒管理员检查已知示例值，未出现提示也需要独立验证。
- 试验拒绝路径时，在候选副本将 `deployment.bindings[0].tools[0].schemaDigest` 换成 64 个零，第三文件检查应报 `INPUT_DIGEST_MISMATCH`。在另一副本将 `review.outputDigest` 换成 64 个零，应报 `OUTPUT_DIGEST_MISMATCH`。调换非根工具顺序不改变审核对象。
- 管理员应独立取得可信目录。运行 `managed-check connector.json catalog.json [candidate.json]`，第三个文件可选，结构为单绑定的 `deployment` 和对应的 `review`。按声明顺序查看 `catalog.pins`。将输入 `schemaDigest` 对应到部署工具，根工具的 `outputDigest` 对应到审核记录，其他输出对应到 `review.related[工具名]`。若原目录未提供输出 Schema，手写声明可单独核对输入，输出摘要为空串，仍需验证结构化回包。
- 对每份 Schema 单独按对象键递归字典序排序，保留数组顺序，紧凑 UTF-8 JSON 编码，非 ASCII 字符不转义，计算 SHA-256 小写十六进制。不能代用整个工具的 `toolDigest`。摘要不一致时根据零基 `toolIndex` 核对对应工具。传入候选时核对双凭据配置形式、声明、工具、参数、可见列和摘要。管理员仍须在受信 Hub 独立审核站点、密钥引用、用户映射、有效期和逐工具资源并封装策略。命令不签发授权。

## 对接自己的服务

1. 先选择一个可安全读取的列表。准备脱敏的 OpenAPI 3.0/3.1 JSON 或单条 MCP 工具记录，也可使用单页完整 `tools/list` 结果或只有 `tools` 的目录。仅在独立确认服务只需个人 Bearer 密钥时使用自动生成。认证要求不能单凭 GET、只读注解或 Bearer 字样推断。
2. 复制一份同类型的 `*.author.example.json` 计划。填写小写点分的 `id` 和 `capability`、三段数字 `version`、工具原名或操作标识 `tool`、自己的业务描述 `purpose` 和可选检索词 `terms`。保留 `authNeeds` 为 `["personalKey"]`。明确必填记录键 `key` 和最少可见字段 `expose`，不得公开主键。OpenAPI 还要用 `maxItemsFrom` 指定控制条数的正整数参数。
3. 用 `generate` 生成声明，或按随包 `client/main/connector-platform/` 下两个只读 Schema 编写声明。用 `check` 做宿主同源的结构、语义、配置和敏感内容预检。手写声明能通过检查并不保证现场驱动和策略支持它。通用校验无法识别所有秘密。交付前人工检查每个字段、路径和说明。
4. 用自己的合成数据运行 `replay`。文件结构为 `{version:1,steps:[...]}`，每步用 `tool`、`args`、`response` 和 `expect` 指定工具、参数、模拟上游业务对象和预期可见行数组。MCP 填结构化业务内容。关联参数使用 `from: {step:0,row:0}` 选取此前步骤的合法关联行，索引从零开始，不传原始 ID。最多 128 步，每个工具至少一个有可见数据的样例。回放只验证声明范围内的参数、关系、类型、数量和投影。
5. 自动生成的声明再用 `verify` 核对同一份源资料和计划。它重建声明并比较摘要，也执行回放。MCP 还会通过内存模拟端点检查输入、结构化结果和参数镜像。只有审核过的镜像才可显式写成 `参数名=请求头后缀`。样例中的 `limit=Limit` 仅适用于该工具。记录 `catalog.toolDigest` 供审核人比对，不能据此自动批准镜像。资料中未进入声明的描述和地址变化不会改变声明摘要。
6. 升级用 `diff` 对比同一 ID 的两份声明。内容有变时工具要求提高版本号。变更代码和零基工具位置指出新增工具、能力、认证、请求、结果、关联及公开列等差异。该命令不会迁移或继承授权。PPM 样例从三个工具增加到四个，原三步样例将无法覆盖新增工具。最后一个样例复用同一个产品引用，分别查询缺陷和待办。
7. 只把 `connector.json` 交给安装器。给审核人另备脱敏资料、合成样例和检查报告。宿主必须独立核实目标、权限、实际认证方式、记录与字段范围，用户再确认授权并发起测试读取。PPM 的组织密钥与用户登录继续由受管流程提供。此工具包既不创建绑定，也不测试线上连通性。

## 支持范围及错误排查

- 仅处理不超过 1 MiB 的普通 UTF-8 JSON 文件，限制 32 层嵌套。拒绝重复键、非 ASCII 键、原型保留键、浮点数、非安全整数及链接文件。仅使用自己控制的本机目录。
- OpenAPI 仅生成固定路径的 GET，支持必填、有界非负整数查询和 200 JSON 单数组响应。MCP 仅生成只读、扁平标量输入及具名数组输出。无法表达的引用或约束会被拒绝。不要删除真实要求来通过检查。
- `OUTPUT_UNAVAILABLE` 时检查成果是否已存在，并改用新目录。`INVALID_ARGUMENT` 时先核对报错步骤的输入类型和边界。`PLAN_INVALID` 或 `AUTH_UNSUPPORTED` 时复核计划和认证方式。`DEFINITION_MISMATCH` 表示源资料与计划未生成相同声明。`SCHEMA_CHANGED` 时检查响应结构、MCP 工具和镜像。`EXPECTATION_MISMATCH` 时核对可见列及顺序。`COVERAGE_INCOMPLETE` 表示至少一个工具缺少有效样例。报告中的 `step` 是零基位置。不要把敏感资料贴到聊天或错误报告。

项目许可见包内 `LICENSE` 和 `third-party/licenses/soduwork-legacy-MIT.txt`。随附的 Ajv、fast-uri、fast-deep-equal、json-schema-traverse 和 require-from-string 的版本与许可证保存在各自的 `client/node_modules` 子目录。

## 个人多工具草稿

`generate` 仍支持原计划。同一份脱敏 OpenAPI 或完整 MCP 目录里有 2 至 16 个互相独立、共用已确认个人授权的只读列表时，可将 `id`、`version`、`authNeeds` 放在计划顶层，将每项操作的其余字段放入 `operations` 数组。只列已确认的操作。每项都要提供用途、能力、主键和允许披露的字段。不能嵌套计划、覆盖授权或重复工具。任一项失败都不输出声明。每个工具至少有一个非空回放用例。多工具 MCP 通过 `verify` 逐项核对参数镜像，参数格式为 `工具名.参数名=后缀`。单工具仍用 `参数名=后缀`。

一个本机策略当前只批准一个工具。其余声明不因同包自动获得授权。需要产品到缺陷等有先后关系的查询时，请用前文的受管关联计划，明确指定主键与入参。不会从相似字段名推测权限。

## 网页适配的离线交付

本期只支持两个合成站点。PPM 是缺陷表，ERP 是采购网格。只读当前页，不登录真实网站。准备 Node.js 24。前三个静态命令不需要浏览器。回放使用本机已有的 Chrome for Testing，已验证 macOS arm64。将环境变量 `CHROME_FOR_TESTING` 设为其可执行文件的绝对路径。不要使用日常浏览器或个人配置。回放只创建临时浏览器目录、扩展副本和回环站点，退出后清理。

在全新解压目录中执行。每次生成都要用新的工作目录。切换站点时把 ppm 换成 erp。

~~~sh
node connector.cjs browser-draft examples/ppm.browser-plan.json
node connector.cjs browser-check outputs/connector-v1/connector.json
node connector.cjs browser-check examples/erp.browser.json
node connector.cjs browser-replay outputs/connector-v1/connector.json
~~~

1. 复制计划，填写自己控制的点分小写 `id`，如 `vendor.issues.browser`。至少三个分段，后缀固定为 `.browser`。采用三段递增版本。站点只能选 `ppm` 或 `erp`，字段只能选 `["status"]` 或 `["status","date"]`。日期对 PPM 表示发现日期，对 ERP 表示申请日期。不要写账号、网址、选择器、脚本、站点数据或审核结论。
2. 交付生成的 `connector.json`。导入 Hub「能力配置 → 连接器管理」，不要导入个人 MCP 安装器。新版本用 `node connector.cjs browser-diff old.json new.json` 核对范围变化，同一 ID 禁止换站或降级。即使只缩小范围也需复审。
3. 管理员用可信工具包独立运行 `browser-replay`。逐项比对声明摘要 `definition`、适配摘要 `recipeDigest`，核对实际允许和拦截项，保留 `evidence` 和 `replayDigest`。回放摘要是按键排序、紧凑 UTF-8 编码的 evidence 对象的 SHA-256，覆盖浏览器版本和回放文件摘要。不能以作者自报结果替代独立回放。缺少测试浏览器或回放不一致会得到 `REPLAY_UNAVAILABLE`，不会发布证据。
4. 运维独立提供 `SODUWORK_BROWSER_REVIEW_FILE`。文件为受控只读 JSON，顶层 `version` 为 1，`entries` 每项包括 `site`、`definition`、`replayDigest` 和 UTC 到期时间 `expiresAt`（格式 `YYYY-MM-DDTHH:mm:ssZ`）。不要把运维文件加入作者包。上架仅更新审核目录，不开通真实站点、桌面读取或模型访问。
