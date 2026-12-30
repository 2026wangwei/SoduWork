# Agent 调用外部 MCP 的版本兼容方案

**简体中文** · [English](mcp-compat.md) · [架构](README.zh-CN.md) · [PPM](ppm.zh-CN.md)

**P0.4 独立工作树实施记录，基线 `4be951f6`。** 已用合成对端验证 [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) 核心工具和旧握手。参见[订单报文](mcp-http.examples.json)和[复现记录](verification.md)。P0.5 另在隔离环境验证[桌面到 Hub 的受管通道](bindings.zh-CN.md)和新版首次登录探测。真实 PPM 和生产授权仍待验证。

Agent 提交业务意图、工具参数和受限引用。宿主核实调用方、选择实例和授权，驱动处理版本、分页、错误和传输。Agent 无权指定协议、发请求头、选择任意目标或把其他系统的令牌传给工具。四类版本独立演进。

| 版本 | 示例 | 决定者 |
|---|---|---|
| 声明结构 | `soduwork.connector/v1alpha1` | 安装器 |
| 定义版本 | `example.ppm@0.2.0` | 作者与版本审查 |
| 驱动接口 | `mcp.http/1` | 受信驱动目录 |
| 通信协议 | `2026-07-28` 或 `2025-06-18` | 执行端与目标服务 |

## 改造位置

