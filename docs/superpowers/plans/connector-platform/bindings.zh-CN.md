**简体中文** · [English](bindings.md) · [架构](README.zh-CN.md) · [验证记录](verification.md)

# 为对话和已安装的接收方授权只读工具

**当前范围**包括本机 ERP 的 GET、[六个内置连接器的只读试迁](builtins.zh-CN.md)、受管 PPM 的单工具列表和多工具关联读取。各路径均以合成数据验证。下面的地址、账号、摘要和资源编号仅对应样例，不能直接上线。声明由第三方交付，操作员独立审核服务和权限，用户最后确认。无需为 PPM 在对话层注册专用工具。

企业送审、策略选择和撤销参见[Hub 审核与发布](hub-review.zh-CN.md)。

## 1. 核对声明并启用桌面试验

在仓库根目录执行离线预检。输出的 `definition` 绑定规范化后的整份声明。预检成功仍显示 `enabled: false`，须另行授权。

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/check.cjs < "$base/erp.connector.json"
node tools/contracts/connector-read/check.cjs < "$base/ppm.product-only.connector.json"
node tools/contracts/connector-read/check.cjs < "$base/ppm.connector.json"
```

启动桌面端前设置 `SODUWORK_CONNECTOR_IMPORT=1`、`SODUWORK_CONNECTOR_BINDINGS=1` 和 `SODUWORK_CONNECTOR_READS=1`。`SODUWORK_CHAT_CONNECTOR_READS=0` 优先关闭普通对话读取。导入开关控制首次安装和第 10 节的升级入口。选择「我的连接器 → 导入连接器声明」，核对并安装。打开已安装声明，选择「核对授权」。用户只能从独立审核通过的目标中选择。当前每个安装保留一条授权，再次授权会替换旧记录。

## 2. 本机 ERP

[本机驱动](../../../../client/main/connector-platform/local-read.cjs)读取由管理员保管、独立于声明和工作目录的策略文件。将 `SODUWORK_CONNECTOR_LOCAL_POLICY` 指向文件的规范绝对路径。将 `SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256` 设为**文件原始字节**的 SHA-256 小写十六进制值。策略及启动配置应由受信部署方控制。每个摘要只能有一个目标和一个 GET 工具。`expiresAt` 是 Unix 毫秒时间。

```json
{
  "version": 1,
  "bindings": [{
    "definition": "73d8561a024a89ad746794436bd3e6a5efe9fe7a907e3bf2c2726562ac7d4628",
    "slot": "orders",
    "target": "https://erp.example.invalid",
    "tool": "list_orders",
    "fields": ["status"],
    "resources": [91],
    "reviewer": "fixture-review",
    "expiresAt": 1893456000000
  }]
}
```

用户在桌面填写个人密钥，核对原生确认框中的目标、工具和字段。密钥随授权加密保存在当前账号和设备的专用目录。读取时先检查公共 HTTPS 目标和 TLS，再附加 Bearer 凭据。禁止重定向和自动重试。查询“查看 #orders 最新一笔订单状态”时，工具参数为 `limit: 1`。获准的行只显示状态和临时引用。一行越权会拒绝整页。

## 3. Hub 托管 PPM 单工具版

1. 参照[受管部署指南](../../../../hub-backend/CONNECTOR_OAUTH.md)为验证单独登记提供方。Hub 需启用 `SODUWORK_CONNECTOR_READS=1` 和 `SODUWORK_CONNECTOR_MCP=1`。配置 `CONNECTOR_BINDINGS_FILE`、`CONNECTOR_OAUTH_KEY`、受控的组织密钥挂载以及真实的 OAuth 注册和回调。采用 HTTPS。桌面测试允许回环 HTTP。
2. 从[合成 v1 样例](ppm.policy.example.json)了解基础字段。在受管绑定中只审核一个无参数列表工具。将工具的 `schemaDigest` 固定为上游实际 `inputSchema` 经 [digest](../../../../hub-backend/app/services/mcp_read_schema.py) 计算的值。合成输入 `{"type":"object","properties":{}}` 对应 `efddc7bd8bbcef73a14eb1ace1ffdaec81e518ef1e13c1e9271d0b8acb694a49`。上游有 `outputSchema` 时另在审核文件中固定 `outputDigest`。
3. 在仓库外准备下面的审核文件。把空对象 `declaration` 替换成[单工具声明](ppm.product-only.connector.json)的完整对象，复核它的摘要。`owner` 为 Hub 用户，`account` 为已核实的上游稳定主体，`resources` 是逐主体允许访问的整数主键。只有确认上游主体与业务账号稳定对应后才能设 `stableSubject: true`。无法核实时停止。策略、主体和资源列表不得放进连接器包。

```json
{
  "provider": "managed:demo",
  "slot": "ppm",
  "reviewer": "fixture-review",
  "expiresAt": 1893456000000,
  "stableSubject": true,
  "definition": "0191348be3fa75a89e80093c6b2c88c1b14378a1116c2e5f810fe57e56a1b4ad",
  "declaration": {},
  "wire": "auto",
  "fields": ["name", "status"],
  "subjects": [{"owner": "alice", "account": "fixture-subject", "resources": [71, 91]}]
}
```

4. 在 `hub-backend` 的受控环境中将 `REVIEW_FILE` 和 `NEW_MAPPING_FILE` 分别指向审核输入和一个新建的私有输出文件。先运行下方第一条 Python 命令。它以当前部署和授权服务器为依据封装审核资料。将输出的单行密文填入对应绑定的 `readMapping`，把根对象的 `schemaVersion` 设为 `2`。再对待发布文件运行第二条命令。确认通过后原子发布。每个节点使用相同版本和密钥。不要把密文、审核输入或凭据写入日志。

```sh
umask 077
.venv/bin/python -B -m app.services.connector_read_policy < "$REVIEW_FILE" > "$NEW_MAPPING_FILE"
.venv/bin/python -B -m app.services.managed_bindings
```

5. `wire: "modern"` 只允许新版协议，`"auto"` 允许按[兼容条件](mcp-compat.zh-CN.md)协商旧握手。默认需要结构化结果。仅在没有输出摘要且 `wire: "auto"` 时才可独立审核开启 `allowLegacyText: true`。探测只做发现、目录与身份校验。
6. 缺策略时联系管理员。已有唯一可登录的受管提供方时，用户可从「登录企业服务」进入原有浏览器授权流程，保存连接，再回到声明核对并确认。用户不填写组织密钥。普通 Pi 对话可请求“查看 #ppm 的产品列表”。样例只发布名称和状态。Hub 使用组织密钥及个人访问令牌，真实主键与原始响应留在 Hub。

## 4. 从产品列表读取缺陷和详情

P1.1 的[三工具声明](ppm.connector.json)与[部署和审核样例](ppm.linked-policy.example.json)分开交付。单工具和多工具采用不同的受管提供方。两份示例声明共享同一个逻辑 ID，在同一账号内试用新版本时先撤销并卸载旧示例。旧授权不能扩大到新工具。

1. 复核上游工具目录和业务权限。把样例的 `deployment` 对象取出作为独立的 v2 候选文件，用 `CONNECTOR_BINDINGS_FILE` 指向它进行封装。此时尚未发布。样例的 `schemaDigest` 只匹配[合成工具目录](../../../../hub-backend/test_connector_read_channel.py)。实际部署须按完整输入 Schema 重新核对摘要，若有输出 Schema，还须单独核对每个工具的输出摘要。
2. 将完整声明对象填入样例的 `review.declaration`，检查 `review.definition` 等于预检摘要。只把这个 `review` 对象写入上一节的审核输入。`fields` 与 `subjects[].resources` 批准根工具的列和行。`related` 与 `subjects[].relatedResources` 按名字分别批准其他工具的列和行。查询列表不自动授予详情权限。生产权限必须来自独立审核。
3. 运行上一节的封装命令，将密文写入候选文件的 `bindings[0].readMapping`，再检查和发布。缺少密文的扩展类型策略不能用于运行。样例容器、审核输入、未封装文件都不能整体交给桌面端。保留预注册客户端、用户 OAuth 和组织密钥要求。
4. 在桌面导入三工具声明，选择已保存的账号，逐项核对目标、工具和字段。确认后在普通 Pi 对话中试用“查第二个产品处于开放或处理中状态的缺陷，再打开第一条”。单轮预期三次读取。[包内 Pi 试验](verification.md)已验证本地模型能自主选工具，使用的是模拟 PPM。

**执行边界。** 一个部署最多八个工具，首项是无参数列表，每个后续工具有且只有一个父关系。仅支持可无损表示的整数主键、受审的逗号多选和结构化输出。上游引用输入可以是 `integer`、`number` 或严格的数字与字符串联合，宿主沿引用传递整数。每次业务调用前检查全部受审工具及目录摘要。重复筛选、错误父对象、筛选漂移、详情不符或任一行越权时停止。第四工具分支见[扩展示例](ppm.extended.connector.json)，需重新审核和同意。

**跨轮追问。** 仅紧邻的成功轮次可在同一原生会话的 120 秒期限内留下追问线索。新轮换票后使用原参数重新查询父链，按私有标记核对同一对象及筛选字段。列表重排按对象匹配，找不到目标、状态改变或缺少核对字段时停止。旧票、旧结果页和旧行标识不能直接向 Hub 取数。分两轮查列表和详情会产生两次初查、两次重查、一次详情读取。结果回查本身不触发业务读取。

### 四工具离线核对

管理员可以将独立准备的[合成审核候选](ppm.extended-policy.example.json)与[完整合成目录](ppm.tools.example.json)核对。在仓库根目录运行以下命令。使用解压包时改用 `node connector.cjs managed-check` 并指定三个对应文件的路径。管理员候选不放入作者 ZIP。

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/kit.cjs managed-check "$base/ppm.extended.connector.json" "$base/ppm.tools.example.json" "$base/ppm.extended-policy.example.json"
```

