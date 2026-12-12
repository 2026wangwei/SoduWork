# Connect an ACP runtime

[简体中文](acp-runtimes.md) · **English** · [Documentation](README.md)

Open **Agent Management**, select a runtime and follow its installation instructions on the machine running SoduWork Runner. Sign in to the vendor CLI under the same OS account that runs the Runner. Make its ACP executable available on that process's PATH, reopen the desktop after changing PATH, and refresh detection. Run the explicit probe before sending work. Account-backed adapters use the provider's account and model selection. A detected executable alone establishes neither authentication nor model availability.

## Providers and launch commands

The reference version of Multica registers 31 provider families and the Oh My Pi derivative. SoduWork already supports Pi, Codex, OpenCode, Qwen Code, DeepSeek Harness and Kimi. The table lists the 26 additional adapters. The trusted catalog records executable aliases, arguments, provider links and installation hints. [Multica provider families](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/agent.go) · [Multica derivatives](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/builtin_runtimes.go) · [ACP registry](https://github.com/agentclientprotocol/registry/tree/1f3a1d816f7290fedc0320615d65dd657589f1c0) · [SoduWork catalog](../hub-backend/app/agent_catalog.json)

| Runtime | SoduWork ID | ACP entry point |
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
| MuseApp | `museapp` | Bundled receptionist v1 bridge |

Claude Code, Amp and ZCode use separately installed ACP adapters. The new Claude ID preserves the identity of archived sessions from the retired integration. OpenClaw needs its configured Gateway. Muse Code uses its experimental ACP mode. MiniMax also supports the `code-acp` executable. Platform support and vendor sign-in requirements vary by distribution.

MuseApp runs remotely. Set `SODUWORK_MUSEAPP_ENDPOINT` on the Runner host to the receptionist base URL and, when required, supply `SODUWORK_MUSEAPP_TOKEN` in that host's environment. The bridge checks protocol version 1, accepts HTTPS or loopback HTTP, and forwards text prompts. The remote service needs its own files and account access. The local working directory identifies the session for resume. Test first against a disposable remote task. [Receptionist protocol](https://github.com/multica-ai/multica/blob/3c698f62708d1da6329e763fc1d22a18655df57d/server/pkg/agent/museapp.go)

## Add a provider

1. Confirm the provider's stdio ACP executable and argument vector. Verify the protocol version with `initialize`, then test session creation, prompt updates, completion and cancellation. Advertise resume and tool capabilities only when the provider implements them. [ACP protocol](https://agentclientprotocol.com/protocol/v1/initialization)
2. Add a reviewed entry to the shared catalog with a stable ID, display name, transport, model ownership, goal support, access-control declaration, executable names, arguments and installation source. A separately installed account provider uses `runner.adapter: acp`, `modelMode: account` and the manual installer. Keep credentials in the provider's account store or host environment. Unified access modes and native goals require independent verification.
3. Desktop startup creates a Cordis plugin for each catalog adapter. The registry owns sessions, detects duplicate IDs and prevents unloading a live adapter. The same catalog drives Hub and Runner discovery. For a private executable, use **Connect a new Agent runtime** with a separate `custom-` ID. [Desktop assembly](../client/main/agent-runtime/cordis-host.js) · [Custom setup example](codebuddy-acp.en.md)
4. Add the local icon and its pinned source, license and digest to the brand inventory. Register the display name in the desktop brand table and the history sidebar fallback so that saved chats retain their runtime label during minimal startup. Run the catalog, Runner lifecycle and desktop integration checks. Use isolated accounts to record which provider versions completed a real turn. [Brand inventory](../client/assets/agent-brands/sources.json) · [Desktop brands](../client/components/panels/agent-brand.js) · [History sidebar](../client/components/workspace/workspace-chat-list.js)

From `hub-backend/`, run `python -m unittest test_agent_catalog test_acp_process_lifecycle test_museapp_acp` in the activated development environment. From `client/`, run `npm test`. Fixture tests cover routing and protocol behavior. Each vendor's credentials, service availability and live billing are separate acceptance conditions.