- [受审 HTTP](../../../../hub-backend/app/services/mcp_read_http.py)复用[旧 HTTP 底层](../../../../hub-backend/app/services/mcp_http.py)的固定 IP、TLS、重定向拒绝和 JSON/SSE 解析。受信宿主必须打开 `SODUWORK_CONNECTOR_MCP=1`，并由 [Hub 内部审核记录](../../../../hub-backend/app/services/connector_read_projection.py)指定 `wire="auto"` 或 `wire="modern"`。后者禁止旧协议。`legacy` 是已有审核记录的默认值。关闭新路径不会将新计划转给旧入口。
- [受信 stdio](../../../../skills/mcp-tools/scripts/stdio-read.mjs)要求同一开关和宿主私有标准输入计划 `SODUWORK_MCP_PLAN_STDIN=1`。`stdioServer` 给出已准入的绝对程序路径，`stdioRead.server` 固定实例，`stdioRead.tools` 绑定完整工具定义，`modernOnly` 可要求新版。计划禁止混入旧 `servers`。1.5 秒独立探测预算，单进程最多一次调用，迟到响应按请求 ID 隔离。新声明无启动权限，生产计划签发仍待接入。
- [Node HTTP](../../../../skills/mcp-tools/scripts/mcp.mjs#L175-L193) 只允许当前 Hub 或本机授权桥。保留[个人租约](../../../../client/main/personal-connectors/lease.cjs#L35-L46)和 [Runner 租约](../../../../hub-backend/app/services/runner_mcp_lease.py#L56-L66)各自的旧握手。桥的版本不约束外部服务。

**实现范围。** [HTTP 结构检查](../../../../hub-backend/app/services/mcp_read_schema.py)仅支持可验证的对象、数组和简单标量，不解析外部引用。每次读取核对目标、工具、输入摘要、已声明的输出摘要和[参数头授权](../../../../hub-backend/app/services/mcp_param_headers.py)。最多 32 个镜像字段，单值 4096 字节，工具名和参数头合计 8192 字节。业务参数最多 64 KiB。HTTP 每次回包、stdio 全程标准输出分别限制 1 MiB，HTTP 400 错误体限制 64 KiB。每次业务派发只调用一个已批准的工具，未批准的同级工具不可见。受管读取从零参数根列表开始。经审核的 v2 映射还支持关联列表和详情，每次派发前复查获批目录。参见[四工具夹具](ppm.tools.example.json)与[管理员核对步骤](bindings.zh-CN.md)。带参数的订单样例单独验证驱动。

HTTP 和 stdio 使用各自的受限 Schema 子集。stdio 要求审核过的输入和输出结构，以及对象型 `structuredContent`。旧 HTTP 的单工具路径仅在单独获批且没有输出 Schema 时接受单条 JSON 对象文本，随后必须经过宿主投影。[关联读取](bindings.zh-CN.md)要求结构化结果，登录探测及每次派发前核对全部受审工具。扩展输入子集仅对受审映射支持有限数字和互斥的数字、字符串联合。遇到 `input_required` 只报告需要输入，尚不支持恢复交互。

## P1.2 个人密钥模式的桌面 HTTP

[本机读取服务](../../../../client/main/connector-platform/local-read.cjs)把 REST 和 MCP 绑定到同一套安装、授权、资源限制与投影。只有 `authNeeds` 恰为 `["personalKey"]` 的本机声明可进入这个执行器。入口见[接入指南第 9 节](bindings.zh-CN.md)。Hub 受管执行、旧 CLI 桥和 stdio 有各自的版本与凭据边界。

- [本机 MCP 适配器](../../../../client/main/connector-platform/local-mcp.cjs)固定 `2026-07-28`。每次读取顺序执行 `server/discover`、`tools/list` 和至多一次 `tools/call`，不共用远端目录，不探测旧握手。目录必须是单页，最多 500 个名称唯一的工具。操作员固定整条目标工具记录的摘要。发现发生在模型拿到受限本机接口后，远端说明不会传给模型。
- [结构校验](../../../../client/main/connector-platform/local-mcp-schema.cjs)接受平铺的字符串、安全整数和布尔参数。结果为 `structuredContent` 下的具名对象数组，最多 100 行，必须有字符串或整数主键。字段名、类型和必填性与声明一致。运行时核对枚举、长度和上下界。此路径不支持引用、多选、浮点数、分页、交互或嵌套参数。允许显式批准的顶层参数镜像，最多 16 项，编码后单值最多 4,096 字节，名称与参数请求头合计最多 8,192 字节。
- [本机传输](../../../../client/main/connector-platform/local-http.cjs)按[官方 Streamable HTTP 规则](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)发送单条 POST，支持 JSON 或请求范围内的 SSE。每次响应上限 1 MiB。SSE 要求完整结束、唯一最终回包，最多 128 个数据事件，允许注释及前置进度或日志通知。整个读取共用 15 秒期限。每次发送前重新核验策略、调用方、公共 DNS、TLS 与凭据，不跟随重定向，不接收独立的服务端请求。
- 目录、结构或参数镜像有变化时停止并重新核对。远端工具错误、断流或结果不确定时不自动重发。授权撤销期间已发出的 HTTP 请求可能已到达服务端。宿主丢弃迟到结果，不能保证服务端没有执行。

## 首次发现与重用

[版本规则](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)允许客户端直接请求。为避免重复派发，SoduWork 对未知服务先用 `server/discover` 探测，禁止试发 `tools/call`。已有受信策略明确固定旧协议的实例可直接走旧握手。

1. **[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)**。用新版 POST 探测。HTTP 400 先检查响应体。空体或未识别的错误允许一次旧握手，损坏的 JSON 对象、超限或未读完的响应直接停止。404、405、超时及重定向不能触发换协议重发。本期不新增已弃用的 HTTP+SSE 传输。
2. **[stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)**。探测返回非新版错误或在限时内无响应时尝试一次旧握手。进程退出或消息损坏直接停止。
3. **选择版本**。发现成功取 `supportedVersions` 交集。当前只支持一个新版。收到 `-32022` 后没有其他新版可选，直接报告 `VERSION_UNSUPPORTED`。未来增加新版时，才按 `error.data.supported` 交集换版重试发现一次。`-32020` 头体不一致和 `-32021` 缺少能力须修正或拒绝。识别到新版错误不降级。旧路径使用 `initialize → notifications/initialized`，核实版本后再列工具。
4. **[新版消息](https://modelcontextprotocol.io/specification/2026-07-28/changelog)**。每次在 `params._meta` 填写 `io.modelcontextprotocol/protocolVersion`、`io.modelcontextprotocol/clientCapabilities`，并提供同前缀的 `clientInfo`。HTTP POST 同时接受 JSON 与 SSE，`MCP-Protocol-Version`、`Mcp-Method` 及调用时的 `Mcp-Name` 必须与正文一致。由驱动统一编码，禁止声明覆盖。stdio 只用消息体。新版省去握手、会话 ID 和会话 DELETE。
5. **缓存**。按[工具列表规范](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)核查新版发现与目录的 `ttlMs` 和 `cacheScope`。本期只在一次读取或一个子进程内保存版本判断。即使标记为 public，也不跨读取缓存目录。每次重新发现并核对权限和结构。Hub 的业务结果页有独立的逐次授权复核。
6. **[工具结果](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)**。新版成功响应检查 `resultType`。只有 `complete` 且无工具错误才可进入业务校验。`input_required` 不产生业务结果，引导交互或停止。仅旧版可按兼容规则将缺少该字段视为 `complete`。按已批准的输出结构校验 `structuredContent`，限制深度与大小。文本副本不重复注入，未支持的结果形状显式拒绝。

## P0.4 由受信 HTTP 驱动映射参数头

[Streamable HTTP 的参数镜像规则](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#custom-headers-from-tool-parameters)允许服务端在工具的 `inputSchema` 中添加 `x-mcp-header`。新版 HTTP 客户端必须处理合法注解。只有驱动可以构造 `Mcp-Param-<后缀>`。此规则只用于新版 HTTP 工具调用，stdio 和旧协议不继承这些头。

1. **发现时验证。** 后缀必须是非空的 [HTTP 字段名令牌](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.1)，禁控制字符，同一工具内按大小写不敏感去重。只接受从根经连续 `properties` 可达的 `string`、`integer`、`boolean` 属性。允许嵌套对象属性。排除 `number`、数组元素、组合或条件分支、引用路径以及根上的注解。任何一处无效均从 `tools/list` 可用视图剔除整个工具，保留其他有效工具，记录脱敏原因。
2. **单独批准外发。** 请求头可能被代理读取或记录。宿主将目标、工具、原始 Schema 摘要、精确属性路径、类型和后缀纳入审查，明确允许该字段进入头。禁止镜像凭据、私密映射或未批准的数据。预留 `Mcp-*` 由传输层控制。拒绝同名覆盖、超预算或当前驱动无法处理的工具，报告缺失能力。发生变化时停止调用并重新审查。日志不得保留原始值。样例中的 `reviewedMirrors` 模拟独立审查结论，仅供断言使用。
3. **一次生成正文和头。** 在宿主解析引用、按声明编码参数并验证最终入参后，仅读取 `params.arguments` 的对应路径。例如 Agent 输入状态数组，适配器将其编码为服务端要求的字符串。仅当这个字符串字段有已批准的注解时，驱动才把同一串镜像到头。缺失或 `null` 省略该头，必填和类型校验仍生效。保留空字符串、零和 `false`。整数限于 ±(2⁵³−1)，用十进制。布尔值用小写。字符串保留原值。
4. **编码并比对。** `Mcp-Name` 与镜像值使用相同编码。非 ASCII、不安全控制字符、首尾空白或匹配哨兵格式的原文，按 UTF-8 做标准 Base64 编码，封装为 `=?base64?<内容>?=`。其余安全 ASCII 直接发送。名称比较忽略头名大小写，值区分大小写。驱动在发送前校验头与正文一致。样例中的“华东”编码为 `=?base64?5Y2O5Lic?=`。
5. **出错时停止。** 本机发现不一致则零派发。上游返回 HTTP 400 且 JSON-RPC 错误为 `-32020` 时，保持协议、使旧目录失效，并允许一次受控的 `tools/list` 复核。SoduWork 对业务调用采取保守策略，不自动重发。契约变化须重审，未变化仍报错时停止并报告传输错误。此时已发出的请求应计入派发次数。

## 验收矩阵

使用隔离的 HTTP 替身和受信 stdio 测试进程，断言消息顺序、元数据、业务调用次数及可见结果。每行独立清空测试状态。对双代服务优先新版。

| 输入 | 必须观察到 |
|---|---|
| 新版或双代 HTTP、stdio，各执行一次获准读取 | 发现 → 列举 → 调用一次。无握手，分页完整，返回受限结构化结果 |
| 合成 PPM，HTTP 探测返回空体 400，旧服务选 `2025-06-18` | 每个旧会话仅握手一次。每个资源请求均有双凭据。`product_list` 调用一次 |
| 旧 stdio 分别返回未知错误、探测超时及迟到响应 | 回退一次，匹配 RPC ID，业务调用一次 |
| 版本无交集、发出前头体不一致、缺能力、审批摘要变化 | 停止并报告结构化原因，业务调用零次 |
| 合法镜像、嵌套路径、缺值、非 ASCII 和哨兵原文 | 精确提取并编码，缺值省略，零和假值保留。旧协议及 stdio 不发送镜像头 |
| 注解重名、路径或类型无效、字段未获准外发 | 受影响工具不可用，其他有效工具仍可发现。拒绝伪造、覆盖或漏发镜像头 |
| 业务请求收到 HTTP 400 和 `-32020` | 已派发一次，业务请求不重放，不回退旧协议。最多重新列举一次，审查变化 |
| HTTP 401 或 403 | 保持协议。401 沿用[受管只读规则](../../../../hub-backend/app/services/managed_execution.py#L113-L124)，最多刷新重试一次。403 拒绝，不自动扩权 |
| 切账号、撤权、缓存过期 | 换账号或撤权后旧引用和旧授权均不可复用。仅缓存过期时重新发现并复核 |
| `resultType=input_required`、调用后断流或仅返回 202 | 前者暂停并报告需要输入，后两者报告结果未知。不得当作成功或自动重发 |

P1.1 已在隔离环境验证[客户端注册](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)。受管 MCP 默认保留预注册，v2 可[显式选择客户端 ID 元数据文档](../../../../hub-backend/CONNECTOR_OAUTH.md)。登录、换票及刷新逐次核对签发方支持，没有自动动态注册回退。P2 再评估 `subscriptions/listen`、多轮输入恢复与外部写入，分别审查权限。
