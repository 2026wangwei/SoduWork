# 在 Hub 审核和发布受管连接器

**简体中文** · [English](hub-review.md) · [架构](README.zh-CN.md) · [受管部署](bindings.zh-CN.md)

「能力配置 → 连接器管理」位于 `/#/connector-reviews`。支持供普通 Pi 对话使用的受管只读 MCP，以及仅发布目录信息的合成网页适配。「能力目录 → 连接器」仍管理普通 MCP，个人授权在桌面管理。

## 检索和上架诊断

管理页使用 `POST /api/v1/admin/connector-reviews/search`。可在 JSON 中传入 `source`、`status`、`q`、`page` 和 `limit`（默认 30，最大 100）。页面可通过 `labels` 补充匹配本地化来源名称的驱动 ID。翻页沿用首屏的 `anchor`，刷新或切换条件时重置。更新的提交刷新后可见，审核状态变化仍可能改变计数。旧版不分页的 GET 保留。普通提交人只能检索自己的版本及相关计数。审核意见在详情中查看。

没有可上架目标时，超级管理员可根据详情的 `targetIssue` 检查受管读取开关（`READS_DISABLED`）、部署文件（`DEPLOYMENT_UNAVAILABLE`）、声明与映射（`NO_MATCHING_MAPPING`）、应用注册（`APPLICATION_UNAVAILABLE`）或网页回放证据（`REPLAY_UNAVAILABLE`）。原因码不含凭据、地址和原始异常，最终以上架时的核验结果为准。

## 审核合成网页适配

1. 所有节点迁移至 `0108_merge_history_reviews`。先在隔离环境用[作者工具包](../../../../tools/contracts/connector-read/kit/README.zh-CN.md)生成 [PPM](ppm.browser.json) 或 [ERP](erp.browser.json) 声明。以接入人员提交，再由另一名超级管理员核对来源、视图、版本和字段变化。相同 ID 锁定驱动和站点，退回或撤回后也不允许切换。
2. 管理员从可信工具包独立执行 `node connector.cjs browser-replay connector.json`。核对 `definition`、`recipeDigest`、浏览器版本、回放范围和停止原因。按 [Hub 部署说明](../../../../hub-backend/README.zh-CN.md)独立挂载含 `replayDigest` 的受控文件。禁止把作者自报的回放结果直接作为运维证明。
3. 选择匹配的证据后上架。在管理员详情中同时核对审核状态和当前目标。证据缺失、过期或与发布时不匹配，当前目标不会显示为有效，但审核记录仍是 `published`。恢复原有且未过期的匹配证据后，目录项可能自动恢复。**要持续停用，请对当前发布版本下架或紧急撤销。** 两者只影响目录。独立的[桌面试点](../../../../tools/contracts/browser-access/security.zh-CN.md)须在本机单独停用。
4. 在仓库根目录运行 `hub-backend/.venv/bin/python -B tools/contracts/browser-access/hub-replay.py`。它从同一归档分别解压作者和管理员工具，运行真实 Chrome 与临时 SQLite、ASGI。测试覆盖证据缺失、上架后恢复原证据、下架、重新上架及紧急撤销。恢复证据后，已下架或已撤销的记录仍不可用。全程不访问企业站点。

## 用 PPM 完成受管 MCP 审核

1. 在测试 Hub 升级至 `0108_merge_history_reviews`。所有节点使用同一数据库、部署文件、密钥与进程环境。新环境建议设置 `SODUWORK_CONNECTOR_CATALOG_REQUIRED=1`。要上架和执行，还需设置 `SODUWORK_CONNECTOR_READS=1` 与 `SODUWORK_CONNECTOR_MCP=1`。先完成全节点升级，再开放流量，旧进程不识别新审核状态。
2. 由拥有 `integration.manage` 权限的接入人员选择「导入声明」，上传第三方交付的 [PPM 三工具声明](ppm.connector.json)。仅上传不超过 64 KiB 的 UTF-8 JSON。确认工具用途、检索词和返回字段后提交。禁止在文件和意见中写入账号、凭据、密文或私有地址。
3. 由另一位超级管理员打开「待审核」。核实交付来源、声明摘要、可调用工具与权限变化。预检只检查声明及关联关系，不代替来源核验、上游 Schema 核验或业务批准。可退回并说明原因。接入人员只看到自己的记录，可在待审时撤回，或在退回、撤回后提交修订版。每次提交保留独立历史。只有一位超级管理员时，由普通接入人员送审，该超级管理员审核。
4. 审核通过后进入「待上架」。运维在受控环境按[绑定指南](bindings.zh-CN.md)核对真实上游、用户映射、资源主键、字段和期限，部署独立封装的 `readMapping`。Hub 只提供与声明摘要和内容完全匹配的策略。上架前核实环境、提供方、授权主体数量、工具、字段与到期时间。界面不编辑组织密钥或主体名单。若没有可选策略，检查进程开关、映射、挂载与时效。上架本身不会调用 PPM。
5. 桌面端开启声明导入、读取和绑定后，打开「我的连接器 → 从 Hub 导入」。选择已上架的版本，核对工具后安装，声明保持停用。登录企业服务并单独确认个人授权。仍支持从 JSON 文件导入。可用“查看第二个产品的未解决缺陷，再打开第一条”验收合成 PPM 环境。
6. 送审[四工具版本](ppm.extended.connector.json)。审核员应看到新增 `todo_list`、`todos.read` 和可见字段。待审期间，原上架版本继续服务。新版本号必须高于历史最高发布版本，且保留凭据要求及顺序。新版本上架时原版本变为「已替换」，两者在同一事务中切换，旧授权失效。回退时将旧内容以更高版本重新送审。

