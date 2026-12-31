# 从接口资料生成只读连接器

[English](authoring.md) · [架构](README.zh-CN.md) · [授权与调用](bindings.zh-CN.md) · [验证记录](verification.md)

## 第三方作者工具包

静态检查只需 Node.js 24。合成网页回放还需本地 Chrome for Testing。先通过可信渠道核对整包摘要，解压后按[包内指南](../../../../tools/contracts/connector-read/kit/README.zh-CN.md)操作。命令 `generate` 生成停用声明，`check` 执行宿主预检，`replay` 用合成数据检查每个工具的参数、结果和关联。对自动生成的个人密钥声明，`verify` 还会从资料与计划重新生成声明并核对摘要。MCP 会在内存中模拟端点，复核远端约束与显式镜像。升级前用 `diff` 比较同一 ID 的新旧声明。所有报告都是离线证据，不参与授权。受管 MCP 可改用下方离线工具包命令。桌面快速配置仅生成个人密钥草稿。

部署前用 `node connector.cjs doctor connector.json [desktop|standalone|managed]` 检查静态兼容性。PPM 样例即使从桌面端发起，也需要受管 Hub 和两种凭据。检查通过后只列出前置条件，声明仍保持停用。

### 交付连接引用

把本机个人密钥读取交给个人方法插件或技能时，先按[产品模型](product-model.zh-CN.md)确定用途和工具。运行 `node connector.cjs reference connector.json orders list_orders`，只复制 `outputs/reference-v1/` 内的引用文件并保留相对路径。接收方另行确认声明和用途，执行 `node connector.cjs reference-check connector.json references/soduwork-connector.json orders list_orders`。这两个参数应来自独立审核的需求。报告保留 `bindingRequired: true`。下一步见[接收方绑定](bindings.zh-CN.md)。受管 PPM 不开放此入口。

### 独立工具与网页适配

同一授权下的多个独立列表，可把 `id`、`version`、`authNeeds` 提取到计划顶层，其他字段按工具放入 `operations` 数组，共 2 至 16 项。单项失败时整份草稿不输出。MCP 多工具验证要显式传入 `工具名.参数名=后缀`，每个工具都须覆盖合成回放。本机策略每次只批准一项工具。涉及跨工具引用请使用下方受管流程。

网页适配使用 [PPM 计划](ppm.browser-plan.json)和 [ERP 计划](erp.browser-plan.json)，支持 `browser-draft`、`browser-check`、`browser-diff`、`browser-replay`。工具包只接受两个已固定的合成模板。新域名、新表结构和自定义代码都不会被加载。审核与独立证据见 [Hub 指南](hub-review.zh-CN.md)。

### 受管列表与关联读取

在解压目录下新建一个空子目录，在子目录执行以下命令。输入是独立确认的[合成工具目录](ppm.tools.example.json)和显式[关联计划](ppm.managed.example.json)。四工具样例复现[同一停用声明](ppm.extended.connector.json)。管理员另行[核对结构摘要](bindings.zh-CN.md)。若实际服务省略输出 Schema，须先审核结构化回包，再手写声明，替换下方后两条命令中的声明路径。不要捏造上游 Schema。

```sh
node ../connector.cjs managed-draft ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json
node ../connector.cjs replay outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json
```

有完整计划时，使用 `verify` 复核声明与逐步回包。管理员可用 `managed-template` 生成含占位符的比对草稿。按[包内指南](../../../../tools/contracts/connector-read/kit/README.zh-CN.md)提取 `candidate`，独立核对后交给 `managed-check`。不能将草稿作为已批准策略。

维护者在已安装锁定桌面依赖的仓库根目录构建试验包，使用支持硬链接的本机目录和不存在的输出文件。

```sh
python3 -B tools/contracts/connector-read/build_author_kit.py ./soduwork-connector-author-kit.zip
```

构建器按白名单收集文件，核对依赖版本、运行文件及许可证摘要。更新依赖需复核 [构建清单](../../../../tools/contracts/connector-read/build_author_kit.py)。标准输出是整包 SHA-256。包内 `SHA256SUMS` 只能校验内容完整性。生成物留在本机，勿加入 Git。该试验包尚未签名或发布。

## 在对话里试用

启动桌面前设置 `SODUWORK_CONNECTOR_IMPORT=1`。选择「连接器快速配置」，附上[合成 OpenAPI](observatory.openapi.example.json)，明确要求生成可移植声明。例如可以说

> 做一个查询天文台观测时段的可移植只读连接器。使用 find_sky_windows，take 控制返回条数，windowId 是记录键。只显示 dome、minutes、available。这个测试服务只需个人 Bearer 密钥。

插件根据已确认的用途准备临时计划。信息不足时应追问，用户无需写 JSON。插件调用随包的[离线生成器](../../../../client/main/connector-platform/author-connector.cjs)，只交付本轮的 `outputs/connector-v1/connector.json`。完成后点「检查并安装」，核对工具和配置需要。宿主复查原始归档，确认后只保存本机停用定义。旧连接配置流程保留，关闭开关后不附带生成器。

只给对话提供已脱敏的公开资料。附件可能进入模型上下文，脚本本身离线运行不代表对话也离线。若文档不能交给模型，请在本机按下文生成并审查声明，再从「我的连接器」导入。脚本不会取回链接或解析外部引用。真实账户、地址、登录信息、请求头值和私有样例不得放进计划。静态检查无法识别任意格式的秘密。