`catalog.pins` 按声明顺序输出。部署记录 `bindings[0].tools[i].schemaDigest` 使用完整 `inputSchema` 的 SHA-256。另算 `outputSchema` 摘要，分别写入 `review.outputDigest` 或 `review.related[name].outputDigest`，仅在没有输出 Schema 时使用空串。按 [Hub 编码](../../../../hub-backend/app/services/mcp_read_schema.py)递归排序对象键，保留数组顺序，采用紧凑 UTF-8，非 ASCII 字符不转义。不能代用本机整条工具记录的摘要。失败时按零基 `toolIndex` 定位。命令只比对双凭据配置形式、声明、工具名、声明参数、可见列和摘要，不核验现场权限或签发映射。新提供方和四组资源须重复本节第 1 至第 3 步。

## 5. 租约与撤销

- [桌面授权](../../../../client/main/connector-platform/binding-host.cjs)最长 30 天，随审核到期提前结束。列表中的状态反映本机记录。发现和读取会重新核实 Hub 侧授权。每轮读取由主进程签发给 Pi，工作进程只看到四个调用方法。真实 PPM 与完整工具目录尚未验收。DSH 正向调用留到 P2。
- [Hub 通道](../../../../hub-backend/app/api/connector_reads.py)的五个 POST 动作是 `resolve/open/call/result/close`。全部要求设备会话，仅 `open` 另核对主进程持有的设备密钥。每轮一张短票，最长 120 秒。单工具票只派发一次。多工具票最多 8 次业务读取，调用与回查合计最多 48 次，累计交付上限 256 KiB。回查复核授权与整页内容。结果不确定时禁止重放。
- 短票、缓存与已关闭轮次标记均在单个进程内，每设备最多 32 个，每进程 512 个，到期释放。采用单进程或保证同一设备和轮次的请求落到同一进程。跨进程没有共享去重，进程丢失后重新发起新轮次。
- 「撤销授权」或卸载可结束当前本机绑定及在途读取。已交付的消息保留。可关闭绑定或读取开关后重启。要撤销服务端权限，撤掉整个专用部署项或收回用户授权。**对旧类型的策略单独删除 `readMapping` 会恢复旧授权路径。** 扩展参数类型缺少映射时拒绝运行。 新增或重新加密映射会改变策略修订，须重新登录并核对声明。未映射的旧部署保持原行为。未新增 Hub 业务表。

