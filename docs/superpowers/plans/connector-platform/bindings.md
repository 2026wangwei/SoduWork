[简体中文](bindings.zh-CN.md) · **English** · [Architecture](README.md) · [Verification](verification.md)

# Grant read access to chat and installed recipients

The local ERP GET, [six bundled read pilots](builtins.md), managed PPM list and linked PPM tools have all run on synthetic data. Addresses, accounts, digests and resource IDs below belong to the fixtures. The author supplies the portable declaration, an operator independently reviews the target and permissions, and the user confirms. Chat requires no PPM-specific tool registration.

For enterprise review, target selection and revocation see [Hub review and publication](hub-review.md).

## 1. Check the declaration and enable the desktop experiment

Run offline checks from the repository root. The returned `definition` pins the complete canonical declaration. A passing result still says `enabled: false` until a separate grant is issued.

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/check.cjs < "$base/erp.connector.json"
node tools/contracts/connector-read/check.cjs < "$base/ppm.product-only.connector.json"
node tools/contracts/connector-read/check.cjs < "$base/ppm.connector.json"
```

Before desktop startup set `SODUWORK_CONNECTOR_IMPORT=1`, `SODUWORK_CONNECTOR_BINDINGS=1` and `SODUWORK_CONNECTOR_READS=1`. Setting `SODUWORK_CHAT_CONNECTOR_READS=0` overrides ordinary chat access. Import controls first installation and access to the upgrade pilot in section 10. In **My Connectors** select **Import connector declaration**, review and install. Open the installed declaration and review access. Users can select only independently approved targets. Each installation retains one grant. A replacement supersedes the previous grant.

## 2. Local ERP

The [local driver](../../../../client/main/connector-platform/local-read.cjs) reads a policy file held separately from the declaration and workspace. Set `SODUWORK_CONNECTOR_LOCAL_POLICY` to its canonical absolute path and `SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256` to the lowercase SHA-256 hex digest of the **exact file bytes**. A trusted operator should control the policy and startup environment. Allow one target and one GET tool per definition digest. Use Unix milliseconds for `expiresAt`.

```json
{
  "version": 1,
  "bindings": [{
    "definition": "73d8561a024a89ad746794436bd3e6a5efe9fe7a907e3bf2c2726562ac7d4628",
    "slot": "orders",
    "target": "https://erp.example.invalid",
    "tool": "list_orders",
    "fields": ["status"],
    "resources": [91],
    "reviewer": "fixture-review",
    "expiresAt": 1893456000000
  }]
}
```

The user enters a personal key on the desktop and checks the target, tool and fields in a native dialog. The key is encrypted with the grant in a dedicated account and device store. The driver checks the public HTTPS target and TLS before attaching the Bearer credential. Redirects and automatic retries are disabled. “Show the latest #orders order status” uses `limit: 1`. An approved row exposes status and an ephemeral reference. One unauthorized row blocks the entire page.

## 3. Single-tool managed PPM

1. Register a dedicated pilot provider following the [managed deployment guide](../../../../hub-backend/CONNECTOR_OAUTH.en.md). Enable `SODUWORK_CONNECTOR_READS=1` and `SODUWORK_CONNECTOR_MCP=1` on the Hub. Configure `CONNECTOR_BINDINGS_FILE`, `CONNECTOR_OAUTH_KEY`, a protected organization key mount, OAuth registration and callbacks. Use HTTPS. The desktop allows loopback HTTP for tests.
2. See the [synthetic v1 example](ppm.policy.example.json) for base fields. Review one zero-argument list tool. Pin its `schemaDigest` to the actual upstream `inputSchema` using [digest](../../../../hub-backend/app/services/mcp_read_schema.py). The fixture `{"type":"object","properties":{}}` yields `efddc7bd8bbcef73a14eb1ace1ffdaec81e518ef1e13c1e9271d0b8acb694a49`. If the upstream publishes `outputSchema`, pin `outputDigest` in the review file too.
3. Prepare the following review outside the repository. Replace the empty `declaration` with the full [single-tool object](ppm.product-only.connector.json) and verify its digest. Each subject maps a Hub user (`owner`) to a verified stable upstream subject (`account`) and approved integer keys (`resources`). Set `stableSubject: true` only after verifying that the business account mapping is stable. Stop if unverifiable. Keep policy, subjects and resource lists outside the portable package.

```json
{
  "provider": "managed:demo",
  "slot": "ppm",
  "reviewer": "fixture-review",
  "expiresAt": 1893456000000,
  "stableSubject": true,
  "definition": "0191348be3fa75a89e80093c6b2c88c1b14378a1116c2e5f810fe57e56a1b4ad",
  "declaration": {},
  "wire": "auto",
  "fields": ["name", "status"],
  "subjects": [{"owner": "alice", "account": "fixture-subject", "resources": [71, 91]}]
}
```

4. In a protected `hub-backend` environment set `REVIEW_FILE` to the reviewed input and `NEW_MAPPING_FILE` to a fresh private output path. First run the first Python command below. It seals the review against the existing deployment and authorization server. Copy the single ciphertext line to the matching binding's `readMapping` and set the root `schemaVersion` to `2`. Then use the second command to check the candidate deployment file. Publish atomically after validation and synchronize all nodes and keys. Keep ciphertext, inputs and credentials out of logs.

```sh
umask 077
.venv/bin/python -B -m app.services.connector_read_policy < "$REVIEW_FILE" > "$NEW_MAPPING_FILE"
.venv/bin/python -B -m app.services.managed_bindings
```

5. `wire: "modern"` requires the modern protocol. `"auto"` permits a legacy handshake under the [compatibility rules](mcp-compat.md). Structured results are the default. An explicit review can enable `allowLegacyText: true` only for `wire: "auto"` with no output digest. The initial probe checks discovery, catalog and identity only.
6. Missing policy refers the user to an administrator. When exactly one eligible login provider is available, sign in through the existing browser flow, save the connection, then return to the declaration to review and confirm. Users never enter an organization key. Ask an ordinary Pi chat to “List products from #ppm”. The fixture publishes only name and status. The Hub uses both credentials and keeps real keys and raw responses private.

## 4. From a product list to filtered defects and details

The P1.1 [three-tool declaration](ppm.connector.json) and [deployment and review example](ppm.linked-policy.example.json) are separate deliverables. Use a distinct managed provider for the new tool set. Both declarations share a logical ID. Revoke and remove the old example before trying the new one under the same account. Its grant cannot authorize additional tools.

1. Review the upstream catalog and business permissions. Extract the example's `deployment` object as a separate v2 candidate file and point `CONNECTOR_BINDINGS_FILE` at it for sealing. Keep it unpublished. The sample `schemaDigest` values match only the [synthetic catalog](../../../../hub-backend/test_connector_read_channel.py). Review each complete input schema and digest for the actual deployment. Also pin an output digest for every published output schema.
2. Insert the complete declaration object at `review.declaration`. Verify that `review.definition` equals the preflight digest. Use just that `review` object for the review input in the previous section. Approve root columns in `fields` and root keys in `subjects[].resources`. Set `related` and `subjects[].relatedResources` separately for every child tool. Listing an issue grants no automatic permission to read its details. Production access requires independent review.
3. Run the sealing command above. Put its ciphertext at `bindings[0].readMapping` in the candidate, then check and publish. Extended parameters are disabled without a sealed mapping. Keep the example container, review input and unsealed file off the desktop. Retain the registered OAuth client, individual login and organization key.
4. Install the three-tool declaration, select the saved account, check each tool and field in the confirmation and try “List open or processing defects for the second product and open the first match” in ordinary Pi chat. Expect three business reads in one turn. In the [bundled Pi trial](verification.md) a local model chose tools autonomously against simulated PPM.

**Execution limits.** A deployment can have up to eight tools. The first lists objects with no arguments. Each child has one parent. The current subset uses lossless integer keys, reviewed comma-separated selections and structured results. Upstream reference inputs can declare `integer`, `number` or a strict number/string union. The host supplies an integer. Every dispatch checks the full reviewed catalog and digests. Stop on repeated filters, parent or detail mismatches, changed filter values or any unauthorized row. See the [four-tool branch](ppm.extended.connector.json) for an extension requiring separate review and consent.

**Follow-ups.** Only the immediately preceding successful turn in the same native chat can supply a hint within its 120-second window. A new lease re-runs the original parent queries and checks private equality markers for identity and filter values. Match by identity after reordering. Stop on a missing object, changed status or unavailable check field. An earlier lease, page or row handle cannot fetch data directly on the Hub. Splitting the list and detail into two turns costs two initial reads, two fresh lookups and one detail read. Cached retrieval alone never issues business queries.

### Four-tool offline comparison

An operator can use a separate [synthetic review candidate](ppm.extended-policy.example.json) with the [complete synthetic catalog](ppm.tools.example.json). From the repository root run the following command. In the extracted ZIP use `node connector.cjs managed-check` with the three corresponding paths. Keep the candidate outside the author ZIP.

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/kit.cjs managed-check "$base/ppm.extended.connector.json" "$base/ppm.tools.example.json" "$base/ppm.extended-policy.example.json"
```

