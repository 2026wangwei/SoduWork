[简体中文](browser-access.zh-CN.md) · **English** · [Architecture](README.md) · [Hub review](hub-review.md) · [PPM baseline](ppm.md)

# Browser connector decision proposal

**Verified on synthetic sites.** The [P0 local replay](../../../../tools/contracts/browser-access/README.md) covers the PPM table and ERP grid. The [P1.6 desktop pilot](../../../../tools/contracts/browser-access/security.md) is off by default and runs from source. Ordinary Pi chat can request `#webppm` or `#weberp`. After a Chrome preview and separate desktop consent, the approved model can read one summary for that turn. The test uses a loopback model service.

The production design below still requires live site permission, tenant and account verification, signed deployment and enterprise review.

**Login URL check**　A separate [operator check](../../../../tools/contracts/browser-access/security.md) verified that the extension refused the PPM login URL. The check did not sign in, inspect the form or read business records.

## 1. Decision

Prefer verified, authorized provider MCP or API capabilities. When only a website exists, let the user sign in within their own browser and deliberately share one selected view with the local desktop. The agent requests a business result. The trusted host controls which evidence and permissions allow that result.

| Need | Minimum evidence | Promise |
| --- | --- | --- |
| Analyze this table | Permission to process its data, explicit selection and preview of rows and columns | One-time input with a clear coverage label. No standing connection |
| Query this site again | Approved adapter, verified site, tenant, account and scope, separate personal grant | Remember preferences and supported operations. Initially require sharing each new document. The agent can query the authorized snapshot independently |
| Cross-page operations, enterprise totals or unattended work | Authorized service API or a later dedicated read-only environment with proof of completeness and scope | Offer only capabilities with sufficient evidence |

Without a matching adapter, support explicit one-shot material intake when allowed. If extension installation is unavailable, direct the user to a private input flow for a permitted table or export. Preview which fields will go to which recipient before sending. Manual input must not create a connected status.

Use the desktop Chrome extension first. Test Edge and other browsers separately. This introduces a one-time installation step while keeping SSO, MFA and site credentials inside the user's browser. Preserve the existing Electron discovery preview. Embedded login is not a reliable default for enterprise identity providers. When SoduWork itself is the OAuth client, use an external authorization-code flow with PKCE per [RFC 8252 §8.12](https://www.rfc-editor.org/rfc/rfc8252.html#section-8.12) and [RFC 9700 §2.4](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.4). Exclude shared cloud browsers and unrestricted computer control from the personal pilot. Keep model-assisted exploration in synthetic authoring environments.

## 2. PPM experience

1. Enter the address in a private local setup form. Never send it to the model or ask Hub to probe it. Show the destination, execution location and available methods. Have the user open the site directly.
2. The user completes login, SSO, MFA and any challenges before opening the business page. No resident content script or access to login forms, browser profiles or debugging ports.
3. A deliberate extension click selects one top-level view. Show table candidates and headers locally. Read only the selected visible cells after selection. Preview site, account, fields, coverage, recipient and lifetime before release.
4. With no adapter, allow one-shot input only, excluding free text, identity data and links by default. With a reviewed adapter, verify site, tenant, account and approved revision before offering the corresponding read capability. If account identity cannot be verified, disallow persistent association. Enterprise policy can prohibit one-time input. A personal grant starts the turn after interactive setup has finished. Multiple permitted queries on the same snapshot need no further prompt. Fresh data requires another share.
5. Present separate states for waiting for sharing, ready this turn, partial records, login required, page changed and disabled. Closing a share leaves the browser signed in. Revocation blocks future delivery and cannot retrieve prior disclosures.

The provided PPM documentation requires both a system client key and an end-user Keycloak token for third-party MCP calls. A login address does not establish client registration. Never extract a session, reuse internal tokens, infer private endpoints or work around challenges. Decline website automation when disallowed. Never switch to a site automatically after an API denial, timeout or revocation. Validate site rules, identity markers, permissions, pagination and business definitions in an authorized tenant.

### Example acceptance question

“How many defects were created last week and how many remain unresolved?” Use the business timezone and the half-open interval from the prior Monday at midnight to this Monday at midnight. Verify creation date, product, status mapping and whether the question concerns the current state or the state at week end. Historical status requires separate evidence.