## 6. 本机已登录账号试迁

P1.8 在「可复用的本机连接」提供随包声明，添加后须独立授权。Gmail 仍可按下文导入原声明。Drive、Jira、HubSpot、MySQL 和 MongoDB 的字段及边界见[内置试点](builtins.zh-CN.md)。

[Gmail 收件箱声明](../../../../client/main/connector-platform/builtins/gmail.connector.json)使用 `builtin.oauth/1`。只有随构建交付的[适配器](../../../../client/main/connector-platform/builtins/gmail.cjs)和经过审核的完整声明可以复用已有账号。第三方更改声明名称、用途、字段、工具或访问范围后，不能继承该授权。适配器的上游行为或投影变化须增加审核版本并重新授权。其他服务应优先使用通用驱动和独立策略。

1. 按[本机登录指南](../../../../hub-backend/CONNECTOR_OAUTH.md)配置 Google 桌面应用。除第 1 节开关外，启动桌面端前设置 `SODUWORK_CONNECTOR_BUILTIN_READS=1`。未设置时无法启用此试验。
2. 在连接器目录中通过系统浏览器登录 Gmail，启用已批准的本机只读连接。使用可区分的普通名称，例如“工作邮箱”，避开地址、密钥和控制字符。需同时允许 `list_messages`、`get_message`。手填令牌、公司共享账号和 Hub 目录中的个人连接不参与选择。
3. 导入上述文件，核对只读授权。有多个连接时先选一个。核对原生窗口中的连接名称、`INBOX`、工具和字段。只保存所选连接与授权的修订信息，令牌仍由原本机目录管理。
4. 在普通 Pi 对话中输入“查 #soduwork-gmail-inbox-read 收件箱第二页第一封邮件的主题和日期”。这个标识超过旧标签的 24 字符上限，必须完整写出并与中文正文以空格分隔。其他服务名称冲突或要求发送、回复时，此授权不提供读取工具。原 Gmail 入口继续独立工作。