`catalog.pins` follows declaration order. Pin the SHA-256 of each entire `inputSchema` as `bindings[0].tools[i].schemaDigest`. Hash `outputSchema` separately for `review.outputDigest` or `review.related[name].outputDigest`, using an empty string only for an absent schema. Use [Hub encoding](../../../../hub-backend/app/services/mcp_read_schema.py) with recursively sorted keys, unchanged array ordering, compact UTF-8 and no ASCII escaping. This differs from the local whole-tool digest. On mismatch inspect `toolIndex` starting at zero. The command compares the dual-authentication shape, definition, tool names, declared parameters, visible columns and pins. It never verifies live access or issues a mapping. Repeat steps 1–3 above for the new provider and all four resource lists.

## 5. Leases and withdrawal

- A [desktop grant](../../../../client/main/connector-platform/binding-host.cjs) lasts up to 30 days, bounded by review expiry. List status reflects local state. Discovery and reads recheck Hub authorization. The main process grants each turn separately. The worker sees four methods. Live PPM and the full tool catalog remain untested. Successful DSH calls are a P2 target.
- The [Hub channel](../../../../hub-backend/app/api/connector_reads.py) has five POST actions, `resolve/open/call/result/close`. All require a device session. Only `open` also requires the device key held by the main process. Each turn allows one ticket lasting up to 120 seconds. Single-tool tickets allow one dispatch. Linked tickets allow up to eight business reads, 48 combined calls and retrievals, and 256 KiB of cumulative delivery. Retrieval rechecks authorization and the whole page. Never replay an uncertain outcome.
- Tickets, cached pages and closed-turn markers live in one process. Limits are 32 per device and 512 per process until expiry. Use one worker or pin the device and turn to the same worker. There is no cross-worker deduplication. Start a new turn after process loss.
- Revoke access or uninstall to end the local grant and in-flight reads. Previously delivered messages remain. Disable binding or reading and restart to stop the feature. To withdraw server access remove the entire dedicated deployment or revoke user access. **Removing only `readMapping` restores the old path for legacy parameter types.** Extended parameter types require a mapping at runtime. Adding or resealing a mapping changes the policy revision and requires sign-in and review again. Unmapped deployments keep their prior behavior. No Hub business table was added.

