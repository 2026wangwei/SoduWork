# P1.7 connector freeze and acceptance (historical scope)

[简体中文](acceptance.zh-CN.md) · **English** · [Architecture](README.md) · [Results](verification.md) · [Hub operations](hub-review.md)

> This checklist records the P1.7 synthetic acceptance baseline. See the [current scope](README.md) and [verification](verification.md). Direct APIs and bundled database writes have separate checks.

**Independent offline onboarding can start. Live trials and public release remain pending.** The baseline is `7630cd37` plus the connector changes in the isolated worktree. The freeze covers product features and the current trial scope of the `soduwork.connector/v1alpha1` draft. For a blocking fix, record the change, verify new artifact digests and retest affected paths.

| Area | In scope | Deferred |
| --- | --- | --- |
| Authors | Restricted OpenAPI and MCP catalogs, explicit operation plans, two synthetic browser templates | Inferring relationships from arbitrary documentation, arbitrary sites, author scripts |
| Agents | Personal REST and MCP reads. Managed PPM requires both an organization credential and personal authorization in ordinary Pi chat | Inheriting personal grants in background jobs, writes, native DSH invocation |
| Browser | Source pilot for the selected page only. Verify the model and approve a summary each turn. Hub publishes metadata only | Browser reads in the internal installer, live origins, automatic sign-in and paging |

## 1. Independent offline trial

Give a first-time participant only the verified author ZIP and the assignment. Provide Node.js 24 and a dedicated Chrome for Testing. Use synthetic data. Withhold the repository, reference answers and operator configuration. Record any hints and blockers as assisted completion. Track previous independent AI replay separately.

| Assignment | Operator checks |
| --- | --- |
| PPM 1.0.0 under an original namespace, status only | Two accepted, four blocked |
| PPM 1.1.0 under the same ID, adding discovery date | Four accepted, three blocked. The forward diff adds only `date` with `expandsScope=true`. The reverse returns `VERSION_REQUIRED` and exit code 1 |
| ERP 1.0.0 under a different ID, status and request date | Four accepted, five blocked |

Generate, check and replay all three declarations. Each must have `enabled=false` and `reviewRequired=true`. The operator replays the submitted declarations from a separate trusted extraction, checking each stop reason, version and digest. Compare identical inputs and browser versions. A sample ID has different digests from a new ID. Record elapsed time, retries, hints and platform changes. Stop if the task requires core edits, weaker authorization or live access. Preserve evidence for incomplete cases.

### Separate exercise · Share a connection reference

Another participant uses the [kit guide](../../../../tools/contracts/connector-read/kit/README.md) to generate the local observatory REST declaration and reference. The recipient receives the reference and obtains the reviewed declaration, slot and tool independently from the reviewer.

- A matching `reference-check` must retain `bindingRequired: true`. Reject a substituted slot or another valid tool under the same definition. Reject additional account or consent fields.
- Follow the [recipient workflow](bindings.md). Reads must fail before approval. Approve the plugin and skill separately. Revoking one must preserve the other's approved scope. Reinstalling must not revive consent.
- Running `reference` on a managed PPM declaration must return `RECIPIENT_UNSUPPORTED` and produce no reference.

## 2. Entry conditions for live trials

Confirm each site and channel separately. The current package lacks live adapters. Even with permission, prepare a separate reviewed test build. Leave unconfirmed items pending.

1. **Site owner** confirms the test tenant, channel, pages, fields, two read-only identities with different scopes, test window and permitted summary recipients. Confirm MCP access and extension access independently. Never receive passwords, one-time codes, cookies or tokens over chat.
2. **Business reviewer** prepares manual totals for both identities on isolated test data. Compare all five PPM states and discovery dates without assuming an unresolved formula. Compare ERP approval states and request dates. Include empty pages, pagination, date boundaries and differences in row visibility. Require exact counts and label a partial view as such.
3. **Security reviewer** starts with local preview. Test cancellation, account changes, revocation, expiry and late responses. Refusal must send no summary to the model. Stale grants must stay invalid. Test model delivery only after separate approval and check that only approved counts arrive. Delivered data may persist in chat history.
4. **Stop and recover** on unauthorized fields, mixed identities, credential collection, writes, extra tool calls or ambiguous scope. Disable local `connector-browser-reads`, unset `SODUWORK_BROWSER_READS` and restart. Take the current Hub listing offline or revoke it. Withdraw upstream access separately if needed. Check that restoring evidence leaves the stopped listing inactive. Keep `0106` history and follow the [rollback guide](hub-review.md).

## 3. Separate release checks

- [ ] Test upgrades, concurrent publication and revocation, evidence changes during lock waits and recovery of history and current grants on isolated PostgreSQL. All Hub nodes must use consistent versions and evidence.
- [ ] With a human tester, verify supported enterprise sign-in and production OS storage across restarts, unlock refusal, revocation and account switching. Reject plaintext fallback.
- [ ] Complete a full Gitleaks scan. Verify production signatures, applicable notarization, native installation, updates, shutdown and process tree cleanup on target platforms. Treat mock storage and source tests as supporting evidence only.
- [ ] Review human onboarding, tenant trials and synthetic replay separately. Assign changes in product scope to another version. The next DSH and Cordis integration phase remains in P2.

Record one row per case. Use redacted report references. Omit accounts, real business rows, addresses and secrets.

| Case and channel | Version and digest | Environment and role code | Expected and observed | Decision and blockers | Reviewer code and date | Evidence ID |
| --- | --- | --- | --- | --- | --- | --- |
|  |  |  |  | Pending |  |  |