每页至多十行，仅展示页内序号 `position`。有下一页时，Agent 将一次性的 `Page.next` 作为同一工具、同样参数的 `cursor`。取详情必须使用当前轮的行引用。宿主使用真实邮件键和 `format=metadata`，校验返回键和收件箱标签，仅投影可用的 `subject`、`date`。内容筛查可能拒绝含地址、指令或敏感值的主题。正文、发件人、线程键、原始分页令牌和凭据不进入 Agent 结果。该试验不支持跨轮翻页、任意搜索、附件和发信。

缓存取页复核本机登录、连接、授权和轮次。上游撤权需等服务拒绝访问或续期时才能发现。撤销声明授权或卸载不删除个人账号。取消试验可关闭 `SODUWORK_CONNECTOR_BUILTIN_READS` 并重启。已发出的请求可能在上游完成，迟到结果不会交给 Agent。

## 7. 受管 MCP 公开客户端

默认沿用已登记的 `clientId`，PPM 样例也沿用此路径。只有管理员确认授权服务器支持并完成独立审核后，才按 [Hub 部署指南](../../../../hub-backend/CONNECTOR_OAUTH.md)启用客户端 ID 元数据文档。用合成三工具样例验证时，将候选部署的 `authorizationServers.company.discovery` 改为 `mcp`，删除 `bindings[0].clientId`，设置 `bindings[0].clientRegistration` 为 `metadata`、`bindings[0].tokenAuth` 为 `none`。先固定 HTTPS `HUB_PUBLIC_URL`，再按第 4 节重新封装并发布，重新登录及确认。离线检查只验证配置。实际授权还依赖公开文档可达和上游能力。此选择不改变 PPM 的用户登录、业务身份映射和组织凭据要求。

## 8. 给已安装的接收方授权本机 REST 读取

P1.2 复用第 2 节的同一份声明和本机凭据。每个额外接收方都要经过独立审核和系统弹窗确认。试验默认关闭，当前要求先开通普通对话只读，尚不能单独配置仅供页面使用的凭据。受管 PPM、Gmail OAuth、任务和自动化不在本次试验范围内。外部 MCP 另见第 9 节。

### 包作者

推荐用[作者工具包](authoring.zh-CN.md)生成引用并核对预期槽位、工具和声明摘要。通过校验后，接收方仍须按下述流程独立授权。

个人方法插件只携带说明和一份 UTF-8 引用文件 `references/soduwork-connector.json`。个人技能只包含 `SKILL.md` 和这份引用文件。引用文件上限 1,024 字节，说明上限 32 KiB。下例用四个字段绑定第 2 节 ERP 声明中的一个工具。服务地址、账号选择和权限均由宿主处理。声明变更时需要更新摘要。

```jsonc
{
  "version": 1,
  "slot": "orders",
  "definition": "73d8561a024a89ad746794436bd3e6a5efe9fe7a907e3bf2c2726562ac7d4628",
  "tool": "list_orders"
}
```

本机包内即用程序在 `workspace.navigation` 入口只声明 `connector.read`，按 [SDK 1.8 示例](../../../../client/sdk/README.zh-CN.md)调用，所有资源随包提供。只有加载完成的主文档可以请求已知槽位和工具。页面只收到许可字段组成的数据行，无法取得引用或搜索工具。

### 审核人员和连接所有者