## 6. Pilot with an existing local sign-in

P1.8 offers bundled definitions under “Available local connections”. Each requires separate approval. Gmail still supports the file import below. See the [pilot guide](builtins.md) for Drive, Jira, HubSpot, MySQL and MongoDB.

The [Gmail inbox declaration](../../../../client/main/connector-platform/builtins/gmail.connector.json) uses `builtin.oauth/1`. Only the [bundled adapter](../../../../client/main/connector-platform/builtins/gmail.cjs) paired with the exact reviewed declaration can reuse a saved account. A changed name, purpose, field, tool or scope cannot inherit access. Bump the review revision and request fresh consent when the upstream behavior or projection changes. Prefer standard drivers with independent policies for third-party services.

1. Configure a Google desktop application following the [local sign-in guide](../../../../hub-backend/CONNECTOR_OAUTH.en.md). In addition to the section 1 flags, set `SODUWORK_CONNECTOR_BUILTIN_READS=1` before starting the desktop. The pilot is off by default.
2. Sign in to Gmail through the system browser from the connector directory. Enable the approved local read-only connection. Use a distinct plain label such as “Work”, without addresses, secrets or control characters. Allow both `list_messages` and `get_message`. Manual tokens, shared accounts and personal connections stored on the Hub are ineligible.
3. Import the file above and review the grant. Select one connection if several qualify. Confirm the label, `INBOX`, tools and fields in the native prompt. The grant pins the selected connection and authorization revisions. The existing local directory still manages the tokens.
4. In ordinary Pi chat, ask “Show the subject and date of the first message on the second inbox page for #soduwork-gmail-inbox-read”. Use this complete, space-delimited selector. It exceeds the 24-character limit for legacy tags. Conflicting service names and send or reply requests receive no tools from this grant. The existing Gmail workflow remains separate.

