[简体中文](README.zh-CN.md) · **English** · [MCP compatibility](mcp-compat.md) · [PPM](ppm.md) · [Verification](verification.md) · [Host boundaries](host-boundaries.md) · [REST example](rest.md) · [Author kit](authoring.md)

**Current delivery** includes the [combined direct kit](../../../../tools/connector-sdk/README.md), [REST and HTTP MCP access](../../../../tools/connector-network-runtime/README.md), [per-provider review order](builtin-governance.md) and [compatibility checks](verification.md). Portable declarations remain on `v1alpha1`. Earlier milestones describe the freeze, read limits and approvals of their specific hosts and declaration versions.

# SoduWork connector architecture for agents and programs

Use the [candidate builder](../../../../tools/connector-delivery/README.md) to verify the author kit and SDK together. An app can use `describeConnection(driver)` for database field definitions and `validateConfig(driver, env)` for local checks. Ask only for missing or invalid fields and collect secrets locally. Never send configuration values to the model. A live connection still depends on the target.

When a SQLite, MySQL or PostgreSQL tool advertises `transaction`, the caller can use `tx.call("query_sql", args)` to inspect pending changes. A query failure ends the transaction and prevents commit. Transactional PostgreSQL queries currently exclude tables with row-level security enabled.

**Independent applications and trusted plugins call database connectors directly.** The [direct SDK 0.5.0](../../../../tools/connector-runtime/README.md) takes only connection settings. The caller controls business permissions, confirmation and submission. The database account or filesystem controls access to the target. Discovery lists every supported tool. It gives no assurance that the account can run it. Move any 0.1.x restrictions to the caller or database account before upgrading.

The caller controls transactions for SQLite, PostgreSQL and MySQL. Since 0.3.0, use `begin()` followed by explicit commit or rollback, or `autocommit(change)` for one independent change. Direct `db.call("database_change", change)` requests for these drivers are rejected. SoduWork continues to commit each approved operation separately.

The Hub and desktop flows below apply to SoduWork-hosted calls. The host adapter preserves saved access limits and asks for confirmation before each Agent write.

**Primary acceptance criterion.** A new system on a supported protocol and authentication method should require only a declaration. A new protocol needs a trusted driver. Quick Setup generates the declaration, the host validates it and handles private settings and consent, and agents discover tools on demand. Keep local personal connections and reuse connectors across agent backends. Adding a supported service should require no changes to general chat, desktop core, Hub core or Runner.

The [shared product model](product-model.md) defines connectors, tools, configurations, instances and references. It adds provider filtering, domain search, identity and version hints, and generation and validation of shareable references. Catalog labels preserve execution permissions. Connections and credentials stay in their original execution domain.

> **P1.9 adds [business acceptance levels](quality.md) to the bundled catalog.** The P1.7 baseline and [six P1.8 read pilots](builtins.md) remain in place. The [59-provider inventory](builtin-inventory.md) separates evidence from account access. Offline trials only. Reads remain opt-in. See the [acceptance checklist](acceptance.md) and [test results](verification.md).

- [Hub review and publication](hub-review.md) covers single-stage managed MCP and synthetic browser review, version changes and emergency withdrawal. Browser publication updates metadata only.
- [Browser design](browser-access.md) covers the [P0 local replay](../../../../tools/contracts/browser-access/README.md) and the [P1.6 desktop pilot](../../../../tools/contracts/browser-access/security.md). The pilot is off by default and runs from source. Ordinary Pi chat can read an approved summary from the synthetic PPM table (`#webppm`) or ERP grid (`#weberp`) for one turn. The PPM login URL passed a separate denial check. Authenticated live reads remain unverified.
- **Current scope** includes [declaration checks](../../../../tools/contracts/connector-read/check.cjs), installation with declarations disabled by default, [local and managed grants, linked reads, upgrades and rollback](bindings.md). Local REST and MCP each passed tests with four caller types. Managed PPM is limited to ordinary Pi chat and requires both an organization credential and personal authorization.
- **Third-party delivery** uses the [offline kit](authoring.md) to generate a managed multi-tool draft from a complete redacted catalog and an explicit relationship plan. An operator checks separate schema digests. Quick Setup accepts an explicit set of independent personal-key reads. A local policy still approves only one tool at a time. Web documentation alone requires a catalog or a handwritten declaration. Trials with external people and live tenants remain open.
- **Public release checks remain open** for live PPM and Google sign-in, the full tool catalog, distribution signing and notarization, system key storage and native installs on other targets. Successful DSH calls belong to P2.

**The protocol remains a `soduwork.connector/v1alpha1` draft.** Only the internal trial scope is fixed. Reassess stability after independent onboarding. Reject earlier `v1` and `output.next` shapes without silent conversion.

## 1. Commitment for the connector release

**Agents and authorized programs consume connectors directly.** People set goals and permissions, resolve ambiguity and approve writes. With one valid binding and an active grant an agent can discover tools, validate arguments, read across multiple steps and explain the outcome without a management screen, manual tool selection, copied IDs or credentials.

For example, a person requests open or processing defects for the second product and details for the first defect. The agent finds reviewed business operations. The host resolves object references and preserves filters. Clarify ambiguous targets. Freeze builds and ask an external author to supply one declaration for a service covered by existing protocols and authorization. Vendors own business semantics. The platform owns trusted execution and authorization. After adding to-dos, a single product reference should also support a second independently authorized branch.