1. 先安装接收方。可信桌面工具在主进程调用 [`inspect(app, identity, {kind, id})`](../../../../client/main/connector-platform/installed-recipient.cjs) 核对插件或技能。从返回值提取 `principal` 和 `label`，确认依赖与审核的声明、槽位、工具一致。页面在当前账号和设置存储就绪后调用 [`principal(app, pluginId, contributionId)`](../../../../client/main/work-preview-app-reader.cjs)，记录精确的 `origin` 和已审核的 `contributionId`。这些接口只在主进程可用，目前没有自助导出入口。
2. 将策略文件的 `version` 改为 `2`，在第 2 节对应绑定中添加 `recipients` 数组。将下面的示例项放入数组并替换安装摘要。每条绑定最多允许 16 组不同的类型与 ID 组合，字段和资源都必须是原范围的非空子集。仅供普通对话使用的绑定可以省略数组。版本 1 拒绝接收方配置。重新计算并固定整个文件的摘要，文件变更会使其旧授权失效。

```jsonc
{
  "kind": "skill",
  "id": "approved-items",
  "digest": "<installed principal digest>",
  "label": "approved-items",
  "purpose": "Show order status",
  "fields": ["status"],
  "resources": [91]
}
```

3. 除第 1 节的开关外，启动前按需启用 `SODUWORK_CONNECTOR_PLUGIN_READS=1`、`SODUWORK_CONNECTOR_SKILL_READS=1` 和 `SODUWORK_CONNECTOR_PAGE_READS=1`。试验期 `SODUWORK_CHAT_CONNECTOR_READS=0` 会关闭全部四个入口。Pi 还会按当前账号的[技能目录](../../../../client/main/conversation/enabled-skill-catalog.cjs)检查 `mcp-tools` 是否可用。只打开本机开关无法替代账号授权。
4. 完成本机连接授权后，在“我的连接器”重新打开详情。选择接收方，在系统对话框核对用途、页面来源（如有）、目标、工具和字段后确认。每轮 Pi 对话显式单选一个已安装插件或技能，或直接打开获准的即用程序。混选和后台请求无法使用这份授权。
5. 撤销某个接收方只停止该接收方的读取。撤销整个连接授权或卸载声明会停止四个入口。接收方重装、切换版本或重新启用后需重新核对安装身份。缺少安装标识的旧技能需重装。同一安装目录的其他变动也可能保守地终止正在进行的读取，受影响的页面需要重新打开。页面设置变更还会改变授权摘要。

[隔离测试夹具](../../../../client/tests/fixtures/connector-scope.cjs)展示如何创建三类接收方记录、给聊天授予更多字段，并启动桌面同一套 Cordis 服务。账号、密钥和网络端点仅供合成验证。

## 9. 接入本机执行的外部 MCP 服务

这个试验支持个人密钥、一个经独立审核的只读工具和四种调用方。设备直接连接外部 HTTPS 服务。授权、密钥和结果投影都留在设备上。受管 PPM 继续按第 3、4 节在 Hub 执行，不能把组织凭据或 OAuth 换成本机个人密钥。

### 交付和审核

1. 服务作者交付[观测记录声明](observations.mcp.connector.json)这类可移植文件。审核人员从已核实的目标独立获取 `tools/list` 中对应的[单条工具记录](observations.tool.example.json)，核实工具只读、业务账号权限和资源范围。服务自报的 `readOnlyHint` 只能作为检查条件。
2. 逐项核对哪些参数可以同时进入请求头。示例中的 `limit=Limit` 允许把 `limit` 的值复制到 `Mcp-Param-Limit`。代理可能记录这些值。无镜像参数的工具省略该选项。缺失、多余或冲突的映射都会失败。
3. 在仓库根目录运行[离线核对工具](../../../../tools/contracts/connector-read/review-mcp.cjs)。只提供文件和审核过的映射，无需地址、账号或密钥。

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/review-mcp.cjs \
  "$base/observations.mcp.connector.json" "$base/observations.tool.example.json" limit=Limit