Each page exposes only the page-relative `position` of up to ten rows. To continue, the Agent supplies the single-use `Page.next` as `cursor` for the same tool and arguments. A detail call requires a row reference from this turn. The host supplies the true message key and `format=metadata`, checks the returned key and inbox label, and projects only the available `subject` and `date`. Content screening may reject subjects containing addresses, instructions or sensitive data. Message bodies, senders, thread keys, raw paging tokens and credentials stay outside Agent results. The pilot excludes cross-turn paging, arbitrary search, attachments and sending.

Cache retrieval checks local sign-in, connection, grant and turn. Remote withdrawal becomes observable on an access rejection or refresh. Revocation or uninstall leaves the personal account intact. Disable `SODUWORK_CONNECTOR_BUILTIN_READS` and restart to stop the pilot. An already dispatched request may complete upstream. Its late result is discarded.

## 7. Public client for managed MCP

Existing deployments and the PPM sample retain the registered `clientId` by default. Only after an administrator verifies server support and completes independent review should a deployment enable Client ID Metadata Documents following the [Hub guide](../../../../hub-backend/CONNECTOR_OAUTH.en.md). For the synthetic three-tool sample, change `authorizationServers.company.discovery` to `mcp`, remove `bindings[0].clientId`, set `bindings[0].clientRegistration` to `metadata` and `bindings[0].tokenAuth` to `none`. Fix the HTTPS `HUB_PUBLIC_URL` before resealing and publishing as in section 4. Sign in and grant access again. Offline verification checks configuration only. Live authorization also needs a reachable public document and issuer support. User sign-in, business identity mapping and the PPM organization credential remain required.

## 8. Share a local REST read with an installed recipient

P1.2 uses the same declaration and credential as section 2. Each additional recipient needs its own operator review and native confirmation. The experiment is off by default. It currently requires an active chat grant. It cannot provision an app-only credential. Managed PPM, Gmail OAuth, tasks and automation are outside this pilot. Section 9 covers external MCP.

### Package author

Use the [author kit](authoring.md) to generate a reference and check the expected slot, tool and definition digest. Recipients still need the independent approval below.

A personal method plugin can ship instructions and one UTF-8 reference at `references/soduwork-connector.json`. A personal skill contains only `SKILL.md` and that file. The reference is at most 1,024 bytes and the instructions are at most 32 KiB. The four keys below pin a single tool to the ERP declaration from section 2. Omit service addresses, account selectors and permissions. Changing the declaration requires updating the digest.

```jsonc
{
  "version": 1,
  "slot": "orders",
  "definition": "73d8561a024a89ad746794436bd3e6a5efe9fe7a907e3bf2c2726562ac7d4628",
  "tool": "list_orders"
}
```

A local packaged app instead declares only `connector.read` on a `workspace.navigation` entry. Follow the [SDK 1.8 example](../../../../client/sdk/README.md) and bundle dependencies locally. Only the committed primary document may request a known slot and tool. The page receives projected rows with no references or discovery API.

### Operator and owner