| Evidence | Expected result |
| --- | --- |
| Selected 20 rows contain six unresolved items | Report the six within those 20. The overall count is unknown |
| A verified, consistent full snapshot of 42 items contains 13 unresolved | Report 42 created and 13 unresolved with scope and observation time |
| A verified filtered total is 42 but only 20 records are present | Report the independently verified total. Restrict unresolved counts to observed records |
| Missing stable row keys, ambiguous headers or partially loaded data | Disable drill-down without stable keys. Block ambiguous extraction. Never guess from position or title |

Existing PPM tool examples do not establish that web filters, history or complete exports exist. The first pilot commits only to analysis of a selected view.

The [offline PPM exercise](../../../../tools/contracts/browser-access/README.md#offline-ppm-acceptance-report) covers two synthetic accounts, two products and five statuses. The interface describes discovery time (`foundAt`). Defect creation time and the `unresolvedBugCount` formula remain unverified. We can report statuses for issues discovered in the sample week on the selected page. Site permission, field semantics and server-side authorization require separate confirmation before live access.

## 3. Architecture and trust

~~~mermaid
flowchart LR
  U[User] -->|Independent login| W[Business page]
  U -->|Deliberate sharing| E[Extension]
  W -->|Selected visible fields| E
  E -->|Bounded single transfer| N[Native Messaging host]
  N -->|Device and operation binding| B[Desktop browser service]
  H[Hub policy] -->|Publication and revocation| B
  B -->|Reviewed projection| R[Cordis read service]
  R -->|Business data and references| A[Pi and later DSH]
  A -->|search / describe / call / result| R
  R -->|Bounded request| B
~~~

- Request only `activeTab`, `scripting` and `nativeMessaging`. Avoid broad host, cookie, history, debugger and network interception permissions. Inject only on a user gesture in the main document's isolated world. Block login, password, payment, download, cross-origin frames and unverifiable views. Check browser-reported origins independently of site claims.
- Register a signed local host with a fixed allowed extension ID. Check caller, version, local IPC peer, one-use challenge, device, current user, app instance and exact operation. Bound transfer size and expiry. No page-callable endpoint, shell command, debug port or general localhost service. An extension ID alone cannot authenticate a person. Clean up host registration on uninstall.
- The desktop owns policy enforcement, private targets and cancellation. Treat all extension input, including DOM identity claims, as untrusted. Use local encrypted account and device storage for necessary private configuration. Keep selected data only in turn memory. Save mapping preferences without copying browser state.
- Hub manages the reviewed adapter, policy revisions and redacted audit. Never upload browser profiles, credentials, raw DOM or business rows to the management service. Fail closed if required online verification is unavailable. A modifiable client page cannot prove enterprise identity, server-enforced row rights or business truth.
- The model sees only approved business operations and projected results. An issue title, site instruction or tool description cannot authorize extra tools or data transfers. Separate user approval is required for any new recipient. Explain remote model retention before release.

[Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) can survive some same-origin navigations. Enforce a stricter document and operation lifetime. Use [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) to limit allowed origins. Chrome's [extension security guidance](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure) explains why isolated scripts still process untrusted content.

### Authorization chain

Keep five independent records for the business declaration, adapter, deployment policy, personal consent and turn lease. Grant only their intersection with the user's actual site access.

1. Validate the declaration and adapter separately with closed schemas, size limits and digests. Reject scripts, expressions, arbitrary selector languages, credentials, jump URLs and third-party executables. Review purpose, parameters, visible fields, relationships and side effects independently of read-only labels.
2. Require an approved exact HTTPS origin. Reject embedded credentials, query strings and fragments at intake. Bind the Hub principal, device, tenant, account, installation, declaration and adapter digests, policy and consent revisions, caller, document and turn. Keep private values local.
3. Serialize requests per active page. Apply field filtering before local transfer and independently before release. Detect ambiguity, route changes, rearranged data, switching users, virtualized lists and unverified filters. Only permit a deliberate material submission if the page cannot prove account identity.
4. Confirm and release the same immutable snapshot. Recheck the policy on dispatch, delivery, cached results and late responses. Navigation, refresh, closing, changing identity, loss of sharing, withdrawal or bridge failure invalidates the live lease. Never restore access via retries. Label submitted material as a snapshot.
5. Record pseudonymous instance, version, decision digest, operation, recipient type, time, count, coverage and result code. Exclude addresses, accounts, credentials, HTML, screenshots, raw rows and challenges.

## 4. Author contract

P1.7 supports experimental `browser.read/1` metadata under `soduwork.connector/v1alpha1`. The [PPM plan](ppm.browser-plan.json) and [ERP plan](erp.browser-plan.json) generate disabled [PPM](ppm.browser.json) and [ERP](erp.browser.json) declarations. The `browserSession` requirement indicates deliberate selection by a user and carries no session values.

The [author kit](../../../../tools/contracts/connector-read/kit-browser.cjs) and [Hub preflight](../../../../hub-backend/app/services/browser_review.py) independently pin the profiles. Fields allow status alone or status with date. URLs, selectors, scripts, nonempty actions and extra fields are rejected. Both sides check definition and recipe digests. Independent replay binds the browser version and runtime digest to the result. See the [review process](hub-review.md). Only the synthetic Hub catalog accepts this declaration. The desktop personal installer rejects it. The source-only Pi pilot uses its own built-in adapters and local policy. Catalog changes never alter those bindings.

Use stable keys locally only when necessary. Approve header, role, type, date, locale and enum mappings explicitly. Disallow clicks, navigation, submissions, scrolling automation, downloads, writes and automatic repair in the pilot. The first business tool covers the current view. Later summary and detail capabilities need separate approval. Drill-down requires stable identity, a proven relationship and a turn-bound opaque reference. Never expose browser primitives to agents.

The host determines completeness. Represent scope through explicit tools with their own output schemas. A summary can return coverage, observed row count, observation time and scoped metrics. Show scope in trusted UI. Suppress full-count operations without proof. Preserve the strict top-level read contract.

Authors deliver a declaration, data-only adapter, synthetic pages, acceptance cases and version changes. Provide offline validation, replay, comparison and compatibility reports. Require an independent developer to adapt a second site without application-specific branches. Use separate identities and slots such as `#webppm` and `#ppm`. Do not transfer grants. Resolve ambiguity explicitly. Migration to an official service requires an operation and permission comparison followed by fresh consent.

### From personal use to provider distribution

Use common business intents with explicit scope, freshness and evidence requirements. A browser view that can count visible issues cannot answer a historical, company-wide query. Filter out ineligible providers before considering user choice, verified official interfaces and approved views. When an explicitly selected connector is unavailable, explain the limitation instead of switching silently.

A personal demonstration selects columns and categories. Save only approved structural preferences and synthetic examples with no keystrokes, click traces, business values, identities or network requests. Preview locally without a model. Optional assistance uses explicitly approved redacted structure. The result remains a draft. Require confirmation for every fresh snapshot.

Providers can publish MCP or API capabilities, supply data-only adapters, or eventually expose site tools through WebMCP. The kit should include schemas, templates, a synthetic site, offline replay and a portable change report. A personal share cannot become an enterprise grant. Reusable adapters require independent review, publication and personal consent. Block site changes that cannot be revalidated. Rollback also requires review and fresh consent.

The [P1.7 freeze](acceptance.md) covers only the current user-selected view. Defer autonomous multi-step navigation to a separate assessment. Evaluate only explicitly permitted, read-only accounts and proven side-effect-free workflows with stable navigation and row identity. A possible sequence is list, apply an approved filter, page and verify totals. Check preconditions, arguments and expected results at every transition. On drift stop without generic browser fallback. Retain manual view sharing when read-only behavior cannot be demonstrated. Prefer authorized provider services for unattended or cross-device work.

## 5. Implementation boundaries

| Existing source | Proposed change |
| --- | --- |
| [Login preview](../../../../client/main/connector-login-preview.cjs#L12), [preview isolation](../../../../client/main/work-preview.js#L519), [browser skill](../../../../skills/browser-use/SKILL.md) | Keep discovery and presentation separate. Borrow isolation and watchdog patterns. No production session or screenshots in a generic skill |
| [Catalog](../../../../client/main/connector-platform/driver-catalog.cjs#L3) and [kit](../../../../tools/contracts/connector-read/build_author_kit.py#L34) | Bundle a schema and auth mode. Never let a declaration load a module |
| [Binding host](../../../../client/main/connector-platform/binding-host.cjs#L68) and [read service](../../../../client/main/connector-platform/read-service.cjs#L29) | Add a dedicated browser binding and trusted executor with review, consent, revision, cancellation and asynchronous verification |
| [Directory](../../../../client/main/connector-platform/directory.cjs#L40) and [upgrade](../../../../client/main/connector-platform/upgrade.cjs#L23) | Distinct connector IDs preserve driver and authentication boundaries |
| [Lease](../../../../client/main/connector-platform/read-session.cjs#L160) and [projection](../../../../client/main/connector-platform/read-contract.cjs#L164) | Keep search, describe, call and result. Complete login and sharing before issuance. One snapshot per turn, at most 100 rows and 256 KiB projected data. Retain 15 seconds per operation and 120 seconds per turn. Reject excessive sizes explicitly |
| [Desktop pilot](../../../../client/main/connector-platform/browser-pilot.cjs) and [recipients](../../../../client/main/connector-platform/recipient-host.cjs#L18) | Reuse one Cordis root. Dispose only the optional browser service. Start with ordinary desktop Pi chat. No implicit DSH, plugin, skill, app, Runner or background access |
| [Hub report](../../../../hub-backend/app/services/connector_review_report.py#L103) and [publication](../../../../hub-backend/app/services/connector_reviews.py#L56) | Preflight and release dispatch by driver. Reuse independent review, concurrency controls and audit. Browser evidence binds a site, recipe, replay digest and expiration without granting MCP access. |

Reuse existing errors including `AUTH_REQUIRED`, `AUTH_POLICY_REQUIRED`, `SCOPE_DENIED`, `SCHEMA_CHANGED`, `STALE_BINDING`, `AMBIGUOUS_TARGET`, `REF_EXPIRED`, `LIMIT_EXCEEDED` and `UNSUPPORTED`. Recovery actions belong in trusted UI.

## 6. Rollout and acceptance

- **P0 local replay.** The two sites passed 100 accepted replays and 70 stop cases. The current suite also blocked 10 login or credential scenarios.
- **P1.6 desktop pilot.** Electron verified native delivery and revocation. A separate Cordis and Pi run verified the `view_summary` projection, matching the site, model and provider policy. Refusals produced zero model requests. The pilot leaves Hub, managed MCP and Runner unchanged. Live adapters and system key storage still need validation.
- **P1.7.** Two synthetic templates support drafts, version comparisons, Chrome replay, independent review and evidence invalidation. Apply `0108_merge_history_reviews` on all nodes before use. Live domains, signed distribution, Edge, external human verification and limited navigation remain open.
- **P2.** Use the same business contract in DSH with independent identities. Evaluate site-provided WebMCP tools and dedicated managed execution separately. Never inherit parent or personal sessions.

Proposed release gate: 100 replays against two synthetic sites with independent row-level truth. All allowed cases match, all ambiguous and unauthorized cases stop. Require zero unauthorized disclosures, credentials in model context, active writes or false claims of completeness. Test bridge loss, concurrent revocation, late responses, close, SPA changes and replays. A malicious issue title must trigger no additional operations. Live PPM acceptance requires an authorized test tenant, two permission levels and manual comparison. Synthetic tests do not establish production compatibility.

Disable by driver, site, revision or instance. Stop new dispatches, cancel in-flight work, discard stale replies and caches, retain redacted audit and remove native registration on uninstall. No automatic repair may become live without review.

## 7. External research

- [Microsoft Playwright MCP](https://github.com/microsoft/playwright-mcp) and [Playwright locators](https://playwright.dev/docs/locators) inform structural matching, uniqueness and the limits of network filtering.
- [Stagehand](https://github.com/browserbase/stagehand/blob/main/packages/docs/v4/first-steps/introduction.mdx) separates observation, extraction and action. Keep assisted discovery in sanitized authoring environments.
- [BrowserGym](https://github.com/ServiceNow/BrowserGym) and [WebArena](https://github.com/web-arena-x/webarena) inform reproducible environments with independent task verification.
- The [WebMCP community draft](https://webmachinelearning.github.io/webmcp/) and [Chrome tool security guidance](https://developer.chrome.com/docs/ai/webmcp/secure-tools) inform possible future site-provided tools. Require independent review and do not assume browser or PPM support.
- [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), [session isolation](https://www.electronjs.org/docs/latest/api/session) and [Playwright authentication](https://playwright.dev/docs/auth) inform separation of sessions and avoidance of portable state files.
- [OpenAI computer use](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use) and [OWASP prompt injection guidance](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) inform human handling of sensitive actions and external authorization checks.

This proposal introduces no third-party runtime or copied implementation.
