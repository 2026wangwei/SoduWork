[简体中文](ppm.zh-CN.md) · **English** · [Architecture](README.md) · [Protocol compatibility](mcp-compat.md) · [Verification](verification.md)

# Agent acceptance test for the PPM connector

**An Agent running in ordinary chat calls the connector directly.** Give it a business goal such as “Find open or processing defects for the second product and return details for the first match.” With a valid binding and an unambiguous target, the Agent discovers tools, chooses operations, calls them and reads the results. People configure access, grant consent, resolve ambiguity and confirm high-risk operations. New declarations support reads only. Confirmation cannot enable unsupported writes.

Ordinary chat identifies the authorized execution context. The [current gateway](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L310-L318) rejects mixed callers. Managed PPM access stays within that context. Other plugins, skills, app pages and background tasks cannot borrow the grant. Verify the four entry points separately with local personal connectors.

## Three separate deliverables

| Artifact | Maintainer | Current status |
|---|---|---|
| [ppm.draft.json](ppm.draft.json) | Connector Studio | Synthetic endpoint, two empty headers and one candidate tool. Studio accepts a disabled login draft and refuses to package it as a static credential template. |
| [ppm.policy.example.json](ppm.policy.example.json) | Trusted deployment administrator | Offline fixture in the current Hub format. Only `product_list` is approved. The catalog, IDs, references and scopes are synthetic. Replace them before deployment. |
| [Single-tool P0](ppm.product-only.connector.json), [three-tool P1](ppm.connector.json), [four-tool extension](ppm.extended.connector.json) and [schema](../../../../client/main/connector-platform/mcp-read.schema.json) | Third-party author | Draft `soduwork.connector/v1alpha1` examples for a single read, chaining and branching. The namespace is illustrative. P0.2 can import a disabled declaration with the experimental switch enabled. |

**P1.4 offline handoff.** In the [author kit](authoring.md), use `managed-draft` with the [four-tool catalog](ppm.tools.example.json) and [relationship plan](ppm.managed.example.json). Use the resulting declaration for [branch replay](ppm.extended.cases.example.json). Give an operator the definition separately for [comparison with an independently prepared candidate](bindings.md). All records are synthetic. Verify the real MCP resource, tenant catalog, output types, row scopes and two differently authorized accounts before release.

**P0.5 verifies a single tool in isolation.** Follow the [deployment and consent steps](bindings.md) to associate a reviewed policy with the full declaration digest. The [process test](../../../../client/tests/pi-connector-reader.test.cjs) recreates desktop services and runs discovery, description, dispatch and retrieval through a Pi worker. The upstream fixture receives one `product_list` call with both synthetic credentials. The Agent sees only name, status and temporary references. The model sequence is scripted. See the linked and branching tests below. No live PPM or browser login state was used.

**P0.3 managed projection.** The [internal Hub entry](../../../../hub-backend/app/services/connector_read_projection.py) was tested in P0.3 with one reviewed list operation taking no arguments. See P1.1 below for linked reads across multiple tools. The single-tool path requires a managed read ticket plus an independent review binding the subject, device, conversation, ticket, instance, policy revision, declaration digest and permitted rows and fields. The [isolated tests](../../../../hub-backend/test_connector_read_projection.py) also pin the upstream input `schemaDigest`. The legacy policy example cannot activate the new read on its own. Check the reply before truncation and withhold the entire page on any violation. Real keys stay at the Hub. Recheck authorization for cached retrieval without repeating the business call. P0.5 adds a [device channel](../../../../hub-backend/app/api/connector_reads.py) and issues tickets per turn. Mapped providers reject legacy raw reads.

**P0.4 protocol checks.** With an internal `wire="auto"` approval, the [reviewed HTTP driver](../../../../hub-backend/app/services/mcp_read_http.py) ran `product_list` in an isolated Hub. The mock returned an empty HTTP 400 before negotiating `2025-06-18`. The Hub supplied both credentials for a single session and one business read. A separate HTTPS loopback test exercised transport and DELETE. The new path defaults off. Existing private bridges retain their handshake. No live tenant was contacted and PPM credential requirements are unchanged.

## Initial configuration and consent