## 第三方作者需要确认什么

| 选择 | 说明 |
|---|---|
| `id`、`version`、`capability` | 连接器与能力使用小写点分标识，版本用三段数字。工具只申请一项能力。变更定义后重新核对摘要和授权 |
| `tool`、`purpose`、`terms` | 精确选择操作或工具原名，提供面向 Agent 的业务用途和可选检索词。生成器丢弃远端描述、示例、地址和指令 |
| `authNeeds` | 只接受明确确认的 `["personalKey"]`。HTTP Bearer、GET 和只读注解都不能单独证明认证条件或没有副作用。MCP 工具目录本身无法证明服务只要一把密钥 |
| `key`、`expose` | 必填的字符串或整数记录键用于资源校验，不能展示。只列出允许申请的非主键字段，至少一个。审核人和各调用方可以继续缩小范围 |
| `maxItemsFrom` | 仅 OpenAPI 使用，明确哪个正整数查询参数限制结果条数 |

下列单项计划各生成一份 `soduwork.connector/v1alpha1` 草稿。源文件和计划分别使用不超过 1 MiB 的普通 UTF-8 JSON 文件，最多嵌套 32 层，不允许重复键、非 ASCII 键、保留原型键、浮点数或非安全整数。输入应来自可信本机目录。脚本拒绝文件链接、已存在的目标目录和链接形式的输出目录。修订时使用新的成果根。

- [OpenAPI 样例](observatory.openapi.example.json)与[作者计划](observatory.author.example.json)生成 `rest.http/1`。支持 3.0.x 或 3.1.x，按唯一 `operationId` 选定固定路径 GET。根可省略服务地址或给出单个 HTTPS 源。操作优先或继承根的安全要求，只支持一个明确的 HTTP Bearer 方案。最多 16 个必填、有上下界的非负整数查询参数。响应固定为 200 和 `application/json`，含一个具名记录数组，每条 2 至 48 个必填标量字段。拒绝所选结构中的 `$ref`、枚举、格式、额外字段约束等无法完整执行的条件。示例保留线上参数 `take` 和 `fromHour`，与[手写别名版](observatory.connector.json)使用不同版本和摘要。
- [单条 MCP 工具](observations.tool.example.json)与[作者计划](observations.author.example.json)生成 `mcp.http/1`。也可提交只有 `tools` 的对象或兼容试验版本的单页完整 `tools/list` 结果。目录最多 500 项，名字唯一。只接受显式只读且无破坏性标记的工具、扁平标量输入、单个具名数组输出。宿主按[独立审核的工具摘要](bindings.zh-CN.md)复核远端约束。即使存在 `x-mcp-header`，生成器也不能批准参数镜像。
- 需要组织凭据和用户登录的 [PPM](ppm.zh-CN.md)继续由受管策略提供。禁止为迁就生成器而删掉某项认证。此试验不处理写入、通用数据库建模、YAML、Swagger 2、跨工具关系或全量分页。

## 离线复现

在仓库根目录运行。示例使用 Node 24 和已安装的桌面依赖，脚本在临时目录写入两份声明，最后打印目录名。`--help` 返回字段说明，`--check` 只验证能否生成。最后一条审核命令中的 `limit=Limit` 是此合成样例中单独指定的映射。

```sh
set -eu
root="$PWD"
base="$root/docs/superpowers/plans/connector-platform"
author="$root/client/main/connector-platform/author-connector.cjs"
checks="$root/tools/contracts/connector-read"
out="$(mktemp -d)"
mkdir "$out/rest" "$out/mcp"
node "$author" --help
node "$author" --check "$base/observatory.openapi.example.json" "$base/observatory.author.example.json"
(cd "$out/rest" && node "$author" "$base/observatory.openapi.example.json" "$base/observatory.author.example.json")
(cd "$out/mcp" && node "$author" "$base/observations.tool.example.json" "$base/observations.author.example.json")
draft=outputs/connector-v1/connector.json
node "$checks/check.cjs" < "$out/rest/$draft"
node "$checks/check.cjs" < "$out/mcp/$draft"
node "$checks/review-mcp.cjs" "$out/mcp/$draft" "$base/observations.tool.example.json" limit=Limit
printf '%s\n' "$out"
```

预期两份声明的宿主检查均返回 `valid: true`、`enabled: false`、`AUTH_POLICY_REQUIRED`。MCP 样例与[手写版](observations.mcp.connector.json)的定义摘要相同。只有声明交给安装器。独立审核人必须核对源文档、实际目标、凭据条件、允许字段和资源，再按[授权指南](bindings.zh-CN.md)配置策略。安装和授权都不会自动发起试读。获得授权后，明确发起一次业务读取再验证结果。普通对话、个人插件、已安装技能和即用页面的授权各自独立。

脚本失败时退出码为 1，只返回固定错误码。`PLAN_INVALID` 要求修正计划。`AUTH_UNSUPPORTED` 要求重新核实认证路径。`SOURCE_UNSUPPORTED`、`OPERATION_UNSUPPORTED`、`INPUT_UNSUPPORTED` 和 `OUTPUT_UNSUPPORTED` 指出不支持的部分。`PRIVATE_DATA`、`UNSAFE_CONTENT` 要求检查敏感或主动内容。不要删掉有效约束来通过检查。`OUTPUT_UNAVAILABLE` 时检查成果根并保留已有文件。