1. Install the package before review. Trusted desktop tooling calls [`inspect(app, identity, {kind, id})`](../../../../client/main/connector-platform/installed-recipient.cjs) for a plugin or skill. Use only the returned `principal` and `label` for the recipient record. Check the dependency against the reviewed declaration, slot and tool. For a page call [`principal(app, pluginId, contributionId)`](../../../../client/main/work-preview-app-reader.cjs) with the active account and settings store. Include its exact `origin` and the reviewed `contributionId`. These are main-process helpers. There is no self-service export yet.
2. Set policy `version` to `2`. Add a `recipients` array to the reviewed binding from section 2. Replace the placeholder below with the actual installation digest. Each binding accepts up to 16 distinct kind/ID pairs. Both lists must be nonempty subsets of the binding. Omit the array for chat-only bindings. Version 1 rejects recipient records. Re-pin the complete file. Changes invalidate earlier approvals for that file.

```jsonc
{
  "kind": "skill",
  "id": "approved-items",
  "digest": "<installed principal digest>",
  "label": "approved-items",
  "purpose": "Show order status",
  "fields": ["status"],
  "resources": [91]
}
```

3. In addition to section 1, set the switches for the intended callers before startup. The values are `SODUWORK_CONNECTOR_PLUGIN_READS=1`, `SODUWORK_CONNECTOR_SKILL_READS=1` and `SODUWORK_CONNECTOR_PAGE_READS=1`. The global override `SODUWORK_CHAT_CONNECTOR_READS=0` stops all four routes in this pilot. Pi also checks that the current account can access `mcp-tools` in the [skill catalog](../../../../client/main/conversation/enabled-skill-catalog.cjs). Local switches alone cannot confer account access.
4. Grant the local connection, reopen its details in **My Connectors** and confirm the recipient, purpose, origin if present, target, tool and fields in the system dialog. Select exactly one installed plugin or skill explicitly for a Pi turn, or open the approved application. Mixed selections and background requests cannot use this grant.
5. Revoke a recipient to stop only its reads. Revoking the connection or uninstalling its declaration stops all four routes. Reinstallation, a changed version or reactivation requires review of the new installation. Older skills lacking installation IDs require reinstallation. Changes to the same package catalog can conservatively end active reads. Reopen affected pages. A settings change also changes a page's approval digest.

The [isolated fixture](../../../../client/tests/fixtures/connector-scope.cjs) constructs all three recipient records, grants a wider field set to chat and starts the same Cordis services used on desktop. The test account, keys and network endpoint are disposable.

## 9. Connect an external MCP service from the desktop

The pilot supports a personal key, one independently reviewed read tool per binding and four callers. The desktop contacts the external HTTPS endpoint directly and owns consent, credentials and projection. Managed PPM still runs on the Hub as described in sections 3 and 4. A personal key cannot replace its organization credential or OAuth.

### Delivery and review

1. The service author ships a portable file like the [observations declaration](observations.mcp.connector.json). Obtain the [single advertised tool record](observations.tool.example.json) from the verified endpoint's `tools/list` independently. Check read semantics, account privileges and resource scope. Treat `readOnlyHint` as one check, never as the authority.
2. Review each argument that may also appear in a header. The example's `limit=Limit` permits copying the `limit` value to `Mcp-Param-Limit`. Proxies may log these values. Omit this option when no arguments use mirrors. Missing, extra or conflicting mappings fail.
3. Run the [offline comparison](../../../../tools/contracts/connector-read/review-mcp.cjs) from the repository root. Supply only the files and approved mappings. No URL, account or key is needed.

```sh
base=docs/superpowers/plans/connector-platform
node tools/contracts/connector-read/review-mcp.cjs \
  "$base/observations.mcp.connector.json" "$base/observations.tool.example.json" limit=Limit
```

Compare the returned `definition`, `tool` and `mcp` with the [example policy](observations.policy.example.json). This check performs no network or policy writes. Success still returns `enabled: false`. Installation and admission remain separate. The tool digest covers the complete advertised record, recursively sorting object keys, preserving array order and hashing compact UTF-8 JSON with SHA-256. A change to descriptions, arguments or output shapes requires a fresh comparison.

### Deployment and consent

