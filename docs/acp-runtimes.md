# 接入 ACP 执行底座

**简体中文** · [English](acp-runtimes.en.md) · [文档](README.zh-CN.md)

在 **设置 → 引擎管理 → Agent** 中，找到目标执行机上的底座卡片。

1. 点击 **装上**，SoduWork 会打开新的本机 Pi 对话，并将所选执行机和底座填入提示词。发送这条提示词，查看会话中的安装卡。在普通对话中讨论安装不会触发托管安装作业。
2. 核对安装卡上的机器、安装方式和运行时版本，点击 **确认安装** 才会开始下载。卡片显示进度，并在安装完成后重新探测。卡片显示 **安装说明** 或 **平台说明** 时，请按厂商指南安装，再在目标 Runner 上重新探测。MuseApp 使用 **配置服务**。
3. 底座需要账号或模型配置时，在目标执行机上用运行 Runner 的系统账号操作。如果卡片提供终端命令，可直接复制。只提供 ACP 桥的底座通过对应厂商 CLI 或服务完成登录。
4. 准备好后点击 **运行实测**。测试会发送简短请求并核对回复，可能消耗厂商额度。安装结果和实测结果分别记录。重开会话会显示上次记录的结果，可点击 **重新检查** 查看当前状态。

## 底座和启动命令

