[English](builtins.md) · [总体方案](README.zh-CN.md) · [逐项清单](builtin-inventory.md) · [验证记录](verification.md) · [P1.9 业务验收](quality.zh-CN.md)

# P1.8 内置连接器只读迁移

**没有发现必须因架构不兼容而整项删除的连接器。** 已检查 59 个随包定义、221 个工具。6 个连接器的 10 个只读工具进入可选试点，其余 53 个保留原路径。没有移除入口，没有批量授权。P1.7 的第三方协议、受管 PPM 和合成网页试验维持原范围。旧版内测镜像不含此变更。

## 先决定哪些入口值得维护

| 建议 | 涉及的连接器 | 择留依据 |
|---|---|---|
| 优先复核默认入口 | 可灵 Kling、Runway、火山方舟 Ark | 现有普通对话只读路径只能按任务 ID 查进度。生成涉及费用，未移入新路径。可灵的随包实现要求旧 AK/SK，只有新版单 API Key 的账号不能使用这个驱动。 |
| 优先复核默认入口 | ElevenLabs | 普通对话只读路径只能列声音，合成语音需要单独处理配额和授权。 |
| 暂缓通用迁移 | Salesforce、Telegram、Trello | 固定 SOQL 模板、结果范围与翻页仍需设计。后两者的凭据分别进入路径和查询参数，需要独立核对请求及日志脱敏。 |
| 分协议复核 | Linear、Shopify、Dropbox、GA4、Google Ads、Notion | 固定 GraphQL、POST 或专有翻页必须验证请求体及响应映射。Linear 的 OAuth MCP 与个人 API Key 是两条路径。 |
| 保留专用执行器 | 7 个数据库、7 个云平台、S3、腾讯会议、可灵 | 现有驱动负责数据库约束、签名、资源权限或对象传输。只迁移经审核的单项能力。此行与上面分类有重叠。 |

如果实际用途主要是生成，建议先隐藏上述四个生成类默认入口，保留已建连接和恢复入口。若常用任务跟踪或声音选择，保留对应入口。删除实现前还应核实存量账号、插件依赖、使用记录和恢复方案。本次无法从源码推断使用率。

59 项中有 45 项的声明明确写着未做真实连接实测，另 14 项的人工验收状态待核。15 项的常规健康检查只能确认配置，其中包括 HubSpot。即使有身份探测，仍需验证实际业务工具。清单不含独立的 6 个系统 MCP 模板、3 个桌面平台 CLI 或调度集成。

## 离线试点

1. 在隔离桌面环境启用 `SODUWORK_CONNECTOR_IMPORT=1`、`SODUWORK_CONNECTOR_READS=1`、`SODUWORK_CONNECTOR_BINDINGS=1` 和 `SODUWORK_CONNECTOR_BUILTIN_READS=1`。普通对话开关 `SODUWORK_CHAT_CONNECTOR_READS=0` 优先关闭读取。建议先运行下方合成测试。**开关本身不会模拟上游**，使用真实账号发起查询会访问对应服务。
2. 仅复用已批准且启用的本机个人只读连接。两项 Google 服务要求已有桌面 OAuth 登录，其余四项复用现有非 OAuth 本机连接。启用写入的连接不参与。保留原连接的工具限制，数据库须显式勾选对应列表工具。未授权的服务不填凭据、不发起查询。
3. 在「可复用的本机连接」点击「添加只读声明」。核对声明后安装，默认停用。选择「查看并授权」，有重名时先区分账号。在系统确认框核对本机账号、上游会收到的请求、允许返回的字段。原文件导入方式仍可用。
4. 仅在普通 Pi 对话中明确使用下表完整标识，前后用空格隔开。Agent 通过列表结果引用选取详情，不能自由传入资源 ID、查询语句、URL 或凭据。四个列表的游标由宿主管理。