```

输出的 `definition`、`tool` 和 `mcp` 可与[策略样例](observations.policy.example.json)对照。工具不联网、不写入策略。即使核对成功，输出仍为 `enabled: false`。安装声明和审核准入各自独立。工具摘要覆盖整条远端工具记录，递归按键名排序并保留数组顺序，计算紧凑 JSON 的 UTF-8 SHA-256。服务端修改说明、参数或结果结构都会触发重新核对。

### 部署和授权

- 操作员使用第 2 节的策略文件和摘要配置，策略版本为 `2`。目标需是规范化、无用户名、查询串或片段的完整 HTTPS 地址，包含端点路径。根路径保留末尾的 `/`。测试域名 `archive.invalid` 仅用于隔离夹具。替换服务、资源、审核人和到期时间后，再固定整份策略文件的摘要。
- 策略样例仅允许普通对话。要开放其他入口，按第 8 节将审核过的接收方写入同一绑定。插件与技能的依赖使用 `slot: sky`、`tool: list_observations` 和本声明的 `definition`。即用页面使用相同槽位和工具，当前 SDK 只接受安全整数参数。
- 在第 1 节基础上启动前设置 `SODUWORK_CONNECTOR_LOCAL_MCP=1`，按第 8 节开启需要的接收方。在“我的连接器”安装声明并核对授权。系统确认框会显示目标路径、协议版本、请求头映射、工具和允许返回的字段。每个额外接收方都需单独确认。
- 授权后可在 Pi 对话中输入“查 #sky 最近一条观测记录”。程序调用的业务参数为 `{"slot":"sky","tool":"list_observations","args":{"limit":1}}`。同一轮的 `result` 回查只访问本机受限缓存。撤销、关闭试验或更改策略后停止发放和交付。重新开启开关不会替代授权。

协议固定为 [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)。支持范围、目录变化处理和失败语义见[兼容性说明](mcp-compat.zh-CN.md)。

## 10. 升级和回退只读声明

启动桌面前，在第 1 节开关之外设置 `SODUWORK_CONNECTOR_UPGRADES=1`。默认拒绝覆盖相同 ID。试验只支持现有声明格式、驱动和认证要求。内置账号适配器由应用更新。按账号和设备逐个切换，同一安装一次只向 Agent 提供一个版本。

1. **作者交付。** 保留声明 ID，提高三段版本号，先用[离线工具包](authoring.zh-CN.md)的 `diff` 和 `replay` 检查变更。离线工具和桌面共用[差异判断](../../../../client/main/connector-platform/declaration-changes.cjs)。同一摘要返回 `DUPLICATE_ID`，改动内容但未升版返回 `VERSION_NOT_INCREASED`。驱动或认证变化返回 `UPGRADE_INCOMPATIBLE`，需另行评估迁移。
2. **管理员先发布。** 按新摘要审核，保留原 `slot`。受管部署保留旧策略，另建策略 ID 和个人连接。`instanceId`、`policyRevision`、`reviewRevision` 都须更新。按主体开放，验证后再退役旧策略。详见 [PPM 分批切换](ppm.zh-CN.md)。本机策略固定整个文件的摘要。要让旧授权在切换前持续可用，先将两个版本各一条规则放入同一策略文件，再固定摘要并核对旧版授权。向已有文件追加规则也会使原授权失效。
3. **用户确认。** 在「我的连接器」导入新声明，或检查「连接器快速配置」的归档卡片。核对两个摘要、工具增减、字段及关联等变更类别。已有绑定时再核对新目标、工具和允许读取的字段。本机个人密钥需重新输入。系统对话框确认后才切换。没有绑定的声明切换后保持停用。首次预审五分钟内有效，重新选择、来源变更、撤销绑定或登录失效会中止原流程。
4. **验证 Agent。** 在新一轮普通 Pi 对话中按原槽位重新发现工具。旧读取会中止，迟到响应、旧行引用和结果引用不可用。不会重放上轮调用。插件、技能、即用的授权均需单独确认。包依赖固定了旧声明摘要时还需更新依赖并重新审核。已交付的聊天内容保留。

**失败与恢复。** 取消或检查失败保留原安装，旧授权仍受有效期、策略和撤权约束。[宿主](../../../../client/main/connector-platform/upgrade.cjs)为新版生成新安装 ID，先将两份授权和切换标记写入加密存储，再替换声明目录，以目录中的安装 ID 和定义摘要决定可用授权。桌面主进程在这两次写入之间不等待异步操作。若清理失败，重启时只使用与目录匹配的记录，下次成功写入授权库时清除停用的密文。无法确定唯一版本时拒绝访问。此机制限于单桌面进程，不提供跨设备事务。

**停止与回退。** 关闭升级开关并重启可停止后续升级。已切换的声明继续按当前授权运行。要停读，撤销授权或关闭读取开关，紧急撤权还要撤掉服务端相关策略。要恢复此前的三工具能力，将原声明以更高版本重新发布，例如 `0.2.0 → 0.3.0 → 0.4.0`，走完整审核和授权流程。仅在忽略版本号后与紧邻的前一版内容一致、且不同于当前版时，界面才提示恢复上一版能力。禁止恢复旧密钥库、令牌或历史授权。