| Decision | P0 and P1 scope and acceptance targets | Next major release, P2 with DSH and Cordis |
|---|---|---|
| Machine API | P0 discovery from the first message, descriptions, controlled calls, executor projection, result references and actionable failures. P1 cross-turn relationships across four callers | DSH registration, subagent isolation and long-running recovery |
| MCP | P0 core tools for 2026-07-28 and legacy handshake revisions. P1 Client ID Metadata Documents | Subscriptions, complex interactions and async extensions on demand |
| Authors | Public specification, examples, offline validation, compatibility report, private import and version replacement. Studio and hand-written packages share one installer | Developer portal, distribution, review, signature revocation, executable driver SDK and sandbox |
| Individuals | Preserve drafts and “Check and install”. Multiple accounts and instances per definition. Encrypt locally by default and identify Hub execution | Cross-device governance and enterprise distribution. No automatic personal key sync |
| Extensions | Remote HTTP MCP, read-only REST/OpenAPI subset supported by the compiler and built-in database templates. Data-only declarations | Reviewed code, more protocols, controlled writes, events, attachments and orchestration |
| Callers | Local read access from chat, personal plugins, installed skills and app pages. Managed PPM limited to chat reads. Deny other callers | Independent managed grants, caller isolation, dedicated task and automation identities, cross-connector transfers |
| Agents and host | Use desktop Cordis for trusted services. Pi runs reads. Runner returns `UNSUPPORTED` before dispatch for matching new reads | Product-wide lifecycle, native DSH bundle, tool registration and scopes. Retain Pi and other ACP adapters |
| Compatibility | Maintain 59 built-ins and 221 tools. The host retains approvals and scopes. New read declarations have no write operations. Direct SQL callers own transaction boundaries | Migrate exceptions by family. Review bulk operations and further verification by driver. Plan public MCP Server and Open API separately |

**Three independent fixtures.** Managed PPM exercises 2025-06-18, dual credentials and references. A synthetic 2026-07-28 MCP service exercises per-request metadata, structured output and version selection. An [unregistered ERP](rest.md) covers REST/OpenAPI. Bind the last two locally and run both through all four callers. Their success cannot authorize managed PPM.

Authors need no Cordis dependency, DSH installation, Hub schema knowledge or per-agent package. Report missing protocols, signatures, identity exchange or unsafe schema projections with capability IDs, affected tools and required upgrades. Executable extensions require platform review and delivery.

## 2. Constraints in the code

The table preserves historical source references from `237a8e80` to `4be951f6`. P1.4 reviewed the changes through `1da80180`. See [host boundaries](host-boundaries.md) for the current wiring. `node tools/build-connector-catalog.cjs --check` reports 59 definitions and 221 tools, including the separately authorized queries for SQLite, MySQL and PostgreSQL.