本次对照的 Multica 版本注册了 31 个底座系列及衍生底座 Oh My Pi。SoduWork 已支持 Pi、Codex、OpenCode、Qwen Code、DeepSeek Harness 和 Kimi。下表列出新增的 26 个适配器。共享目录记录了程序别名、参数、厂商链接和安装提示。[Multica 底座清单](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/agent.go) · [Multica 衍生底座](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/builtin_runtimes.go) · [ACP 注册表](https://github.com/agentclientprotocol/registry/tree/1f3a1d816f7290fedc0320615d65dd657589f1c0) · [SoduWork 共享目录](../hub-backend/app/agent_catalog.json)

| 底座 | SoduWork 标识 | 安装方式 | ACP 入口 |
| --- | --- | --- | --- |
| Claude Code ACP | `claude-acp` | 私有 npm | `claude-agent-acp` |
| CodeBuddy Code | `codebuddy` | 私有 npm | `codebuddy --acp` |
| GitHub Copilot CLI | `copilot` | 私有 npm | `copilot --acp` |
| Cursor Agent | `cursor` | 原生发行包 | `cursor-agent acp` |
| Devin CLI | `devin` | 原生发行包 | `devin acp` |
| DimCode | `dim` | 私有 npm | `dim acp` |
| Factory Droid | `droid` | 私有 npm | `droid exec --output-format acp-daemon` |
| Grok Build | `grok` | 私有 npm | `grok agent stdio` |
| Kiro CLI | `kiro` | 厂商安装 | `kiro-cli acp` |
| Muse Code | `muse` | 原生发行包 | `muse acp` |
| Qoder CLI | `qoder` | 私有 npm | `qodercli --acp` |
| Amp | `amp` | 厂商安装 | `amp-acp` |
| Google Antigravity | `antigravity` | 原生发行包 | `agy acp --process-per-session` |
| MiniMax Code | `mcode` | 私有 npm | `mcode acp` |
| OpenClaw | `openclaw` | 私有 npm | `openclaw acp` |
| Hermes Agent | `hermes` | 独立 Python 环境 | `hermes acp` |
| Reasonix | `reasonix` | 私有 npm | `reasonix acp` |
| Qoder CLI CN | `qoderclicn` | 私有 npm | `qoderclicn --acp` |
| TRAE CLI | `traecli` | 厂商安装 | `traecli acp serve` |
| QwenPaw | `qwenpaw` | 独立 Python 环境 | `qwenpaw acp` |
| ZeroClaw | `zeroclaw` | 厂商安装 | `zeroclaw acp` |
| Oh My Pi | `omp` | 原生发行包 | `omp acp` |
| CodeArts Agent | `codearts` | 厂商安装 | `codearts acp` |
| DevEco Code | `deveco` | 私有 npm | `deveco acp` |
| ZCode | `zcode` | 厂商安装 | `zcode-acp-server` |
| MuseApp | `museapp` | 服务配置 | 内置 receptionist v1 协议桥 |

这 26 个适配器中，12 个使用私有 npm 包，5 个在支持的平台使用原生发行包，2 个使用托管 Python 环境，6 个按厂商指南安装，MuseApp 连接已部署的服务。每个 npm 底座有独立包目录。SoduWork 为这些底座提供 Node.js 22.23.3，其中 OpenClaw 使用 Node.js 24.18.0。Hermes Agent 和 QwenPaw 各自使用基于 Python 3.12.15 的独立虚拟环境。同版本解释器可以复用经过校验的下载。包和虚拟环境归各底座所有。远程 Runner 在自己的机器上准备文件。

原生发行包在安装时校验 SHA-256。Muse Code 和 Oh My Pi 提供 macOS、Linux、Windows 的 x64 和 arm64 包，Oh My Pi 的独立程序自带 Bun。Cursor Agent、Devin CLI、Google Antigravity 提供 Windows x64 和 arm64 原生包。目标机器可用的发行包以卡片为准。厂商认证、凭据和远程服务仍由厂商程序及运行 Runner 的系统账号管理。

在有平台限制的 npm 配方中，Copilot、Droid、Grok 和 Reasonix 提供上述三个系统的 x64 和 arm64 包。DimCode 提供 macOS 和 Linux 的两种架构及 Windows x64。DevEco Code 提供 macOS 两种架构及 Windows x64。其他平台依赖可从卡片的厂商来源链接查询。

Claude ACP 在 Windows 上需要 Git，并沿用 Claude Code 登录或 API 配置。MiniMax 的 npm 包提供 `code-acp`，首次启动可能下载 `mcode`。Qoder 国际版与中国版使用独立的 npm 包和账号。OpenClaw 需先配置并启动 Gateway。Amp、ZCode 还需要各自的主程序和 ACP 桥。Muse Code 使用厂商实验性 ACP 模式。

Cursor 需要先在执行机终端完成登录。Cursor 宣告支持 `cursor_login` 时，Runner 会在创建或恢复会话前通过 ACP 复用这次登录。[ACP 认证协议](https://agentclientprotocol.com/protocol/v1/authentication)

MuseApp 在远端执行。请在 Runner 主机环境中将 `SODUWORK_MUSEAPP_ENDPOINT` 指向 receptionist 服务地址，需要认证时再设置 `SODUWORK_MUSEAPP_TOKEN`。内置协议桥验证服务协议版本 1，支持 HTTPS 和仅限回环地址的 HTTP，向远端发送文本请求。远端服务需要准备自己的文件和账号权限。本地工作目录用于识别和恢复会话。首次连接时请使用可丢弃的远端任务验证。[Receptionist 协议](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/museapp.go)

## 新增底座

1. 从厂商文档核对 stdio ACP 程序及每一个启动参数。用 `initialize` 核对协议版本，再验证建立会话、发送提示、接收流式更新、完成和取消。恢复会话和工具能力应按厂商实际支持情况声明。[ACP 协议](https://agentclientprotocol.com/protocol/v1/initialization)
2. 在共享目录填写稳定标识、显示名称、传输方式、模型归属、目标模式、权限能力、程序名、参数和安装来源。账号型 ACP 底座用 `runner.adapter: acp`、`modelMode: account`、`install.probe: acp`。私有 npm 安装需核实发布方、`pkg`、固定 `version` 和包提供的命令，需要时填写 `platforms`。原生安装在 `nativeRelease` 中声明各平台的固定 HTTPS 发行包、SHA-256 和入口。其他安装方式提供厂商链接和手动步骤。能通过同一程序完成登录或配置时，用 `accountArgs` 声明参数。凭据由厂商账号存储或执行机环境提供。统一权限与原生目标模式需单独验证。
3. 桌面端启动时为目录中的适配器创建 Cordis 插件。注册表管理会话、检查标识冲突并阻止卸载仍有会话的底座。Hub 和 Runner 读取同一份目录。私有程序可以在 **接入新底座** 中使用独立的 `custom-` 标识注册。[桌面插件装配](../client/main/agent-runtime/cordis-host.js) · [自定义接入示例](codebuddy-acp.md)
4. 添加本地图标，并在品牌资源清单记录固定版本来源、许可证和文件摘要。在桌面品牌表和历史侧栏的备用名称表登记显示名称，确保精简启动时也能辨认历史会话的底座。运行目录校验、Runner 生命周期和桌面集成测试。使用隔离账号记录完成过真实对话的厂商版本。[品牌资源清单](../client/assets/agent-brands/sources.json) · [桌面品牌表](../client/components/panels/agent-brand.js) · [历史侧栏](../client/components/workspace/workspace-chat-list.js)

在已激活开发环境的 `hub-backend/` 下运行 `python -m unittest test_agent_catalog test_acp_process_lifecycle test_museapp_acp`，在 `client/` 下运行 `npm test`。夹具测试验证协议和派发流程，厂商账号授权、在线服务和真实计费需另行验收。
