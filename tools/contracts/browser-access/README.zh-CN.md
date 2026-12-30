# 网页连接器验证

**简体中文** · [English](README.md) · [架构决策](../../../docs/superpowers/plans/connector-platform/browser-access.zh-CN.md) · [正式 PPM 基线](../../../docs/superpowers/plans/connector-platform/ppm.zh-CN.md)

**验证范围**　P0 验证 PPM 缺陷表和 ERP 采购网格的本机汇总。[P1.6 桌面试点](security.zh-CN.md)增加普通 Pi 对话的单轮读取，仅限源码运行，默认关闭。两项验证均使用 Chrome for Testing 和合成账号。请勿在浏览器或聊天里输入真实凭据。

## 复现 P0 本机演示

在仓库根目录运行。验证环境为 macOS arm64、Node.js 24.18.0 和 [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) 159.0.8154.112。请使用专用测试浏览器。可执行文件也可放在下列默认位置。无需 npm 安装、Hub、数据库、个人配置、密码或外网业务服务。

~~~sh
export CHROME_FOR_TESTING="$PWD/.local/browser-p0/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
node --test tools/contracts/browser-access/native/host.test.cjs
node tools/contracts/browser-access/replay.mjs
node tools/contracts/browser-access/replay.mjs --demo
~~~

最后一行可选。选择任一合成账号，在浏览器的扩展菜单中打开 SoduWork。勾选日期，点击「本机预览」，核对账号、字段、行数与记录，再点「仅本轮使用」。切换「演示场景」可查看分页、空表和拒绝路径。每次重新打开扩展都要重新选择。退出整个测试浏览器即可结束。

[启动器](lab.mjs)只在回环地址的两个临时端口提供静态页面。每次生成独立用户目录、扩展副本和仅允许该扩展 ID 的本机登记文件。测试控制使用子进程管道，未开放调试端口。浏览器直接加载的是临时副本，源目录不含可连接的站点地址。常规退出会清理临时目录。另在初始化和运行中分别发送 SIGINT，两个隔离测试目录均已清空。请勿把测试扩展、启动脚本或调试参数部署到生产环境。

## 本机回放结果

两站均为本地制作的业务样例。账号 A 和 B 分别有 5 条和 4 条，固定业务日期按 2026 年 12 月 14 日（含）至 21 日（不含）计算。账号 B 含 21 日边界记录。以下只列合成账号 A 的标准视图。

| 业务页 | 页面结构 | 当前页 | 示例周结果 |
| --- | --- | ---: | --- |
| [PPM 缺陷列表](fixtures/ppm.html) | HTML 表格 | 5 | 发现 4 条，待处理、处理中、待验证和已关闭各 1 条 |
| [ERP 采购订单](fixtures/erp.html) | ARIA 网格，列序不同 | 5 | 申请 4 条，其中当前待审批 2 条 |

- [浏览器回放](replay.mjs)通过 100 轮。两站各 50 轮，覆盖两个账号、状态必选与日期可选、标准页、分页首尾页、空表和恶意标题。共逐行比对 270 条次，允许路径每轮建立一次本机连接。预览和结果面板中的账号、日期、状态及合计与预期一致。预览阶段没有派发，实际消息中的行、字段、账号和汇总均符合[独立预期数据](fixtures/expected.json)。对照数据不由站点提供。
- 两站另有 70 个停止场景通过，并拦截了 10 个登录或凭据风险场景。每站覆盖同名表、重列、列漂移、未加载、虚拟列表、无账号、恶意状态、透明或被遮挡的字段、非法日期、重复行键、超限、非用户触发、账号切换后切回、页面变化、退出登录、错误来源与路径组合、超时、断桥、撤销、关窗、切到后台、重新加载和跨站导航至登录页。
- 当前[本机宿主测试](native/host.test.cjs)通过 13 项，覆盖分帧、畸形输入、调用方与站点核对、单次票据、重复提交、失效、撤销、日期区间及桌面交付。100 轮允许回放还核对了 600 个加密业务帧。
- 允许路径的页面 DOM 前后相同，未增加页面资源请求。两站 HTTP 服务收到的非预期请求为零。送往本机的行不含隐藏列、标题、供应商或负责人，未选择日期时也不含日期。所有结果均限定为所选范围。恶意标题没有增加本机调用。这组回放仅在本机执行，未接模型。

## 可复用的边界

1. [清单](extension/manifest.json)仅声明 activeTab、scripting 和 nativeMessaging。通过 [Chrome 扩展测试接口](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/)触发真实的扩展按钮。页面不能自行调用。只在匹配本轮站点和路径的活动标签页顶层文档执行。[扩展](extension/share.js)在用户选择字段后才做预览，确认后才开启[本机通信](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)。
2. [适配配置](extension/adapters.json)描述表名、列名、列序、编号前缀和状态枚举。[读取器](extension/reader.js)在隔离环境限定两套结构，遇到不确定情况停止。可见编号仅供本机去重。页面主体和记录来自合成页面，无法证明服务器身份、行级权限或网页内容的真实性。观察到其他分页会标记 partial，未见分页也始终返回 coverage=selection。
3. [本机宿主](native/host.cjs)每个端口只处理一次操作。begin 绑定请求并签发挑战，prepare 校验字段后丢弃逐行数据并保留汇总。试点还保留站点和合成账号供本机核对。commit 消耗回执并向扩展返回汇总。试点向桌面交付前还须复核文档并使用一次性票据。扩展在发送各业务请求和展示汇总前复核来源、文档、主体、变更标记和所选记录。已显示的结果无法通过撤销收回。限 100 行、16 KiB 每帧、弹窗最长 120 秒、确认后最长 15 秒。可见性规则仅适用于这两套简单布局。
4. [测试驱动](chrome.mjs)与页面、扩展和宿主分离。回放在测试弹窗中观察真实端口消息，成功路径原样转发。手工演示不注入测试观察器。测试工具可操作合成页面，扩展不负责登录、点击业务按钮、自动翻页或读取网络流量。