桌面端仅在打开目录时查询。设备调用 `POST /api/v1/connector-reads/catalog`，请求体为 `{}`，返回当前账号在映射中可用的标识、版本、声明摘要和发布修订号。仅列出明确上架且目标有效的受管 MCP。主进程在检查和确认安装时分别向 `POST /api/v1/connector-reads/declaration` 发送所选的 `definition` 和 `revision`，并在安装前重新计算声明摘要。两个接口都需要本机设备凭据。声明不携带部署配置、业务调用或个人授权。下架、重新发布或切换账号后请重新获取目录。

## 受管 MCP 的运行和撤销

| 操作 | 影响 |
| --- | --- |
| 下架 | 停止该版本的受管读取。再次上架须重新选择有效策略并由用户重新确认授权。 |
| 紧急撤销 | 本版本永久停用，不能以同一版本号重提。撤销待发布的候选版本不会停掉另一条已发布版本。需要停止线上读取时，对已上架版本操作。 |
| 策略、主体或环境改变 | 重新封装或更换映射后，原发布记录不再匹配。完成独立审核后，先下架再选择新策略。声明变化须走新版本流程。 |
| 查看记录 | 详情可展开每次操作、时间和意见。全局审计另存 `connector.review.*` 事件与摘要，不记录策略密文或业务响应。 |

每个 ID 最多有一个待审或待上架候选、一个当前发布版本和一个活动企业策略。审核决定带修订号。若看到冲突，请刷新后重新核对。运行时在解析、出票、调用前和交付结果前复核发布身份。撤销后缓存与旧票据失效，已交给上游的请求可能完成，但迟到结果会被拦截。下架不删除原有 OAuth 登录，也不关闭单独的身份和目录探测。需要彻底停用企业服务时，同时撤回部署项与上游授权。

**存量迁移。** 未开启严格模式时，尚未登记的 ID 沿用原有独立审核的密文映射。首次送审只保留当时已部署的精确映射指纹；送审不授予新增访问权。首次上架或紧急撤销后不再回退到旧映射。严格模式下没有匹配的上架记录就拒绝读取。恢复数据库时必须保留最新审核、撤销与策略记录。

**数据库回退。** 先关闭受管读取并撤回部署。保留审核表和 `0106` 结构。存在任何网页审核历史时，包含已退回、撤回、下架或撤销的记录，迁移会阻止回退至 `0105`。不得删历史强行回退。仅有 MCP 记录时，`0106 → 0105` 仅移除 `browser_policy`、`site`、`driver` 三列。`0105 → 0104` 会删除整张审核表。

## 接口与边界

同一管理 API 前缀为 `/api/v1/admin/connector-reviews`。列表和详情通过 GET 根路径或 `/{id}` 获取。预检和提交使用 POST `/preflight`、`/submit`，请求体只接受 `source` 原始文本。POST `/{id}/decision` 接收 `action`、`revision`、可选 `note`，发布另需 `targetId`。退回、下架和紧急撤销须填写原因。决策动作包括 `approve`、`reject`、`withdraw`、`publish`、`offline`、`revoke`。复用时保留动作和并发检查，声明校验、企业策略匹配和运行时授权由连接器领域负责。

本期采用一次人工审核。通用审核中心、多级路由、开发者自助分发、可信发布者签名及 DSH 接入留给 P2。此流程不支持第三方上传可执行代码或写入工具。

## 本地回归

在已安装依赖的工作区执行以下命令。浏览器测试使用临时 SQLite、真实 Hub 管理 API、隔离的 Electron 配置与合成 PPM 数据，不依赖真实企业账号。

```sh
(cd hub-frontend && npm run build && node --test tests/*.test.mjs)
cd hub-backend
python3 -m unittest test_connector_review_report test_connector_reviews test_connector_read_channel
python3 test_connector_reviews.py --browser
```
