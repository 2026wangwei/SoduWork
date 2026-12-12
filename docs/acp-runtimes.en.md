# Connect an ACP runtime

[简体中文](acp-runtimes.md) · **English** · [Documentation](README.md)

In **Settings → Engine Management → Agent**, select the machine that will run the task. Each card installs, configures and tests the runtime on that machine. A remote Runner uses its own operating-system account for vendor configuration.

1. When the card offers **Install**, click it and wait for the download and installation to finish. SoduWork keeps the pinned release in its own installation directory. If the card shows installation instructions or platform information, follow the vendor guide for the selected machine and make the ACP executable discoverable by the Runner. If you change the Runner’s startup environment, restart that Runner and refresh detection. MuseApp offers service configuration instructions.
2. Open **Details** for the account or model setup. If a terminal command is shown, run it on the selected machine as the same operating-system user as the Runner. It uses the actual executable path, including for CLIs installed in a private directory. For an ACP-only bridge, authenticate through the underlying vendor CLI or service.
3. Run the card’s test. It sends a short request to the vendor model and checks the reply, and may use vendor credits. Detection confirms that the executable was found. A successful test confirms that the selected machine completed a model turn.

## Providers and launch commands

The reference version of Multica registers 31 provider families and the Oh My Pi derivative. SoduWork already supports Pi, Codex, OpenCode, Qwen Code, DeepSeek Harness and Kimi. The table lists the 26 additional adapters. The trusted catalog records executable aliases, arguments, provider links and installation hints. [Multica provider families](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/agent.go) · [Multica derivatives](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/builtin_runtimes.go) · [ACP registry](https://github.com/agentclientprotocol/registry/tree/1f3a1d816f7290fedc0320615d65dd657589f1c0) · [SoduWork catalog](../hub-backend/app/agent_catalog.json)

| Runtime | SoduWork ID | Installation | ACP entry point |
| --- | --- | --- | --- |
| Claude Code ACP | `claude-acp` | Private npm | `claude-agent-acp` |
| CodeBuddy Code | `codebuddy` | Private npm | `codebuddy --acp` |
| GitHub Copilot CLI | `copilot` | Private npm | `copilot --acp` |
| Cursor Agent | `cursor` | Native release | `cursor-agent acp` |
| Devin CLI | `devin` | Native release | `devin acp` |
| DimCode | `dim` | Private npm | `dim acp` |
| Factory Droid | `droid` | Private npm | `droid exec --output-format acp-daemon` |
| Grok Build | `grok` | Private npm | `grok agent stdio` |
| Kiro CLI | `kiro` | Vendor installer | `kiro-cli acp` |
| Muse Code | `muse` | Native release | `muse acp` |
| Qoder CLI | `qoder` | Private npm | `qodercli --acp` |
| Amp | `amp` | Vendor installer | `amp-acp` |
| Google Antigravity | `antigravity` | Native release | `agy acp --process-per-session` |
| MiniMax Code | `mcode` | Private npm | `mcode acp` |
| OpenClaw | `openclaw` | Private npm | `openclaw acp` |
| Hermes Agent | `hermes` | Vendor installer | `hermes acp` |
| Reasonix | `reasonix` | Private npm | `reasonix acp` |
| Qoder CLI CN | `qoderclicn` | Private npm | `qoderclicn --acp` |
| TRAE CLI | `traecli` | Vendor installer | `traecli acp serve` |
| QwenPaw | `qwenpaw` | Vendor installer | `qwenpaw acp` |
| ZeroClaw | `zeroclaw` | Vendor installer | `zeroclaw acp` |
| Oh My Pi | `omp` | Vendor installer | `omp acp` |
| CodeArts Agent | `codearts` | Vendor installer | `codearts acp` |
| DevEco Code | `deveco` | Private npm | `deveco acp` |
| ZCode | `zcode` | Vendor installer | `zcode-acp-server` |
| MuseApp | `museapp` | Service setup | Bundled receptionist v1 bridge |

Of these 26 adapters, 12 provide pinned npm installs, four offer native installs on platforms with a cataloged release, nine use vendor installation instructions, and MuseApp connects to an existing service. Native installation verifies the release SHA-256. Muse Code has native packages for macOS, Linux and Windows on x64 and arm64. Cursor Agent, Devin CLI and Google Antigravity have native packages for Windows x64 and arm64. Other platforms can open the vendor guide from the card.

Among the platform-limited npm recipes, Copilot, Droid, Grok and Reasonix ship x64 and arm64 packages for all three systems. DimCode ships both architectures for macOS and Linux, and x64 for Windows. DevEco Code ships both architectures for macOS and x64 for Windows. Other recipes follow the publisher’s Node.js and host prerequisites. The source link in the card provides the installation requirements.

Claude ACP uses the Claude Code login or API configuration and needs Git on Windows. The MiniMax npm package provides `code-acp` and may download `mcode` on first launch. The international and Chinese editions of Qoder use separate npm packages and accounts. Set up and start the Gateway before using OpenClaw. Amp and ZCode each require their own host program and an ACP bridge. Muse Code uses the vendor’s experimental ACP mode.

Sign in to Cursor in a terminal on the execution machine. When Cursor advertises `cursor_login`, the Runner reuses that sign-in through ACP before creating or resuming a session. [ACP authentication](https://agentclientprotocol.com/protocol/v1/authentication)

MuseApp runs remotely. Set `SODUWORK_MUSEAPP_ENDPOINT` on the Runner host to the receptionist base URL and, when required, supply `SODUWORK_MUSEAPP_TOKEN` in that host's environment. The bridge checks protocol version 1, accepts HTTPS or loopback HTTP, and forwards text prompts. The remote service needs its own files and account access. The local working directory identifies the session for resume. Test first against a disposable remote task. [Receptionist protocol](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/museapp.go)

## Add a provider

1. Confirm the provider's stdio ACP executable and argument vector. Verify the protocol version with `initialize`, then test session creation, prompt updates, completion and cancellation. Advertise resume and tool capabilities only when the provider implements them. [ACP protocol](https://agentclientprotocol.com/protocol/v1/initialization)
2. Add the stable ID, display name, transport, model ownership, goal support, access-control declaration, executable names, arguments and installation source to the shared catalog. Use `runner.adapter: acp`, `modelMode: account` and `install.probe: acp` for account-backed ACP providers. Verify the publisher, `pkg`, pinned `version`, executable and any `platforms` constraints for private npm installs. For native installs, put each platform’s fixed HTTPS release URL, SHA-256 and entry point in `nativeRelease`. Other distributions need a vendor link and manual instructions. Set `accountArgs` when the same executable supports interactive login or configuration. Keep credentials in the vendor account store or the execution host environment. Validate unified access modes and native goals separately.
3. Desktop startup creates a Cordis plugin for each catalog adapter. The registry owns sessions, detects duplicate IDs and prevents unloading a live adapter. The same catalog drives Hub and Runner discovery. For a private executable, use **Connect a new Agent runtime** with a separate `custom-` ID. [Desktop assembly](../client/main/agent-runtime/cordis-host.js) · [Custom setup example](codebuddy-acp.en.md)
4. Add the local icon and its pinned source, license and digest to the brand inventory. Register the display name in the desktop brand table and the history sidebar fallback so that saved chats retain their runtime label during minimal startup. Run the catalog, Runner lifecycle and desktop integration checks. Use isolated accounts to record which provider versions completed a real turn. [Brand inventory](../client/assets/agent-brands/sources.json) · [Desktop brands](../client/components/panels/agent-brand.js) · [History sidebar](../client/components/workspace/workspace-chat-list.js)

From `hub-backend/`, run `python -m unittest test_agent_catalog test_acp_process_lifecycle test_museapp_acp` in the activated development environment. From `client/`, run `npm test`. Fixture tests cover routing and protocol behavior. Each vendor's credentials, service availability and live billing are separate acceptance conditions.