| 连接器与工具 | 试用语句 | 边界 |
|---|---|---|
| Gmail · `list_messages`、`get_message` | 查询 #soduwork-gmail-inbox-read 收件箱第一封邮件的主题和日期 | 每页最多 10 封，详情复核 INBOX。主题可能含个人信息。 |
| Google Drive · `list_files`、`get_file_metadata` | 查询 #soduwork-google-drive-metadata-read 第二页第一项的修改日期 | 列表排除回收站，每页最多 10 项。保留现有 drive.readonly 权限。本机可能收到名称、链接和所有者，模型仅见序号、固定类别和 UTC 日期。 |
| Jira Cloud · `search_issues_jql`、`get_issue` | 查询 #soduwork-jira-assigned-read 分配给我的事项状态 | 列表固定使用 currentUser()，单页超过 100 条整页拒绝。详情核对工单键，原响应无法复核转派。仅显示序号、状态类别和日期，摘要留在本机。 |
| HubSpot · `list_contacts`、`get_contact` | 查询 #soduwork-hubspot-contacts-read 第一项的生命周期阶段 | 每页最多 10 项。姓名、邮箱留在本机，仅显示序号、标准阶段和日期。拒绝已归档记录和未知自定义阶段。 |
| MySQL · `list_tables` | 查询 #soduwork-mysql-metadata-read 可见表数量 | 本机最多检查 21 条目录记录，最多统计前 20 个表或视图。 |
| MongoDB · `list_collections` | 查询 #soduwork-mongodb-metadata-read 可见集合数量 | 范围为当前库可见目录，没有逐集合筛选。最多统计前 20 个集合。 |

数据库只返回首批范围、观察数量、上限和是否看到更多项。不可推断总数，不返回名称、表结构、行或文档。已有账号的上游权限可能更广。字段限制只覆盖新试点，旧对话、插件和写入仍执行原策略。

## 实现、回滚与后续

- [内置注册表](../../../../client/main/connector-platform/builtins/registry.cjs)固定加载器及随包提供方定义摘要。`builtin.oauth/1` 和 `builtin.local/1` 仅接受与审核副本完全一致的声明。作者文件即使通过结构校验也不能注册执行器。第三方继续用独立策略与 MCP 或 REST。
- [本机账号适配](../../../../client/main/connector-platform/local-account.cjs)复用原目录和凭据存储。个人登录、连接修订、策略、设备及字段范围均参与复核。原 Gmail 仅在原定义摘要完全一致时保留旧授权格式。更新上游合同或输出行为须复核并更新摘要或适配版本。
- 每次只授权当前设备与账号，最长 30 天。撤销授权、卸载声明或关闭试点并重启可停止新读取，保留旧账号。撤销阻断缓存复用和迟到结果，已发出的请求和已交付的聊天记录不能追回。永久撤权请在界面撤销，关闭开关只暂停读取。
- 下个大版本再将当前受信适配器交给共享 Cordis 生命周期及 DSH 调用方。继续复用声明、字段投影、账号修订和回归样例。暂不开放写入、任意查询、第三方代码加载或后台任务继承授权。

## 复核

在仓库根目录、桌面依赖已安装的环境运行。命令不需要真实连接或登录。Windows 可将解释器换为 Python 3 的完整路径。

```sh
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --check
python3 -I -B tools/contracts/connector-read/builtin_inventory.py
node --test tools/contracts/connector-read/builtin-inventory.test.cjs
cd client
node --test tests/connector-builtin-*.test.cjs tests/connector-account-read.test.cjs tests/connector-drive-read.test.cjs tests/pi-connector-reader.test.cjs
node e2e/connector-definitions.cjs
```

默认输出机器可读 JSON。`--markdown` 生成评审清单，审核差异后再更新文档。清单仅供分析，不能驱动授权。166 个声明只读工具中，24 个受宿主策略限制，其余 142 个是上限，含数据库 ping。55 个非只读工具全部留在旧路径。发布前按服务逐项留存已获许可的测试账号、最小范围、分页与空结果、越权拒绝、撤销后复查、版本和日期的脱敏验收记录。
