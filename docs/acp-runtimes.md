# 接入 ACP 执行底座

**简体中文** · [English](acp-runtimes.en.md) · [文档](README.zh-CN.md)

打开 **Agent 管理**，选择底座，按卡片提供的指引在运行 SoduWork Runner 的机器上安装。用运行 Runner 的系统账号登录厂商 CLI，把 ACP 程序加入该进程的 PATH。改过 PATH 后，重新打开桌面客户端并刷新检测。派发工作前，先点卡片上的测试按钮。账号型底座沿用厂商账号和模型选择。检测到程序后，账号授权和模型可用性仍需通过实际调用验证。

## 底座和启动命令

本次对照的 Multica 版本注册了 31 个底座系列及衍生底座 Oh My Pi。SoduWork 已支持 Pi、Codex、OpenCode、Qwen Code、DeepSeek Harness 和 Kimi。下表列出新增的 26 个适配器。共享目录记录了程序别名、参数、厂商链接和安装提示。[Multica 底座清单](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/agent.go) · [Multica 衍生底座](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/builtin_runtimes.go) · [ACP 注册表](https://github.com/agentclientprotocol/registry/tree/1f3a1d816f7290fedc0320615d65dd657589f1c0) · [SoduWork 共享目录](../hub-backend/app/agent_catalog.json)

| 底座 | SoduWork 标识 | ACP 入口 |
| --- | --- | --- |
| Claude Code ACP | `claude-acp` | `claude-agent-acp` |
| CodeBuddy Code | `codebuddy` | `codebuddy --acp` |
| GitHub Copilot CLI | `copilot` | `copilot --acp` |
| Cursor Agent | `cursor` | `cursor-agent acp` |
| Devin CLI | `devin` | `devin acp` |
| DimCode | `dim` | `dim acp` |
| Factory Droid | `droid` | `droid exec --output-format acp-daemon` |
| Grok Build | `grok` | `grok agent stdio` |
| Kiro CLI | `kiro` | `kiro-cli acp` |
| Muse Code | `muse` | `muse acp` |
| Qoder CLI | `qoder` | `qodercli --acp` |
| Amp | `amp` | `amp-acp` |
| Google Antigravity | `antigravity` | `agy acp --process-per-session` |
| MiniMax Code | `mcode` | `mcode acp` |
| OpenClaw | `openclaw` | `openclaw acp` |
| Hermes Agent | `hermes` | `hermes acp` |
| Reasonix | `reasonix` | `reasonix acp` |
| Qoder CLI CN | `qoderclicn` | `qoderclicn --acp` |
| TRAE CLI | `traecli` | `traecli acp serve` |
| QwenPaw | `qwenpaw` | `qwenpaw acp` |
| ZeroClaw | `zeroclaw` | `zeroclaw acp` |
| Oh My Pi | `omp` | `omp acp` |
| CodeArts Agent | `codearts` | `codearts acp` |
| DevEco Code | `deveco` | `deveco acp` |
| ZCode | `zcode` | `zcode-acp-server` |
| MuseApp | `museapp` | 内置 receptionist v1 协议桥 |

Claude Code、Amp 和 ZCode 需要单独安装对应的 ACP 适配器。Claude Code 使用新的底座标识，原有会话保留历史归属。OpenClaw 需要先配置 Gateway。Muse Code 使用厂商实验性 ACP 模式。MiniMax 也可以使用 `code-acp` 启动。各厂商的安装包支持平台和登录要求有所不同。

MuseApp 在远端执行。请在 Runner 主机环境中将 `SODUWORK_MUSEAPP_ENDPOINT` 指向 receptionist 服务地址，需要认证时再设置 `SODUWORK_MUSEAPP_TOKEN`。内置协议桥验证服务协议版本 1，支持 HTTPS 和仅限回环地址的 HTTP，向远端发送文本请求。远端服务需要准备自己的文件和账号权限。本地工作目录用于识别和恢复会话。首次连接时请使用可丢弃的远端任务验证。[Receptionist 协议](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/museapp.go)

## 新增底座

1. 从厂商文档核对 stdio ACP 程序及每一个启动参数。用 `initialize` 核对协议版本，再验证建立会话、发送提示、接收流式更新、完成和取消。恢复会话和工具能力应按厂商实际支持情况声明。[ACP 协议](https://agentclientprotocol.com/protocol/v1/initialization)
2. 在共享目录增加一项，填写稳定标识、名称、传输方式、模型归属、目标模式、权限能力、程序名、参数和安装来源。外部安装的账号型底座使用 `runner.adapter: acp`、`modelMode: account` 和手动安装方式。凭据保存在厂商账号存储或主机环境中。统一权限和原生目标模式需要单独验证后再启用。
3. 桌面端启动时为目录中的适配器创建 Cordis 插件。注册表管理会话、检查标识冲突并阻止卸载仍有会话的底座。Hub 和 Runner 读取同一份目录。私有程序可以在 **接入新底座** 中使用独立的 `custom-` 标识注册。[桌面插件装配](../client/main/agent-runtime/cordis-host.js) · [自定义接入示例](codebuddy-acp.md)
4. 添加本地图标，并在品牌资源清单记录固定版本来源、许可证和文件摘要。在桌面品牌表和历史侧栏的备用名称表登记显示名称，确保精简启动时也能辨认历史会话的底座。运行目录校验、Runner 生命周期和桌面集成测试。使用隔离账号记录完成过真实对话的厂商版本。[品牌资源清单](../client/assets/agent-brands/sources.json) · [桌面品牌表](../client/components/panels/agent-brand.js) · [历史侧栏](../client/components/workspace/workspace-chat-list.js)

在已激活开发环境的 `hub-backend/` 下运行 `python -m unittest test_agent_catalog test_acp_process_lifecycle test_museapp_acp`，在 `client/` 下运行 `npm test`。夹具测试验证协议和派发流程，厂商账号授权、在线服务和真实计费需另行验收。