1. **Vendor.** Export a reviewed catalog from a test deployment. Specify read operations, input constraints, exposed fields, result keys and links to detail tools. Supply a mandatory `purpose` for each tool. The host reviews this text for search and selection. It grants no access. Treat remote descriptions as data. Exclude application secrets, tokens, cookies, deployment addresses and user mappings. [Quick Setup](authoring.md) currently generates single-tool candidates. Authors write multi-tool declarations and use the kit for checks, replay and version comparison.
2. **Administrator.** Verify the MCP endpoint, Keycloak realm, client registration, callback, scopes, access token audience, eligible users and tools. Mount the system key where only the Hub can read it. Set `organizationHeader` and `organizationKeyRef` in the existing `authorizationCodePkce` policy. Each user signs in independently. Keep the shared key off personal devices.
3. **Host.** Verify package provenance and digest. Require an administrator or user to bind the published policy explicitly in trusted UI. Pin the policy ID, revision and destination. Never resolve an address-free declaration by name alone. If a policy is missing, ambiguous or too narrow, request configuration, environment selection or review respectively. Disable automatic fallback to static credentials.
4. **User.** Select “Connect PPM”, check execution location, environment and capabilities, then authorize in the system browser. Existing SSO may shorten sign-in. Explain that the Hub handles authorization and business responses. Users never enter the organization key. Other services with independent personal credentials can still run locally.
5. **Hub.** Validate the authorization code, PKCE S256, state, issuer, resource and scopes. Send only the user access token to UserInfo. [`managed_oauth.py:435–454`](../../../../hub-backend/app/services/managed_oauth.py#L435-L454) checks resource and issuer fields when present in token responses. PPM verifies the JWT signature and audience. Confirm in the isolated tenant that a token for another resource is rejected. Send both `X-MCP-Key` and the user's `Authorization: Bearer` header exclusively to the approved PPM resource. PPM enforces the caller's roles. Exclude internal web login JWTs, extracted cookies, password collection and secrets in URLs.
6. **Host.** Check the caller, binding revision, principal and permissions each turn. Expose reviewed purposes, parameters, business fields and opaque references to the Agent. Keep account identifiers, grants, headers, credentials, private endpoints and raw responses inside the trusted boundary.

PPM maps `preferred_username` to a business user. The Hub identifies the OIDC subject using UserInfo `sub`. Keep these identities distinct. Use a user grant with `scope: resource` and let PPM filter by role. `scope: self` requires a supported, verified fixed `$subject` argument. Never invent one for PPM. A login page cannot establish registration, audience or mapping. See the [managed authorization guide](../../../../hub-backend/CONNECTOR_OAUTH.en.md) and [OAuth security guidance](https://www.rfc-editor.org/rfc/rfc9700.html).

[OIDC identity stability](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability) depends on issuer and subject. Usernames lack a uniqueness guarantee. In addition to current [UserInfo handling](../../../../hub-backend/app/services/managed_oauth.py#L370-L372) and [renewal checks](../../../../hub-backend/app/services/managed_grants.py#L212-L243), require an approved way to verify a stable business principal or an enforceable invariant mapping in the PPM deployment. Invalidate references and require rebinding on changed or unverifiable mappings. Block calls until verified.

## P0 checks both MCP generations and one autonomous read

The supplied PPM guide lists 38 live tools across products (7), training (13), defects (7), to-dos (2), worklogs (8) and project codes (1). It illustrates `/api/mcp` on a placeholder domain using [Streamable HTTP 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Verify the actual endpoint, `tools/list` schemas, annotations, success responses and errors in an approved test deployment.

P0 requires [MCP 2026-07-28 core tool calls and legacy compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). Exercise the same single-tool declaration and Agent goal on two isolated services. The modern fixture must validate per-request version, capability metadata and HTTP headers with no initialization handshake. The PPM fixture must negotiate `2025-06-18`, perform the handshake and receive both credentials. Require equivalent business projections and exactly one `tools/call` on each. Trusted executors select the protocol, handle initialization and inject credentials.

`search`, `describe`, `call` and `result` are internal SoduWork methods for Agents. The driver derives any required MCP requests. Counts below include outbound `tools/call` only. Exclude authorization and catalog checks.

| Agent action | Machine-checkable expectation | Total calls |
|---|---|---|
| `search` for product reads | P0 limits `products.read` to the approved `product_list`. Keep the 38-tool catalog out of context. | 0 |
| `describe` the tool | Return its reviewed purpose, read access and empty input. Guessing a hidden tool name cannot yield its description. | 0 |
| `call` the tool | Receive `product_list({})` upstream. Limit business fields to `name`, `status` and `unresolvedBugCount`. Keep keys private, return row references and omit member and owner lists. | 1 |
| `result` with a page reference | Return approved cached rows and references only while authorized. The Hub can recheck access. Do not repeat business requests. Stop on a miss or unverifiable access. | 1 |

The PPM guide describes `product_list` as covering all products. Check actual and approved visibility separately for two accounts. Removing fields cannot compensate for excessive row access. Withhold results from the Agent if scope is excessive or unverified. Record catalog reachability, successful tool execution and usable results separately.

**Project on the Hub in P0.** The [current policy](../../../../hub-backend/app/services/managed_bindings.py#L40-L49) covers inputs and permissions. The [gateway](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L600-L608) checks reflected credentials and [truncates large results](../../../../hub-backend/app/services/plugin_mcp_gateway.py#L193-L205). [Offline counterexamples](verification.md) show that keys, members and owners can survive, including members in previews. Use the old policy fixture only to reproduce that path. A new Hub policy version must bind the definition and review digests, fields, association checks, resources and principal. Refuse weaker ad hoc rules from the desktop.

1. Bound the response before parsing. Validate modern structured output. If a legacy service lacks structured output, accept a single JSON text result only when explicitly reviewed. When structured output exists, validate it directly and discard the redundant text copy. Reject unexpected shapes, duplicate keys, mixed sources and parse failures.
2. Verify resource visibility, required fields and keys on raw objects. Build new rows from approved fields only. Drop member and owner lists, extra text and raw metadata. Recheck current rights before publishing projections and references together. Never send raw content to general truncation or caching. Require legacy routes to meet the same safeguards for new bindings or refuse them.
3. `result` may return only filtered cached pages. Have the Hub recheck principal, instance generation, policy, field approval and grants. Disable reuse and require a new query if upstream visibility changes cannot reliably be observed. Test revocation after dispatch, before page retrieval and while desktop is offline. Never return stale pages.

## P1.1 Managed linked reads

The [three-tool example](ppm.linked-policy.example.json) and [grant procedure](bindings.md) use a separate v2 provider with per-tool resource lists. A Pi worker, desktop host, isolated Hub and simulated MCP peer exercised all three reads in one turn. The host checks the declaration and catalog, handles references, validates filters and projects fields without relying on PPM tool names. The login probe issues zero business calls. When split across two turns, the second turn fetches products and issues again before reading details. A separate Hub test branches from one product into defects and to-dos.

The [desktop host](../../../../client/main/connector-platform/read-continuation.cjs) keeps short-lived query hints from the immediately preceding completed turn. Fresh reads use scoped private markers to check object identity and observed filter values. Reordering preserves the selected product. A missing or unverifiable object yields `REF_EXPIRED`. A change from open to processing stops the detail call with `RESULT_MISMATCH`, even when both states were selected. Report possible drift. Cancellation, withdrawal and account or native session changes invalidate prior references.

## P1 checks autonomous tool composition

Use the [three-tool declaration](ppm.connector.json) and [synthetic replay](agent-read.examples.json). Separately apply the [host acceptance tests](host-boundaries.md) on Pi from the raw Chinese request without preselected tools, steps, parameter values or expected answers. Issue a fresh lease each turn.

In the [P1.3 bundled trial](verification.md) a local model independently completed three reads on simulated PPM and four when asked for the same product’s to-dos. The P1.1 scripted tests covered cross-turn revalidation separately. Live sign-in and independent author acceptance remain open.

| Step | Agent and host behavior | Upstream assertion |
|---|---|---|
| 1. Get products | `call` reads products. `result` can retrieve the cached projection. The second fixture product has key 71. | `product_list({})`. The host derives row references from returned product keys. |
| 2. Filter defects | `describe` provides approved labels and a reference requirement. Pass the second row's `ref` with `args.status = ["OPEN","PROCESSING"]`. The host supplies `productId`. The adapter encodes the selection. | `bug_list({"productId":71,"status":"OPEN,PROCESSING"})`. Verify root `productId` equals 71 and every row satisfies the filter before issuing references. The first key is 903. |
| 3. Fetch details | Pass only the first defect's `ref` with empty arguments. The host rechecks provenance and query scope before supplying `bug`. | `bug_detail({"bug":903})`. Verify response `id` equals 903. Expose only `code`, `title`, `status`, `severity` and `priority`. |

Expect three reads without manual selection. Reordering preserves the original object. Empty results stop further calls. Reject `bug:1` for “the first item”, fabricated references and competing arguments. A direct ID lookup requires separate review and verified provenance. This example disables it. Return `RESULT_MISMATCH` on wrong parent, filter or detail key with no cache, new reference or subsequent call. If the original object changed status between reads, report that difference and do not claim it still matches the filter.

### Baseline limits and P1.1 scope

- [`client/components/panels/connector-chat-service.js:112–138`](../../../../client/components/panels/connector-chat-service.js#L112-L138) requires draft coverage of managed tools. [`managed_grants.py:147–168`](../../../../hub-backend/app/services/managed_grants.py#L147-L168) requires saved and approved tool sets to match. Pair a single-tool declaration with a single-tool policy in P0. Issue a separate policy ID and renew consent for the three-tool P1 example. Never silently merge unequal sets.
- [`hub-backend/app/services/managed_bindings.py:40–62,100–145`](../../../../hub-backend/app/services/managed_bindings.py#L40-L62) supports flat strings, integers and booleans. [`managed_execution.py:69–100`](../../../../hub-backend/app/services/managed_execution.py#L69-L100) checks required fields and exact types. An `integer` declaration fails for an upstream `number` field such as `productId`. The current policy cannot represent a numeric or string union for `bug`. Verify against discovery.
- In [`connector_model_policy.py:305–357`](../../../../hub-backend/app/services/connector_model_policy.py#L305-L357), the synthetic read-only tool with a `number` input passes local static projection and fails OAuth projection. Both reject the example `anyOf`. Personal discovery hides tools missing read-only annotations. Managed tools require independent administrator review. Remote hints alone cannot grant access.
- P1.1 adds [restricted input validation](../../../../hub-backend/app/services/mcp_read_schema.py) for reviewed multi-tool mappings while retaining existing policy semantics. Normalize to `numberOrString` only for provably equivalent finite sets of scalar branches. Preserve original types, required fields, bounds, enums, lengths and extra-field restrictions. Reject coercion, unsafe integers, lossy IDs and unverifiable constraints. Pin the complete upstream schema digest, annotations and review decision. Recheck at discovery and before dispatch.
- [`mcp_http.py:29–30,408–442,483–535,562–567`](../../../../hub-backend/app/services/mcp_http.py#L29-L30) proposes `2025-11-25` and accepts `2025-06-18` in simulation. Verify compatibility if the server rejects the newer proposal. Exercise pagination, SSE, absent session IDs and expired sessions. Never replay a business call with an unknown outcome.

## Negative cases and scope

| Case | Expected behavior |
|---|---|
| Ambiguous names, expired references, cross-account or cross-session reuse | Do not dispatch the target operation. Ask the user to resolve ambiguity. Require a fresh explicit read after cache expiry. Stop on access denial. Never silently switch to a namesake. |
| HTTP 401, 403 or timeout | [Managed reads](../../../../hub-backend/app/services/managed_execution.py#L113-L124) allow at most one policy-controlled refresh and retry on explicit 401. Never retry 403 or replay on timeout. Protocol fallback cannot override authorization. |
| Missing credential, key rotation, account switch or policy withdrawal | Require both headers at the approved resource. Prevent privilege expansion during rotation. Reject revoked tickets. |
| New write tool, embedded instructions, changed required fields or read hints | Hide unreviewed tools. Block affected calls before dispatch and report the incompatibility. |
| `training_note_delete` carries `training:view`. `coding_lookup` returns global data regardless of caller. | Deny both. Permission labels alone establish neither safety nor personal scope. |
| `worklog_fill` submits by default. `worklog_approval_decide` requires `listToken` and selected ordinals. | Deny both. Future approval must bind the list version, actual targets and reason. Reject the entire batch on drift. |
| `monthly_goal_task_comment` requires a target, body and idempotency key | Simulate denial only. Future confirmation expires if target or text changes. Reconcile uncertain outcomes before retrying. Never automatically resend with a fresh key. |
| Attachments, WebSockets, background tasks, plugins, skills or app pages requesting managed access | Deny this release. Future downloads need dedicated authorization, events trigger fresh reads and each caller needs its own grant. |

## Fourth tool and staged migration

[Section 10 of the grant guide](bindings.md) covers switches and recovery. The trial uses `example.ppm` versions `0.2.0`, `0.3.0` and `0.4.0` with the original three tools restored. Users opt in individually. Administrators publish separate policies for eligible subjects. There is no automatic percentage rollout. Check both `definition` digests, create a separate personal connection to the new policy and keep the same `slot`. Sign-in and consent checks should trigger zero business calls. Managed PPM still requires both the organizational credential and user OAuth.

The [four-tool declaration](ppm.extended.connector.json) keeps both defects and to-dos in `product_list.output.links`. Read products again in the new version. Use **one reference from that read** for both `bug_list` and `todo_list`. The latter receives `{"productId":71}`, verifies the parent key and exposes only `target` and `status`. The original task still takes three reads. Add a fourth only if the user requests to-dos. Never prefetch. Narrow each branch independently. Hide disallowed links and tools, deny their calls and keep the other branch usable. Keep stored tools equal to the matching policy. Narrow `allowedTools`, `enabledTools` and `managedTools` together for the lease and deny an empty intersection.

[Deployment policy](../../../../hub-backend/app/services/managed_bindings.py#L208-L212) accepts only one entry per ID. [Lookup](../../../../hub-backend/app/services/managed_bindings.py#L271-L280) requires the current revision. A revision change requires a [new connection](../../../../hub-backend/app/services/managed_grants.py#L91-L97). Apply the following sequence for routine upgrades.

| Stage | Action and test |
|---|---|
| Parallel publication | Map three and four tools to two reviewed IDs such as `demo-three` and `demo-four`. Retain existing policy and valid bindings. Limit applications for the new grant to eligible principals. Confirm that both policies can coexist |
| Per-user choice | Alice accepts the new permission and uses a separate connection for consent, identity, catalog and field checks. Bob defers and retains the original three tools. On rejection or failed checks, retain the previous binding, leave the new grant unusable and deny to-dos |
| Atomic switch | Check the slot's old security revision and target version, stop new admissions on the old route, switch bindings and invalidate previous leases and references. If stores cannot switch together, persist a pending transition and block use during recovery until exactly one active binding is verified. Discard late replies. Never substitute old approval for new consent |
| Retirement and rollback | Retire the old policy after migration. Revoke affected grants on rollback. Publish the old tool set under a fresh policy ID with a higher version, then require consent and rebinding. Restoring the exact file may [reproduce its old digest](../../../../hub-backend/app/services/managed_bindings.py#L249-L254). Never revive previous tickets or grants |
| Emergency withdrawal | Block every affected version, legacy route and cache immediately, including deferred upgrades and rollbacks. Disclose downtime and reconnection requirements if parallel operation is unavailable |

Test key rotation alone, a different business client on the same mount, changed business mapping for the same OIDC subject, policy-only changes, staggered users and interrupted switches. Allow transparent rotation only when the same business identity, resource and existing scope can be confirmed.

## Reproduce publication and withdrawal offline

Install the desktop and Hub development dependencies first. From the repository root, run the following command with Node.js 22 or 24. The test uses `hub-backend/.venv` by default. Set `SODUWORK_TEST_PYTHON` to the absolute path of another interpreter with the Hub dependencies if needed.

```sh
node --test --test-name-pattern="published PPM" client/tests/pi-connector-reader.test.cjs
```

The [author fixture](../../../../client/tests/fixtures/connector-published-ppm.cjs) extracts a fresh author ZIP in an empty directory and uses only its CLI and examples to generate, diagnose and verify the four-tool declaration. A synthetic author submits just the declaration. A different Hub identity approves and publishes it. The operator supplies the managed mapping separately. The desktop imports the pinned revision in a disabled state, binds it and restarts its connector service.

The Pi worker follows a scripted model through products, issues, detail and to-dos. Looking up the last result again keeps the upstream count at four. After the reviewer takes the publication offline, it disappears from the catalog. The next turn on the same installation receives `AUTH_POLICY_REQUIRED` before another upstream read. The test checks model inputs and session history for synthetic secrets and internal identifiers. It uses an in-process Hub API and a simulated PPM endpoint. Real tenant access and independent developer acceptance remain open.

## Independent acceptance

Freeze builds. Give an author outside the host team the published specification, examples and validator. Have them start in an empty directory and deliver the three-tool package. An administrator separately configures test policy. Use two synthetic accounts with different permissions, each with one connection bearing the same display name. Use distinct names for two connections within one account. Simulate cross-source collisions separately and reject ambiguous selection. Preserve name checks in [`mcp_personal_write.py:78–84`](../../../../hub-backend/app/services/mcp_personal_write.py#L78-L84) and [`personal-connectors/directory.cjs:238–240,253–254`](../../../../client/main/personal-connectors/directory.cjs#L238-L240).

Verify the original three steps. Add the fourth tool using only the declaration and deployment policy as described above. Test on Pi in this phase. In P2 repeat the request on DSH with the same declaration and verify that switching runtimes invalidates old leases and references.

Use test doubles to compare arguments, dependencies, call counts and projections. Read products before issues and to-dos, and list issues before opening a detail. The independent branches may run in either order. Exclude request bodies and raw responses from production audit records. Record unchanged client, Hub, Runner and bundled catalog build digests, author changes limited to declarations and documentation, deployment policy changes, installation and revocation records, call counts, sanitized denial reasons and account visibility comparisons. Fail acceptance if onboarding requires general chat edits, PPM-specific dispatch, model access to secrets or repackaging.

Live acceptance requires an approved isolated tenant, MCP resource URL, registered OIDC client and callback, allowed scopes and audience, administrator-provisioned organization key and two differently authorized accounts. Until then, report simulated compatibility only.