- Use the file and hash configuration in section 2 with policy version `2`. Specify a canonical HTTPS endpoint including its path, without user info, query or fragment. Keep the trailing slash on a root path. The `archive.invalid` example works only with the isolated fixture. Set the actual endpoint, resource scope, reviewer and expiry before pinning the exact policy bytes.
- The example policy is chat-only. Add reviewed recipients to the same binding as in section 8. Plugins and skills use `slot: sky`, `tool: list_observations` and this declaration's `definition`. An app uses the same slot and tool. The page SDK currently accepts safe integer arguments only.
- In addition to section 1, set `SODUWORK_CONNECTOR_LOCAL_MCP=1` before startup. Enable the intended recipients as in section 8. Install the declaration in **My Connectors** and review the grant. The native dialog displays the exact endpoint, protocol version, header mappings, tool and visible fields. Confirm each additional recipient separately.
- After approval ask Pi to “Show the latest #sky observation.” Programs submit `{"slot":"sky","tool":"list_observations","args":{"limit":1}}`. A same-turn `result` uses only the restricted local cache. Withdrawal, disabling the pilot or policy drift stops further grants and delivery. Switching the feature on cannot replace consent.

This path pins [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http). See [compatibility](mcp-compat.md) for the supported subset, catalog drift and failure semantics.

## 10. Upgrade or roll back a read declaration

Set `SODUWORK_CONNECTOR_UPGRADES=1` before desktop startup in addition to the switches in section 1. The default rejects duplicate IDs. The pilot requires the existing declaration format, driver and authentication requirements. Built-in account adapters ship with the application. Users switch individually per account and device. Each installation offers one version to the Agent at a time.

1. **Author.** Keep the declaration ID and increase the three-part version. Run `diff` and `replay` in the [offline kit](authoring.md). The kit and desktop share the [change classifier](../../../../client/main/connector-platform/declaration-changes.cjs). An identical digest returns `DUPLICATE_ID`. Changed content without a higher version returns `VERSION_NOT_INCREASED`. A driver or authentication change returns `UPGRADE_INCOMPATIBLE` and requires a separate migration assessment.
2. **Operator.** Review the new digest and retain the original `slot`. For managed deployments keep the old policy and issue a separate policy ID and personal connection. Require fresh `instanceId`, `policyRevision` and `reviewRevision`. Publish by subject and retire the old policy after verification. See [staged migration for PPM](ppm.md). Local policy pins the entire file. For continuous access, include one rule per version in a single file before pinning and approving the earlier version. Appending a rule to a previously pinned file invalidates the earlier approval.
3. **User.** Import the new declaration from My Connectors or inspect the archived Quick Setup card. Check both digests, tool additions and removals, and categories such as field and link changes. For an existing grant, review the new target, tools and allowed fields. Re-enter the local personal key when applicable. Confirm in the native dialog to switch. A declaration without a binding stays disabled. The initial review lasts five minutes. A new selection, changed source, revoked binding or expired login invalidates the pending switch.
4. **Agent check.** Start a fresh Pi chat turn and discover tools under the same slot. The old reader stops. Late replies, row references and cached result handles from the old reader are rejected. Previous calls are never replayed. Approve each plugin, skill and app separately. Update and review package dependencies pinned to the old digest. Existing chat messages remain.

**Failure and recovery.** Cancellation or a failed check leaves the old installation in place, subject to expiry, policy and withdrawal. The [host](../../../../client/main/connector-platform/upgrade.cjs) assigns a fresh installation ID and stages both grants with a transition marker in encrypted storage. It replaces the definition directory next. The installed ID and digest select the usable grant. The desktop main process performs both writes without yielding. If cleanup fails, restart selects only the matching record. The next successful grant write removes the inactive ciphertext. An ambiguous selection denies access. This covers a single desktop process. Cross-device transactions are outside this pilot.

**Stop or restore.** Turn off upgrades and restart to prevent further switches. Completed installations retain their current grants. To stop reads, revoke access or disable reads. Emergency withdrawal also requires action on the server policies. To restore three tools, republish the earlier declaration with a higher version, for example `0.2.0 → 0.3.0 → 0.4.0`, and require full review and consent again. The UI identifies a restoration only if the proposed content excluding its version matches the immediate predecessor and differs from the installed content. Never restore a vault snapshot, old tokens or historical approvals.