| Area | Evidence | Change |
|---|---|---|
| Desktop | [`client/package.json:48,131–132`](../../../../client/package.json#L48) packages `@cordisjs/core@3.18.1`. [`client/main/agent-runtime/cordis-host.js:7–72`](../../../../client/main/agent-runtime/cordis-host.js#L7-L72) handles registration and disposal. [`pi-session-bridge.js:54–66,1234`](../../../../client/main/agent-runtime/pi-session-bridge.js#L54-L66) wires Pi and Runner | Use the existing Context for trusted services and adapters. Separate service, agent and turn lifetimes. No new daemon |
| Studio | [`client/main/mcp-studio-plugin.js:3–25`](../../../../client/main/mcp-studio-plugin.js#L3-L25) and [`skills/mcp-studio/scripts/mcp-config.cjs:9–89`](../../../../skills/mcp-studio/scripts/mcp-config.cjs#L9-L89) generate disabled drafts. `bundle` rejects login-based HTTP templates. [`client/main/conversation/connector-draft.cjs:24–55`](../../../../client/main/conversation/connector-draft.cjs#L24-L55) moves `authHint` into the summary while retaining the address in the body | Declare login requirements. Resolve destination and issuer through trusted instances. Keep login material out of packages |
| Installation | [`client/main/personal-plugins.js:579–593`](../../../../client/main/personal-plugins.js#L579-L593) checks installed versions and resource digests. [`client/main/personal-plugin-schema.cjs:290–305,348–358`](../../../../client/main/personal-plugin-schema.cjs#L290-L305) and [`hub-backend/app/services/plugin_manifest.py:64–79`](../../../../hub-backend/app/services/plugin_manifest.py#L64-L79) retain known fields only | Reuse preflight, confirmation, installation, version checks and export. Dispatch by format to prevent permission loss |
| Trust | [`hub-backend/app/services/connector_catalog.py:192–229`](../../../../hub-backend/app/services/connector_catalog.py#L192-L229) marks bundled definitions reviewed. [`skills/mcp-tools/connectors/api-definition.cjs:25–51,134–140`](../../../../skills/mcp-tools/connectors/api-definition.cjs#L25-L51) infers some GET/HEAD operations | Separate built-in, third-party and generated sources. Declarations request capabilities. Methods and remote annotations alone cannot establish safety |
| Local execution | [`client/main/platform-connections/runtime.cjs:92–108`](../../../../client/main/platform-connections/runtime.cjs#L92-L108), [`personal-connectors/vault.cjs:20–86`](../../../../client/main/personal-connectors/vault.cjs#L20-L86) and [`runner.cjs:6–52`](../../../../client/main/personal-connectors/runner.cjs#L6-L52) provide device scope, vault and private pipes. [`hub-backend/app/services/personal_connector.py:41–52,73–111`](../../../../hub-backend/app/services/personal_connector.py#L41-L52) creates revisions on save and projects tools | Keep local grants, execution and revision checks. Add Runner version negotiation and argument validation |
| Managed execution | [`hub-backend/app/services/managed_grants.py:36–65,147–168`](../../../../hub-backend/app/services/managed_grants.py#L36-L65) combines organization headers and user tokens. [`managed_execution.py:33–38,79–110,169–230`](../../../../hub-backend/app/services/managed_execution.py#L33-L38) rechecks instance and catalog. [`mcp_servers.py:717–774`](../../../../hub-backend/app/services/mcp_servers.py#L717-L774) and [`plugin_mcp_gateway.py:310–318`](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L310-L318) prevent mixed grants | Retain Hub policy and user consent. Extend supported types with strict checks. Keep chat tickets out of plugins and background tasks |
| Chat | [`client/main/conversation/connector-intent.cjs:51–144`](../../../../client/main/conversation/connector-intent.cjs#L51-L144), [`connector-routing.cjs:73–161`](../../../../client/main/conversation/connector-routing.cjs#L73-L161), [`connector-results.cjs:124–230`](../../../../client/main/conversation/connector-results.cjs#L124-L230), [`connector-write.cjs:9–73`](../../../../client/main/conversation/connector-write.cjs#L9-L73) and [`connector-sql-preview.cjs:59–133`](../../../../client/main/conversation/connector-sql-preview.cjs#L59-L133) contain service names, mail threads, Mongo and SQL dialects | Discover by declaration and follow result relationships. Move exceptions into adapters after parity tests. No PPM branches |
| MCP transport | [Hub HTTP](../../../../hub-backend/app/services/mcp_http.py#L29-L30) and the [Node bridge](../../../../skills/mcp-tools/scripts/mcp.mjs#L235-L241) retain initialization for existing connections. [Personal](../../../../client/main/personal-connectors/lease.cjs#L39-L42) and [Runner](../../../../hub-backend/app/services/runner_mcp_lease.py#L56-L63) bridges differ | Select protocol in outbound drivers. Evolve private bridges independently. See [MCP compatibility](mcp-compat.md) |
| Drivers | [`hub-backend/app/services/connector_database_drivers.py:60–86,116–143`](../../../../hub-backend/app/services/connector_database_drivers.py#L60-L86) registers trusted drivers and guards active instances against unload. [`skills/mcp-tools/connectors/runtime.cjs:42–77`](../../../../skills/mcp-tools/connectors/runtime.cjs#L42-L77) dispatches REST and special cases | Share capability descriptions and fixtures. Retain Python database, Node REST and Hub MCP implementations. No alternate route after revocation |

## 3. Architecture and dependencies

Connector Host unifies existing trusted modules. Installation and apps work without an agent session. Distinguish bridge disposal from process shutdown before moving Context ownership to desktop startup. Inject the restricted interface into the runtime bridge so closing an agent preserves the shared catalog. Only the application stops the root Context. Bridges release their own plugin scopes. Close and rebuild a bridge while the installer, apps and another session stay available. See [host boundaries](host-boundaries.md).

```mermaid
flowchart TB
  subgraph Sources["Authors and users"]
    A["Third-party declarations / Studio / built-in conversion"]
    B["Preflight · version pinning · dependencies"]
    A --> B
  end
  subgraph Consumers["Machine invocation"]
    Chat["Agent · chat / plugin / skill"] --> Adapt["Pi / Runner bridge / future DSH bundle"]
    App["Authorized app code"] --> Page["Origin- and version-bound API"]
  end
  B --> Def["Read-only definition catalog"]
  Adapt --> Discover["Host filters visible reviewed capabilities"]
  Discover --> Invoke["search · describe · call · result"]
  Owner["People · consent, clarification and write confirmation"] -.-> Gate["Host authorization and approvals"]
  Gate -.-> Invoke
  Page --> Invoke
  Def --> Invoke
  Invoke -->|Local| Local["Desktop vault + private Runner"]
  Invoke -->|Managed| Hub["Hub policy + grant store + Broker"]
  Local --> Driver["Reviewed protocols and authentication adapters"]
  Hub --> Driver
  Driver --> Systems["Database / REST / MCP"]
```

Drivers share an interface. Code and credentials stay within the selected trust domain. Desktop main and a controlled subprocess execute local requests. Hub rechecks and dispatches managed requests. Agents, apps, scripts and custom plugins receive no vault handles, generic network proxy or command execution. Hub administers policy, review, visibility and revocation. Personal listing and renaming add no Hub round trips. Deny requests when mandatory online checks fail or policy expires.

| Dependency | Stable contract | Internal implementation |
|---|---|---|
| Studio and authors → installer | Versioned data, configuration requirements, tool schemas, restricted result relationships, diagnostics | Extraction model, OpenAPI parser, package UI |
| Callers → service | Verified execution context, capability slots, permitted tools, projected results, error codes | IPC, Pi tools, MCP bridge, DSH registration |
| Service → trusted executor | Driver ID, protocol version, arguments, grant reference, resource revision, receipt | Node modules, Python drivers, pools, subprocesses |
| Executor → authentication and policy | Destination, principal, purpose, expiry, revocation | Vault, Hub mounts, OAuth refresh, signing |

DSH-only plugins would require DSH for every agent. A Cordis daemon adds another lifecycle and IPC boundary. Universal MCP wrapping duplicates local execution and approval handling. Keep direct in-process calls. Use MCP for remote services and compatible adapters.

## 4. Minimum public contract

### 4.1 Authors and installer

Import one data-only `connector.json`. Manage immutable versions and export public resources alongside declarations. Dispatch on `kind + apiVersion`. Test import, preflight, normalization, digest and export round trips. Reject unsupported versions. Preserve legacy `template: connector` handling without routing new packages through name-based grants.

- The [PPM declaration](ppm.connector.json) and [MCP read schema](../../../../client/main/connector-platform/mcp-read.schema.json) describe one proposed subset. Verify `id` ownership during installation against package origin. `driver` references a registered protocol. All `authNeeds` are required. The host chooses credential sources. `capabilities` maps capability requirements to tool sets. Reject missing or dangling links. Review the required `purpose` field before indexing it for agent discovery. `access` requests reads. Restrict `output` to typed fields, projections, object keys, links and consistency checks.
- First limit size and depth and reject duplicate keys, unknown fields, scripts, expressions, external references and dangerous properties. Then check tool uniqueness, capabilities, key types, links, sensitive outputs, versions and drivers. Finally verify service approval, live schema, risk and field permissions at execution. Pin the review digest. Schema validation alone grants no installation, activation or ticket. Record the author's request, [independent read review](host-boundaries.md) and user consent separately. Without evidence, save disabled definitions only. Never test by running a business tool. Bind approval to the portable definition, private target and principal, policy, inputs, outputs and driver revision. See [REST digests and counterexamples](rest.md).
- Return `{stage, code, path, requiredCapability, affectedTools}` with errors including `DRIVER_MISSING`, `AUTH_POLICY_REQUIRED` and `SCHEMA_UNSUPPORTED`. Support offline checks and synthetic trials. Runtime errors include `STALE_BINDING`, `SCOPE_DENIED`, `SCHEMA_CHANGED`, `AMBIGUOUS_TARGET` and `OUTCOME_UNKNOWN`. Omit raw configuration.
- Parse natural language, documents, addresses, snippets and database strings privately on device. Only safe fields and requirements reach the model. Generate disabled definitions and missing requirements. Keep “Continue connecting in chat” for legacy MCP drafts. New packages, plugins, skills and apps use “Check and install”. Clicking starts preflight. Show changes and permissions, request confirmation and allow later setup. See [`client/components/panels/chat-output-links.js:1014–1050,1134–1180`](../../../../client/components/panels/chat-output-links.js#L1014-L1050).
- Reviewed drivers define fields such as `{"field":"target","type":"httpsEndpoint","private":true,"required":true}`. Declarations may narrow choices. Collect private destinations, accounts and keys through trusted forms or browser login. Distinguish configured, reachable, identity verified and tool verified. Require reliable read evidence for success.

**P0.1 offline limits.** Run this command from the repository root with client dependencies installed. The check reads one declaration from standard input and emits one JSON report. Exit 0 means local checks passed. The declaration stays `enabled: false` with `AUTH_POLICY_REQUIRED` pending independent host review. Exit 1 indicates rejection and 2 indicates an interrupted check. The tool performs no installation, network request or agent communication. See [cross-language verification](verification.md).

```sh
node tools/contracts/connector-read/check.cjs < docs/superpowers/plans/connector-platform/ppm.product-only.connector.json
```

**Trying P0.2 installation.** Set `SODUWORK_CONNECTOR_IMPORT=1` before desktop startup. In My Connectors select Import connector declaration and open the [PPM single-tool fixture](ppm.product-only.connector.json) or [ERP fixture](erp.connector.json). Alternatively, explicitly request a portable read-only declaration in a local Connector Quick Setup conversation. After the turn finishes use Check and install on the artifact card. Studio accepts only the archived version of a `connector.json` the host recorded as created or changed during that turn. Manual import uses the native file picker. Both use the same [preflight](../../../../client/main/connector-platform/declaration.cjs).

Review the tools, driver, digest and required configuration. Each confirmation works once within five minutes. Installation rechecks the source, original bytes, page, account and directory generation. The desktop stores a disabled declaration in a separate local encrypted directory scoped to Hub, account and device. Ordinary installation rejects duplicate IDs. The separate upgrade path requires `SODUWORK_CONNECTOR_UPGRADES=1` and a fresh review. After a restart with import off, inspection and removal remain available. Installation collects no target or credential and creates no active connection, grant or Agent tool. Existing personal plugin packages and legacy drafts keep their current paths. Text screening can miss sensitive content. Origin and read-only evidence still need independent review.

### 4.2 Identity, scope and state

| Object | Identity or fields | Invariant |
|---|---|---|
| Definition | Source namespace, ID, SemVer, package digest | Reject changed content under one version. Separate built-ins |
| Driver | ID, protocol major, implementation version and integrity | Share trusted code. Isolate pools by user, instance, principal and grant revision |
| Instance | Origin, local or enterprise scope, unique ID, creation generation, definition digest | Names and tags aid selection. One MySQL definition serves multiple databases and accounts |
| Credential | Opaque vault reference, principal, rotation generation | Refresh advances rotation. Principal changes require rebinding |
| Tool | Definition, name, input/output digests, risk, resource limits | Discovery grants no access to new tools |
| Binding | Caller type, installation ID, version digest, slot → instance, security revision and tools | Host creates bindings and supplies identity, device, session and turn |
| Temporary state | Turn lease, result reference, write ID | Tickets expire each turn. References carry no authority. Persist deduplication separately |

Keep `connectionScope` tied to Hub origin, user and device. Encrypt and version local bindings. Update atomically with instances or recheck revisions and fail closed. Separate display and security revisions. Renaming preserves identity and forces fresh resolution. Recreation, environment changes, expanded permissions, account switches and policy changes revoke leases and references and require rebinding.

Check legacy `readRevision` on every use. Local saves regenerate it. Hub [`conversation_reads.py:34–40`](../../../../hub-backend/app/services/conversation_reads.py#L34-L40) hashes the device and row, so identical recreation can go undetected. Require explicit per-turn selection without reliable creation generations. Legacy [`mcp_servers.py:115–157`](../../../../hub-backend/app/services/mcp_servers.py#L115-L157) projects known fields and `enabledTools: []` can mean unrestricted access. Deny empty sets before legacy dispatch.

### 4.3 Interface for agents and programs

Expose these host operations as native tools or through a controlled bridge. Upstream MCP servers see only standard methods they support. Agents need no protocol versions, headers, deployment locations or secrets.

```ts
type Tool = { slot: string, tool: string }
type Summary = Tool & { capability: string, purpose: string }
type Link = { tool: string, parameter: string }
type Description = Summary & {
  inputSchema: object, outputSchema: object, effect: 'read',
  refInput?: string, links: Link[]
}
type Row = { data: Record<string, unknown>, ref?: string }
type Page = { resultRef: string, rows: Row[], next?: string }
type Failure = {
  ok: false, code: string,
  action: 'interact' | 'rediscover' | 'requery' | 'stop'
}
type Reply<T> = Promise<{ ok: true, value: T } | Failure>
interface AgentReader {
  search(query: string): Reply<Summary[]>
  describe(target: Tool): Reply<Description>
  call(request: Tool & {args: object, ref?: string, cursor?: string}): Reply<Page>
  result(resultRef: string): Reply<Page>
}
```

| Operation | Guarantees | Prohibitions |
|---|---|---|
| `search` | Filter a reviewed local index by visibility, rank by capability, approved terms and purpose, and return a bounded list. The host assigns logical binding slots | No remote fan-out, hidden instance disclosure or unreviewed descriptions |
| `describe` | Expand only the selected tool’s agent inputs, visible output, effect, reference requirement and authorized links. Bind the call to the same security revision | Schemas grant no rights. Omit remote prompts, defaults, credential fields and hidden links |
| `call` | Verify caller and binding, validate all arguments and resources, execute one logical operation, validate structured output and project rows. Wrap a single object in one row and return `rows: []` for an empty result | Prevent self-asserted identity, destination or credential overrides and substitution after denial |
| `result` | Recheck current identity, authorization and scope before returning a cached page. A managed lookup may contact the Hub. Deny if freshness cannot be established | Never repeat upstream business requests, return raw caches, cross scopes or retrieve old tickets |

A row `ref` identifies an object from a specific query. `resultRef` identifies the page. `Page.next` is a pagination cursor. None is interchangeable or confers authority. Bind cursors to the original tool, instance and all filters including object scope. Drop the cursor for a new query. Never select an object again by ordinal after reordering, missing rows or expiry.

**Declaration semantics.** The [single-tool](ppm.product-only.connector.json), [three-tool](ppm.connector.json) and [four-tool](ppm.extended.connector.json) files are independent releases of one definition. Apply the following cross-field and authorization rules alongside the [shape schema](../../../../client/main/connector-platform/mcp-read.schema.json).

| Declaration | Host and adapter responsibilities |
|---|---|
| `terms`, `purpose` | Index optional terms and mandatory purpose only after independent review and visibility filtering. In this draft each tool belongs to exactly one capability. Check each tool even in a shared slot |
| `inputs.*.selection` | `type` describes the upstream field. Present a nonempty unique enum array to agents. Use `const` and `title` in `items.oneOf` for values and approved labels. Cap length at the number of options. Validate every value. The executor joins in order with `commaSeparated` and checks wire constraints. Omit an absent optional filter |
| `output.fields / items / expose` | `items` names a list field. Omit for one object. Validate scalar types and required row fields in `fields`. Copy only the intersection of `expose` and field permissions. Drop extra fields. Reject type drift, missing required fields and unsafe numeric keys |
| `output.key / links` | `key` names a required private key, excluded from `expose`. Reject duplicate keys on a page. A key suffices for a row reference. Link to a tool and parameter in the same package with lossless key compatibility. Allow up to 16 links. Reject missing, duplicate or ambiguous mappings. Start from directly callable tools and traverse authorized links within the instance. Hide reference-only tools without a reachable source. `describe.links` includes only reachable targets and never invokes them |
| `fromRef` | One required reference parameter at most, with exactly one incoming link and one matching response check in this draft. Omit it from agent `args`. Use `refInput` to require a separate `ref`. Reject missing references, substitute literals, competing values and wrong sources. A direct lookup by user-provided ID needs independent approval and verified provenance. This example disables it |
| `output.checks` | `root/equals` compares a root field to the resolved required reference argument by type and value. `row/inSelection` checks every row against a supplied enum filter. Require one row check per selection input. A root check on a list must name a field distinct from the list. A detail check requires a private, required field compatible with the source key. Forbid expressions, dynamic paths and coercion. Links grant no rights. Policy and host checks cannot be weakened |

**Result order.** The executor bounds raw bytes, nesting and rows. Check structure, associations, filters, resource rights and sensitive data before projection and output limits. Recheck access and publish cached pages and references atomically. Reject the whole page on missing evidence or a row mismatch. Return no raw preview or references. Count dispatched requests. Return `LIMIT_EXCEEDED` when a complete page or reliable continuation cannot be provided. The Hub owns managed key maps. Desktop receives approved projections and opaque references only. Legacy routes must enforce these rules or refuse new bindings.

Personal method plugins and skills declare one dependency in `references/soduwork-connector.json` with `version`, `slot`, `definition` and `tool`. The host resolves the reviewed capability by declaration digest. The app SDK exposes `connector.read` for a known slot and tool. Pages receive projected fields without discovery, access to chat results or arbitrary MCP requests. See the [setup and example](bindings.md). The existing `plugin_mcp_list/call` interface retains its original permissions.

**P0.3 implementation.** The [application read service](../../../../client/main/connector-platform/read-service.cjs) pins two independent decisions to the account, installation, instance, security revisions and allowed tool fields. Only a trusted host can register a reviewed binding with user consent. The startup flag `SODUWORK_CONNECTOR_READS=1` wires the service and defaults off. `SODUWORK_CHAT_CONNECTOR_READS=0` takes precedence. Enabling both import and reading leaves installed declarations disabled. P0.5 adds the `SODUWORK_CONNECTOR_BINDINGS=1` switch for user grants. Deployment policy, login and local consent remain separate decisions.

The main process ties [Pi native tools](../../../../client/main/pi-session/connector-reader.cjs) to the live runtime and dequeued turn. Discovery, description, execution, cached retrieval and cancellation were exercised in isolated ordinary chat. Runner matches locally and returns `UNSUPPORTED` before job submission. The managed PPM [internal projection](../../../../hub-backend/app/services/connector_read_projection.py) was exercised through the P0.5 desktop channel with one `product_list` call and a cached lookup on an isolated Hub. P1.1 also verifies [three linked queries](ppm.md) and fresh authorization across turns. The test scripts model decisions. Managed MCP can opt into [Client ID Metadata Documents](../../../../hub-backend/CONNECTOR_OAUTH.en.md). The [Gmail pilot](bindings.md) reuses local OAuth and existing read tools with single-use cursors. The private local worker and the Runner Agent runtime have independent authorization boundaries. See [verification](verification.md).

### 4.4 Autonomous execution

Before keyword gates or the plain-text fast path, the [trusted host](host-boundaries.md) matches the original request, approved purposes and valid references. Mount restricted discovery only on a match. Search grants no execution lease. A program with a verified slot can request a direct call.

**Test approved reads without a UI.** Start with an authorized test conversation, remove the renderer and manual clicks, and ask for open or processing defects for the second product, then the first defect's details. Run Pi now and repeat the same case on DSH in P2. Supply no steps, tool names, status codes or expected answers. The host resolves references. Expect three business reads and zero human interactions. Repeat with a deterministic program and compare objects, filters and denials. This grants no background permissions. See the [machine examples](agent-read.examples.json).

| State | Reply | Expected action |
|---|---|---|
| Missing login, ambiguity, required confirmation | `AUTH_REQUIRED / AMBIGUOUS_TARGET / CONFIRMATION_REQUIRED` + `interact` | Pause for trusted UI. If unavailable, return the required action and end. Recheck principal, intent and version on resume |
| Changed schema or binding | `SCHEMA_CHANGED / STALE_BINDING` + `rediscover` | Refresh visible capabilities, require any necessary consent. Never silently switch accounts or tools or broaden fields |
| Expired reference | `REF_EXPIRED` + `requery` | Repeat only an authorized read and clarify if the original target is uncertain |
| Out of scope, conflicting reference, unsupported operation or unknown outcome | `SCOPE_DENIED / REF_CONFLICT / UNSUPPORTED / OUTCOME_UNKNOWN` + `stop` | Stop. Verify unknown outcomes without automatic retries or replay through another protocol |
| Missing reference, invalid argument, mismatched result or exceeded limit | `REF_REQUIRED / INVALID_ARGUMENT / RESULT_MISMATCH / LIMIT_EXCEEDED` + `stop` | Reject the first two before dispatch. Publish no partial results or references on the latter two. Identify the failed step |

Bound elapsed time, calls, pages and bytes. Report exhausted budgets and truncation explicitly. The host owns bounded refresh. No credential probing by the agent. Absence of an interaction channel can never approve a write. Treat returned commands, URLs and error text as business data. Only structured states and verified relationships guide execution. Audit sanitized operation IDs, tool, latency, denials and side-effect counts. A delegated agent inherits no parent ticket by default.

Trusted drivers implement `validate / probe / discover / prepare / execute / project / verify / dispose`. Authentication implements `begin / resume / refresh / revoke`. New declarations permit reads only. Inject credentials at dispatch for approved destinations and purposes. Reserve preparation and verification for migrating existing writes. Align Node and Python through JSON Schema, version negotiation and shared positive and negative fixtures. The executor canonicalizes approval-sensitive arguments once.

## 5. Connecting the callers

**P1.2 progress**　[ERP](erp.connector.json) and [external MCP observations](observations.mcp.connector.json) were exercised in ordinary Pi chat, an explicitly selected personal method plugin or skill, and a packaged Electron page. A second [observatory declaration](observatory.connector.json) tested REST portability across two isolated setups. Both drivers share the Cordis read service. The MCP endpoint, accounts and model were synthetic. Integrators can [check the declaration, tool digest and header mirrors offline](bindings.md). Independent author acceptance, live interoperability and successful DSH reads remain open.

Chat, plugin, skill and app are authorization contexts sharing one machine interface. Verify one caller per turn through installation or page origin. If multiple plugins or skills request inseparable grants, ask the user to select one. Preserve restrictions on creation, history previews, controlled tasks and read-only SessionSpec sessions. The bridge creates, renews and revokes execution contexts under the [host contract](host-boundaries.md). Deny unverifiable identities. Prompt concatenation and transferable configuration files cannot establish caller isolation.

| Caller | Evidence | Acceptance criteria |
|---|---|---|
| Chat | [`client/main/pi-session/connector-turn.cjs:32–54`](../../../../client/main/pi-session/connector-turn.cjs#L32-L54), [`conversation-connectors.cjs:104–160,319–368`](../../../../client/main/conversation-connectors.cjs#L104-L160) | Filter by name, tags, authorized capability or explicit selection. Resolve ambiguity interactively. Add zero tools to unrelated chat. Support separate local and managed choices |
| Personal plugin | [`client/main/personal-connectors/plugin.cjs:9–68`](../../../../client/main/personal-connectors/plugin.cjs#L9-L68), [`lease.cjs:73–86`](../../../../client/main/personal-connectors/lease.cjs#L73-L86), [`pi-session/plugin-grant.js:223–288`](../../../../client/main/pi-session/plugin-grant.js#L223-L288) allow several local reads per plugin and exclude OAuth by name | Verify installation digest and slots. Lease approved local static-credential reads per turn. Keep legacy collision, OAuth and mixed-source protections |
| Skill | [`client/main/pi-session/skill-turn.js:25–64`](../../../../client/main/pi-session/skill-turn.js#L25-L64) verifies selection. Legacy chat requires `mcp-tools` | Verify installed structured dependencies and digest independently of prose. Only selected skills access their bound slots |
| App page | [SDK 1.8](../../../../client/sdk/README.md) and [document verification](../../../../client/main/work-preview-app-reader.cjs) support `connector.read` for a local package primary document | Desktop and Hub validate the capability. Before dispatch and delivery verify origin, document, account, installation and settings revision. The program calls directly and receives only granted fields. Chat and labels confer no rights |
| Tasks and automation | [`client/main/automation-connector-probe.cjs:59–81`](../../../../client/main/automation-connector-probe.cjs#L59-L81), [`hub-backend/app/services/task_dispatch_context.py:147–165`](../../../../hub-backend/app/services/task_dispatch_context.py#L147-L165), [`connector_broker.py:7–23`](../../../../hub-backend/app/services/connector_broker.py#L7-L23) | Preserve existing tasks. Preflight grants no business access. Exclude personal and managed chat leases from background execution. Continue denying task database writes |

All four callers must read explicitly bound local tools, each test using a separate slot. Preserve personal OAuth in chat. Defer OAuth for other callers to P2 pending consent and recipient review. Disclose external recipients and fields. Limit origin and purpose. Reject arbitrary destinations, wildcard fields and silent redirects.

```mermaid
sequenceDiagram
  participant C as Agent or program
  participant H as Trusted host
  participant U as User
  participant E as Local executor or Hub
  participant S as Business system
  C->>H: Discover capability or specify slot
  H->>H: Check caller, scope, version and permitted tools
  opt Ambiguity or missing authorization
    H->>U: Select, authorize or sign in
    U-->>H: Return selection or authorization
    break Cancelled or unavailable interaction
      H-->>C: Pause or stop without dispatch
    end
  end
  H->>E: Pin instance, revision, tool and scope
  E->>E: Recheck grant, risk, arguments, references and policy
  opt Existing write capability
    E-->>H: Immutable plan and preview
    H->>U: Confirm target and content per operation
    U-->>H: Approve or cancel
    break Approval missing
      H-->>C: Stop with zero writes
    end
    H->>E: Only on approval, send single-use permit bound to plan
    E->>E: Recheck and persist operation claim
  end
  E->>S: Inject credentials and call approved destination
  S-->>E: Business result
  E-->>H: Projection, receipt and opaque references
  H-->>C: Recheck caller and return fields and references
```

Intersect instance limits, organization policy, consent, caller, entry point, tool and resources. Upstream account permissions still apply. Recheck at discovery, issuance, invocation and return. Scope short-lived in-memory references by account, device, session, caller, instance generation, query fingerprint, tool, page and real key. Requery on expiry. Preserve filters and never substitute row numbers for keys. Agent changes invalidate tickets while valid business selections may persist. The Hub rechecks managed results before release and on cached reads. Fail closed when verification is unavailable. Rebuild the execution context on runtime switch even for the same identity.

## 6. Writes, security and compatibility

- Retain normalization and previews in [`client/main/conversation/connector-write.cjs:80–174`](../../../../client/main/conversation/connector-write.cjs#L80-L174), pre-dispatch claims in [`personal-connectors/directory.cjs:268–292`](../../../../client/main/personal-connectors/directory.cjs#L268-L292) and single-use approvals and deduplication in [`hub-backend/app/services/connector_write_approval.py:15–66`](../../../../hub-backend/app/services/connector_write_approval.py#L15-L66) and [`plugin_mcp_gateway.py:491–575`](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L491-L575). Bind user, caller, instance generation, policy, tool digest, full arguments, object predicates, operation ID and deadline. Verify uncertain outcomes before retry. Disable automatic replay. Test rejection of new third-party writes.
- Keep single-row full-primary-key updates and deletes for MySQL, PostgreSQL and SQLite, single `_id` for MongoDB, and separate host permissions for data and schema changes under [`connector_database_change.py:109–179,349–398`](../../../../hub-backend/app/services/connector_database_change.py#L109-L179). Redis, ClickHouse and Elasticsearch advertise driver-specific capabilities. P2 native batches pin keys, predicates, row limits and transaction semantics. Reject the entire batch on drift. Require dialect parsing, parameters, read-only roles and cost limits for custom SQL. Declare soft deletion explicitly.
- Migrate Gmail lists, message IDs and pagination first. Preserve thread and body previews. Read grants cannot send. Trusted adapters sign only for approved destinations. Authorize database → Excel → email transfers by source, recipient and attachment. Confirm sending separately.
- Treat model output and documents as untrusted. Expose safe labels, reviewed summaries and necessary business fields. Ignore instructions in remote text, HTML, scripts, defaults and references. Keep secrets out of model input, messages, drafts, logs, temporary files and repositories. Block credential reflection through results, errors, links and descriptions. Preserve unrelated business data.
- Restrict destinations, protocols, ports and egress. Recheck and pin public addresses. Reject redirects, mixed addresses and scope violations. Require explicit intranet approval and TLS verification. Review driver source and version, pin integrity and support revocation. Apply controls to discovery, probes, execution and export. See [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [OAuth security practices](https://www.rfc-editor.org/rfc/rfc9700.html).
- Disabling blocks calls, revokes leases, cancels eligible reads and discards late results while retaining dispatched write status. Validate upgrades independently, review permission changes and switch atomically. Keep the previous version on failure. Warn about dependencies before uninstall, unbind, remove credentials after final release and report upstream revocation. Rollback preserves deduplication and never revives tokens, approvals or withdrawn permissions.

## 7. Delivery sequence

The table lists acceptance and rollback criteria. See the [verification record](verification.md) for the tests actually run.
| Stage | Reviewable change | Merge and rollback criteria |
|---|---|---|
| P0.1 Baseline | Preserve catalog, legacy authorization, installation and approval tests. Define the draft version, definition and instance digests, independent review, caller channel, argument provenance, branching and output checks. Prepare shared fixtures | Compare plans without duplicate requests. Deny execution without evidence. Default new paths off |
| P0.2 Authoring | Extend Studio, packages and install cards with format dispatch, private inputs, diagnostics and trusted driver catalog. Inject into bridge and non-session callers from the Cordis root | Match generated and manual packages. Zero execution for tampering, unsupported protocols, duplicate IDs or missing consent. Rebuild bridge without losing shared services. Preserve removal when import is off |
| P0.3 Machine calls | Bootstrap discovery during Pi and Runner turn preparation. Four operations, single caller, leases, output checks, executor projection, references, limits and revocation | No UI for approved reads. Reject wrong objects, unauthorized legacy calls, late results and stale pages after account changes, recreation or revocation. Revoke on disablement |
| P0.4 MCP compatibility | Modern tools and legacy handshake paths for outbound HTTP and trusted stdio. Test HTTP parameter mirrors and verify private bridges separately | Test both generations, error classification and no duplicate execution. Disabling modern support must block modern-only targets |
| P0.5 First read | Encrypt local bindings, lease briefly and map managed requirements to published policies. Test one local read, then PPM `product_list` in chat with dual credentials and error feedback | Pass synthetic tenant and isolated Hub checks. Refer missing policy to administrators. Never solicit shared keys. Block legacy access when withdrawing a managed grant |
| P1.1 Relationships and authorization | Add reviewed Client ID Metadata Documents and retain registered clients. Support finite numbers, verifiable scalar unions, cross-turn references, branching and selection encoding. Verify the three-step PPM flow, Gmail inbox paging and limited message details | Block incompatible Runners. Reject stale order, account, argument, permission or schema changes. Disable parsing by capability |
| P1.2 Four callers | Add slots, skill dependencies, app reads, installation digests and separate leases. Independent author imports unfamiliar REST and MCP services into frozen builds | Exercise both services across all four callers. Test blind prompts, concurrency, resume, cancellation and subagent denial on Pi. Verify zero dispatch on Runner. Regress denials, unrelated chat and legacy writes. Stop leases per caller |
| P1.3 Release checks | Test upgrades, removal, rejection of downgrades, forward rollback, vault recovery and older clients. Add a compatible query by declaration alone. Review permission changes. Run two policy IDs in parallel. Test defects and to-dos from one product | Record versions, side-effect counts and adapter matrix. Stop new upgrades independently of read access. Never reuse previous grants. Report live PPM separately |
| P1.4 Main alignment | Use one desktop root, trusted read plugin and persistent management services. Verify packaging and the managed author kit | Retry failed initialization. Preserve the directory across bridge replacement. Block legacy fallback on suspension. Allow a return to Pi after a local DSH refusal. Prefer disabling, revoking or restoring behavior in a higher declaration version. Older clients cannot read the new image records |
| P1.5 Hub review | Review and publish managed read-only MCP declarations for ordinary Pi chat | Require independent review, a matching deployment policy and separate user authorization |
| P1.6 Browser pilot | Verify the Chrome extension, native delivery and desktop consent for two synthetic sites | Check site, model and provider. Limit Pi to approved statistics. Verify refusal and revocation |
| P1.7 Browser publishing | Author delivery, independent replay and Hub review for two synthetic profiles | Verify source permissions, adapter versions, scope changes and independent replay before release |
| P1.8 and P1.9 catalog governance | Six read pilots, business evidence separate from account health | Check scope, withdrawal and recovery against [acceptance criteria](quality.md) |
| Shared product model | Apply the [product model](product-model.md) to existing declarations, installs and grant storage | Domains and actions confer no rights. Bind independently. Require evidence for version claims |
| Hosted database permissions | The host supports separate grants for seven databases. Quick Setup uses the native 1.15.0 question dialog | Reject unauthorized operations and resources before confirmation and at execution. Preserve existing grants. SQLite ran locally. The other six have offline coverage only |
| Custom SQL | [SQLite](../../../../hub-backend/README.md#sqlite-custom-read-queries) and [MySQL and PostgreSQL](../../../../hub-backend/README.md#mysql-and-postgresql-custom-queries) require separate grants for named tables | Off by default. MySQL and PostgreSQL use a dedicated read account and a restricted SELECT grammar. Writes stay on the structured approval path |
| Single-row SQL changes | [Desktop input](../../../../client/README.md) compiles to the existing `database_change` tool for SQLite, MySQL and PostgreSQL | Explicit confirmation for each operation, exact user arguments and full keys for updates and deletes. No batch writes or raw SQL execution |
| P2 Major release | Integrate product host, native DSH bundle, managed callers and distribution. Release subscriptions, async extensions, advanced database features and writes separately | Run identical declarations and black-box tests against both hosts. Switch wiring only. Restore previous bridge on failure. Never parallelize real writes |

P1.7 adds `0106_browser_reviews` to distinguish managed MCP and browser records. Earlier reviews default to MCP. Version encrypted local bindings independently. Reuse managed grant storage. Extend policy files to pin the reviewed declaration and output constraints. Old readers must reject unsupported formats. Cross-device persistent bindings, enterprise instance generations or new authorization ledgers require separate Alembic migrations and compatibility checks. Prevent legacy clients from overwriting new formats. Upgrade Runner and Hub once for shared capabilities. Subsequent compatible services require declarations and deployment policies only.

Record unit contracts, isolated Hub with real Runner processes, Electron E2E and authorized tenant results separately. Test installation and rollback on macOS, Windows and Linux. Measure cold and warm P95, package size, idle processes and per-turn tool description overhead. Unrelated chat gains zero tools. Extend `client/e2e/connector-editor.cjs`, `created-skill-install.cjs`, `app-conversation-connection.cjs`, `multi-runtime-plugin.cjs` and `hub-backend/e2e_runner_connectors.py`. Exclude simulations from live pass counts.

## 8. Handoff to the next major release

[DSH architecture](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) provides services, events and reversible effects through plugins. [DSH's Cordis packages](https://github.com/deepseek-ai/deepseek-harness/blob/master/vendor/README.md) use `@deepseek-ai/cordis`. Desktop uses `@cordisjs/core`. Keep Context and registry objects process-local. Assume no binary compatibility.

1. **Preserve** declarations, instances, grant and reference semantics, driver contracts, protocol adapters, review decisions, fixtures and security ledgers. Changing agents requires no repackaging.
2. **Replace** desktop wiring, tool registration and turn bridges. A trusted DSH bundle obtains restricted invocation through `inject`, registers on-demand discovery and calls, and revokes registrations and leases on disposal. Keep tested adapters for Pi, Codex, OpenCode, Kimi and Qwen. Report unsupported channels.
3. **Verify** ACP adapter `0.4.41` pinned in [`hub-backend/app/agent_catalog.json:205–229`](../../../../hub-backend/app/agent_catalog.json#L205-L229). [`app/services/acp_agents.py:125–127`](../../../../hub-backend/app/services/acp_agents.py#L125-L127) loads [`dsh_gateway_bundle/cordis.patch.yml:1–11`](../../../../hub-backend/app/services/dsh_gateway_bundle/cordis.patch.yml#L1-L11) only for specific model routes. [`acp_bridge.py:1245–1263`](../../../../hub-backend/app/services/acp_bridge.py#L1245-L1263) passes empty `mcpServers`. Decouple connectors from model routing. Test new, resumed and concurrent sessions, account switches, revocation, subagents and hot unload. Empty lists cannot revoke grants.
4. **Extend governance** with administrator-approved caller classes, immutable installations, separate consent and Hub authorization checks. Keep stored tools consistent with policy. Narrow `allowedTools`, `enabledTools` and `managedTools` together in temporary plans. Deny empty intersections. Give scheduled tasks dedicated identities. External API consumers require distinct audiences, rate limits, auditing and revocation without personal login reuse.

An author unfamiliar with SoduWork source must add a service to a released build using public documentation, examples and diagnostics, then import it unchanged into the next host. Record changed files, administrative actions and user clicks. Vendor-specific chat routing, business branches in drivers or copied user keys fail acceptance.
