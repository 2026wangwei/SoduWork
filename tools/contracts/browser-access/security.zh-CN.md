# 网页连接器 P1.7 安全试点

**简体中文** · [English](security.md) · [浏览器回放](README.zh-CN.md) · [架构决策](../../../docs/superpowers/plans/connector-platform/browser-access.zh-CN.md)

**适用范围**　默认关闭的源码试点，只能连接随附的 PPM 缺陷表和 ERP 采购网格。用户登录真实业务系统的行为尚未验收。请勿在测试浏览器或聊天里输入真实密码、验证码或网站令牌。

## 谁能看到什么

| 数据 | 本机处理 | 保存及对外发送 |
| --- | --- | --- |
| 登录表单、密码、验证码、Cookie | 有登录标记、输入框、表单、可编辑区或嵌入框架时停止，不读取输入值。没有 Cookie 或网络拦截权限 | 连接器不采集、不保存、不交给模型。此保证只覆盖本次试点的连接器路径 |
| 合成账号 A 或 B | 扩展和本机宿主核对，桌面端复核 | 默认本轮使用。用户单独勾选时，加密记住账号绑定。账号不进模型 |
| 编号、状态、可选业务日期 | 扩展预览，用户确认后经加密通道送到本机宿主做去重和统计 | 本机宿主不把逐行记录写入连接器存储，也不把行交给桌面或模型 |
| 状态汇总、时间范围和分页标记 | 桌面单独展示发给模型的统计。勾选日期后仅对所选记录中的示例周提供计数 | 只有策略匹配且用户同意，Pi 才可通过工具读取。工具结果和回答可能写入对话历史并进入后续模型上下文 |
| 测试浏览器配置 | 临时目录含本地演示来源、扩展副本、宿主注册和浏览器自身文件 | 正常退出时清理。浏览器配置、系统崩溃转储和聊天历史不属于绑定保险库的加密范围 |

**加密边界**　[账号绑定](../../../client/main/connector-platform/browser-pins.cjs)只允许站点、合成账号和版本信息。用户勾选后沿用[现有保险库](../../../client/main/personal-connectors/vault.cjs)，按 SoduWork 账号、设备环境和用途隔离。AES-256-GCM 用于内容，系统安全存储保护数据密钥。密钥库锁定、不支持加密或返回 basic_text 时不降级为明文。没有历史绑定时可以只用本轮并跳过保存。无法读取已有绑定或用户要求保存却失败时停止本次交付。同一个 SoduWork 账号下，修改任一站点的绑定都会使两站已有的读取授权失效。

**交付后的限制**　测试中确实能在 Pi 持久化对话中找到用户允许的统计结果。它们可能按模型提供商或会话自身策略留存。撤销会阻止新读取和缓存重取，不能收回已展示或已发送的内容。业务统计本身如需保密，请选择「不发送」，改用[本机预览](README.zh-CN.md)。允许后，用户提问原文也会发给模型。试点会拦截常见登录字段和网址，请勿把凭据粘贴到聊天中。连接器对网页的列限制不能保护用户主动提交的普通聊天内容。

## 范围与绑定管理

启用源码试点后，在「我的连接器 → 从网页连接」查看模型策略是否已配置、复制提问、刷新状态或忘记绑定。该入口不接收网址或凭据。忘记绑定时会使同用户其他站点的在途共享一并失效，已保存的其他站点绑定保留。

PPM 的发现日期和五个状态与离线验收台一致。待验证单独统计，未解决公式未知。ERP 按申请日期统计。两站读取器、弹窗与本机宿主分别核对合成行权限。ERP 样例两种账号都有记录，无法核对的空页会被拒绝。桌面只获取受限汇总与用于本机核对的站点、合成账号。

## 使用和控制

1. 从源码运行，准备 [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) 和已安装的桌面开发依赖。使用单独的测试账号和数据目录。参照[回放说明](README.zh-CN.md)放置浏览器，或用 `CHROME_FOR_TESTING` 指定可执行文件。内置适配只认识两处临时回环地址，不接收网址、外部脚本或用户浏览器配置。
2. 桌面启动前开启只读总开关 `SODUWORK_CONNECTOR_READS=1` 和独立开关 `SODUWORK_BROWSER_READS=1`，并指定 `SODUWORK_BROWSER_MODEL_POLICY`。每条策略精确匹配一个站点、当前模型 ID 和提供商 ID。未声明提供商用空字符串，空字符串不通配。以下仅是回归使用的模拟模型标识。允许列表缺失、格式错误或未匹配时不进入共享。仅凭模型名称或本地配置标志无法证明请求没有出网。
3. 在 Pi 普通对话输入「查询 #webppm 当前视图的缺陷统计」或「查询 #weberp 当前采购订单的审批状态」。先核对桌面弹窗，再打开验证页。选择合成账号，点击扩展，核对本机预览。确认只会把汇总和待核对的账号交给桌面。
4. 桌面再次列出统计、范围及接收模型。默认操作为「不发送」。可选择「仅本轮允许」，另行勾选是否记住账号。后续换账号须先在首个弹窗选择「忘记绑定」，该轮随即结束。记住绑定不免除任何后续确认。
5. 停用 `connector-browser-reads` 或其依赖 `connector-reads` 可在运行时撤销。重启时关闭浏览器独立开关即可移除试点。聊天总开关 `SODUWORK_CHAT_CONNECTOR_READS=0` 优先。当前没有 Hub 侧模型策略编辑器，DSH、Runner、技能、插件和后台任务不继承此授权。