## PPM 离线验收台

使用上面的测试浏览器，在仓库根目录运行。每次生成报告都会在隔离的 Chrome 中重新验证合成页面、扩展和本机宿主。通过后才能得到报告。打开生成的 `.local/ppm-acceptance/index.html` 即可离线比较结果。JSON 中的 `observed` 按 `statusCodes` 的顺序记录各状态的条数。

~~~sh
mkdir -p .local/ppm-acceptance
node tools/contracts/browser-access/acceptance.mjs --html > .local/ppm-acceptance/index.html
node tools/contracts/browser-access/acceptance.mjs --json > .local/ppm-acceptance/acceptance.json
node --test tools/contracts/browser-access/acceptance.test.mjs tools/contracts/browser-access/native/acceptance.test.cjs
~~~

要手动操作，运行 `node tools/contracts/browser-access/acceptance.mjs --demo`。选择合成账号、产品、状态和页码，打开扩展，按需勾选「发现日期」，预览并确认。退出整个测试浏览器结束演示。[验收工具](acceptance.mjs)不接收网址或登录凭据，不能与桌面试点同时开启。报告只保留合成范围、计数和停止原因，不含行编号或通信票据。

| 可以复核的问题 | 操作和预期 |
| --- | --- |
| 两个账号首屏条数相同，能看见的记录也相同吗？ | 选星图、所有状态、第 1 页。不限日期时 A、B 都有 3 条。限定示例周后分别为 3 条和 2 条。B 无权选择新星 |
| 零条意味着页面为空吗？ | A 的星图第 2 页有 2 条，均在示例周外。A 的新星仅筛选待处理和处理中时，列表本身为空 |
| 页面在预览后改变怎么办？ | 更换账号、产品、页码或切换筛选后恢复原值，旧预览均失效。必须重新核对 |

这里沿用 PPM 接口说明中的 `OPEN`、`PROCESSING`、`PENDING_VERIFY`、`CLOSED`、`REJECTED` 五个代码。中文标签仅供演示。示例周按合成页面的发现日期计算，包含 2026 年 12 月 14 日至 20 日。只有待处理和处理中参与两项合计。接口说明没有给出缺陷创建时间及 `unresolvedBugCount` 的计算规则。每次仅覆盖所选页，不能据此回答产品上周新增或未解决总数。P0 压力回放保留另一组行。桌面 Pi 试点使用与本验收台相同的 PPM 合成页面和行权限检查。两条路径的授权相互独立。

[合成权限表](extension/selection.cjs)独立于页面。读取器在返回预览前核对可见编号、状态、所选日期与分页范围，弹窗和本机宿主分别复核。权限表只用于验证测试样本，真实访问仍需要站点授权与可信的服务端权限证据。7 个视图各测试两种日期选择，14 次汇总核对了 84 个加密业务帧。12 次范围异常、4 次预览失效和 1 次取消均未发起本机连接。该模式不向桌面、Hub 或模型交付数据。

## P1.7 作者回放与审核

参照[工具包](../connector-read/kit/README.zh-CN.md)生成和检查声明。运行 `hub-backend/.venv/bin/python -B tools/contracts/browser-access/hub-replay.py` 可在仓库根目录完成打包、分别解压、生成、浏览器回放和 Hub 发布与撤销测试。使用临时数据库，不写入任何个人绑定。网页目录和源码试点独立，不能通过上架启用桌面执行。

## 桌面试点

准备好桌面开发依赖后，参见[策略、验收命令与数据边界](security.zh-CN.md)。在普通 Pi 对话中指定 `#webppm` 或 `#weberp`。站点、模型和提供商须与显式策略匹配。先在 Chrome 预览所选字段，再在桌面单独确认统计和接收方。`view_summary` 工具只提供计数、所选范围及分页标记。勾选日期后，仅统计示例周内的记录并附日期范围。获准发送的结果可能保留在聊天历史中。

[桌面交付测试](pilot.test.mjs)通过 4 项。[Electron 专测](electron.e2e.cjs)验证本机交付和撤销。[Cordis 与 Pi 测试](../../../client/e2e/connector-browser-pilot.cjs)另用真实 Pi 工作进程和本机模拟模型验证两站。允许时每站发出 5 次模型请求，拒绝时均为 0 次。弹窗选择和系统密钥存储由测试替身模拟。

## 本机耗时基线

在仓库根目录执行 `node tools/contracts/browser-access/benchmark.mjs`。每站 20 个独立 Chrome 临时目录，每次首次运行后再触发两次扩展并核对汇总。冷启动计入创建目录、启动浏览器和选择合成账号，热调用从再次触发扩展开始。均以汇总显示完成为终点。自动点击不含人工核对时间，也不含 Hub、模型或真实网络耗时。

## 下一步与限制

另用[登录网址检查](security.zh-CN.md)确认了扩展拒绝读取 PPM 登录页。未访问 PPM 或 ERP 登录后的业务数据。实验未检测企业 SSO、多因素认证、反自动化规则或真实页面结构。已知 PPM 正式 MCP 仍要求组织与个人两类凭据。不得以网页路径替代被拒绝或撤销的授权。真实验收要先取得站点许可、测试租户和两种权限账号，再人工对照身份、产品、业务时区、状态口径和分页证据。

签名安装、更新、卸载、设备绑定和系统密钥库仍需独立验收。P1.7 只发布合成适配信息。真实站点审核和分发仍待验证，DSH 留到 P2。试点不提供生产驱动、持久授权或后台访问。