~~~json
[
  {"site":"ppm","model":"browser-fixture","provider":""},
  {"site":"erp","model":"browser-fixture","provider":""}
]
~~~

## 信任边界

- [扩展通道](extension/secure-channel.mjs)和[本机宿主](native/host.cjs)使用一次连接的临时 P-256 密钥、HKDF-SHA256 和双向独立的 AES-256-GCM 密钥。握手公开版本和临时公钥。验证模式、帧序和认证标签，不接受明文回退。加密完成后再次核对文档和账号。一次性回执与最终交付票据不能跨连接使用。
- [桌面交付](pilot.mjs)使用受限临时目录中的一次性 Unix 域套接字。桌面每次生成独立的临时密钥，经专用测试浏览器子进程环境传递。[本机发送端](native/delivery.cjs)只封装汇总、站点和合成账号。身份边界仍依赖 Chrome 的扩展登记、受信任的本机程序及启动环境。具备同用户进程检查或本机程序替换权限的攻击者不在此验证范围。
- [Cordis 插件](../../../client/main/connector-platform/browser-pilot.cjs)复用桌面根和[只读宿主](../../../client/main/connector-platform/read-host.cjs)。单次验证与授权最长 120 秒，本机调用最长 15 秒。停止本轮或切换模型、账号、会话、策略、窗口、插件会阻止交付。模型只可调用[固定的统计投影](../../../client/main/connector-platform/browser-reader.cjs)，不能传网址、脚本、编号或任意筛选条件。

## 独立验收

下列命令在仓库根目录运行。测试使用私有临时目录，真实 Chrome for Testing、Electron、Cordis 和 Pi 进程。系统密钥包装、桌面弹窗回答和回环模型服务采用测试替身。Electron 主进程与 Pi 工作进程分别验收。测试未使用真实厂商模型、企业 SSO 或系统钥匙串。

~~~sh
node --test client/tests/connector-browser-*.test.cjs
node --test tools/contracts/browser-access/native/host.test.cjs tools/contracts/browser-access/pilot.test.mjs tools/contracts/browser-access/redirect.test.mjs
node tools/contracts/browser-access/replay.mjs
node tools/contracts/browser-access/electron.e2e.cjs
node --test client/e2e/connector-browser-pilot.cjs
~~~

| 验收项 | 观察结果 |
| --- | --- |
| 浏览器回放 | 100 轮允许，270 条次，600 个加密业务帧。70 个停止场景和 10 个登录或凭据风险场景均被拦截 |
| [Electron](electron.e2e.cjs) | 隐藏窗口、真实浏览器和本机进程，PPM 星图首屏周内发现 3 条，撤销后在途、缓存和新读取均被拒绝 |
| [Pi 请求检查](../../../client/e2e/connector-browser-pilot.cjs) | 每站允许后向本机模拟模型发出 5 次对话请求，完成 search、describe、call、result。两站拒绝、等待中取消、提问带 OTP 字段均为 0 次，未残留读取授权 |
| [输出核查](../../../client/e2e/connector-browser-pi.cjs) | 校验完整工具回包，对模拟模型请求正文、会话快照、工作进程输出、临时桌面存储及持久化对话检查私密标记。未发现测试原始行、网页账号、站点来源或通道密钥 |

下一步须另验真实站点许可、网站身份与权限、签名安装和更新、真实操作系统密钥服务、崩溃转储及会话留存策略。正式 PPM MCP 的组织凭据与个人授权要求不变。合成适配目录已支持独立审核，不授权桌面执行。

## 可选的登录网址验证

[跳转回归](redirect.test.mjs)只用本机页面。测试增加第三个回环来源，模拟登录过期。两站均验证旧预览和原轮授权失效，返回业务页须重新确认。身份页的扩展脚本注入、业务读取和本机调用均为 0。另覆盖了无效网址和返回 HTML 的 404 页面。

[check-login.mjs](check-login.mjs) 是独立联网的开发者命令，仅用于获准打开的登录网址。在测试终端将 `SW_VERIFY_LOGIN_PAGE` 设为完整的小写 HTTPS 地址，路径限 `/login` 或 `/login/`，不带账号密码、显式端口、查询参数或片段。随后在仓库根目录执行 `node tools/contracts/browser-access/check-login.mjs`。桌面开关不会启动此命令。

验证浏览器使用临时配置，不注册本机宿主，不传试点密钥，不沿用个人会话。目标站点会收到正常访问，页面可加载自身资源。驱动仅在隔离环境通过 Performance API 核对主文档导航状态，不读取表单、DOM、请求头或 Cookie。扩展按原有回环站点清单判断。驱动复核活动标签和文档后只输出 HTTP 状态、拒绝结果和计数。切换文档、跳转到其他地址或出错均不能计为通过。

本次指定的 PPM 登录网址返回 HTTP 200，扩展返回 `SCOPE_DENIED`，扩展脚本注入、业务读取、本机派发均为 0。仅证明此地址的拒绝行为。登录流程、站点许可、登录后页面结构和业务查询仍待验收。
