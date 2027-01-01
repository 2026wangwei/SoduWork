[简体中文](hub-review.zh-CN.md) · **English** · [Architecture](README.md) · [Managed deployment](bindings.md)

# Review and publish a managed connector in Hub

Connector Management under capability configuration is at `/#/connector-reviews`. It handles managed read-only MCP declarations for ordinary Pi chat and metadata for synthetic browser views. The existing catalog still manages ordinary MCP services. Personal grants stay on the desktop.

## Search and publication diagnostics

The management page uses `POST /api/v1/admin/connector-reviews/search`. Send a JSON object with optional `source`, `status`, `q`, `page` and `limit` (default 30, maximum 100). The UI can include matching driver IDs in `labels` for localized source names. Use the first response's `anchor` on subsequent pages and reset it on refresh or filter changes. Newer submissions appear after refresh. Review decisions can still change counts. The existing unpaged GET remains available. Submitters only see their own versions and counts. Open a detail to inspect the review note.

When no publication target is available, super administrators can use the detail's `targetIssue` to check the managed read switches (`READS_DISABLED`), deployment file (`DEPLOYMENT_UNAVAILABLE`), matching declaration and mapping (`NO_MATCHING_MAPPING`), application registration (`APPLICATION_UNAVAILABLE`) or browser replay evidence (`REPLAY_UNAVAILABLE`). These codes carry no credentials, addresses or exception messages. The publication check remains authoritative.

## Review a synthetic browser adapter

1. Migrate all nodes to `0108_merge_history_reviews`. Use the [author kit](../../../../tools/contracts/connector-read/kit/README.md) in isolation to generate [PPM](ppm.browser.json) or [ERP](erp.browser.json). An integration author submits it and a separate super administrator verifies the source, view, version and field changes. Driver and site stay pinned even after return or withdrawal.
2. An administrator independently runs `node connector.cjs browser-replay connector.json` using a trusted kit. Compare `definition`, `recipeDigest`, browser version, coverage and stops. Follow the [Hub deployment guide](../../../../hub-backend/README.md) to mount operator evidence including `replayDigest`. Do not trust a report provided by the author.
3. Publish against matching evidence. Check both the review status and the active target in the administrator detail view. Missing, expired or mismatched evidence leaves no active target while the record stays `published`. Restoring the original valid evidence can reactivate the listing. **To keep the listing inactive, take the published version offline or revoke it.** Both affect only the catalog. Disable the independent [desktop pilot](../../../../tools/contracts/browser-access/security.md) locally.
4. From the repository root run `hub-backend/.venv/bin/python -B tools/contracts/browser-access/hub-replay.py`. This extracts separate author and operator copies, runs real Chrome and exercises ASGI with temporary SQLite. The test covers missing evidence, restoration after publication, taking a listing offline, republication and revocation. Restoring evidence after taking a listing offline or revoking it leaves the listing inactive. It uses no enterprise site.

## Review managed MCP with PPM

1. Migrate the test Hub to `0108_merge_history_reviews`. Use the same database, deployment, keys and process environment across workers. For new installations set `SODUWORK_CONNECTOR_CATALOG_REQUIRED=1`. Publishing and execution also require `SODUWORK_CONNECTOR_READS=1` and `SODUWORK_CONNECTOR_MCP=1`. Upgrade all nodes before serving traffic. Older workers ignore the new review state.
2. An operator with `integration.manage` imports the author's [three-tool declaration](ppm.connector.json). Upload only UTF-8 JSON up to 64 KiB. Inspect purposes, search terms and exposed fields before submitting. Keep credentials, identities, ciphertext and private addresses out of uploads and comments.
3. A different super administrator reviews the source, digest, tools and changes. Preflight validates the declaration and its relationships. Independently verify the publisher and the service schemas. A reviewer can return a submission with a reason. Ordinary submitters see only their own entries and can withdraw pending submissions or resubmit after withdrawal or rejection. Each attempt retains separate history. With one super administrator, use a regular integration manager to submit and the super administrator to review.
4. Approval moves the submission to the publication queue. Follow the [binding guide](bindings.md) in a trusted environment to check upstream identity, subjects, resource IDs, fields and expiration before deploying the sealed `readMapping`. Hub offers only policies matching the exact declaration and digest. Verify environment, provider, subject count, tools, fields and expiry. Keep organization secrets and subject lists under operator control. If no policy matches, check process flags, mapping, mounts and expiry. Publishing sends no business requests.
5. With desktop import, reads and bindings enabled, open **My Connectors → Import from Hub**. Select the published version, review its tools and install the disabled declaration. Sign in and confirm the personal grant separately. The JSON file workflow remains available. Check the synthetic tenant by asking for open defects on the second product and details of the first defect.
6. Submit the [four-tool version](ppm.extended.connector.json). Verify that the comparison highlights `todo_list`, `todos.read` and the new fields. The live release remains available during review. Keep credential requirements in their original order and use a version higher than every previous release. Publication atomically supersedes the old release and invalidates previous consent. To restore earlier behavior, resubmit it with a higher version.

The desktop queries the directory only when you open it. Device-authenticated `POST /api/v1/connector-reads/catalog` with `{}` returns IDs, versions, definition digests and release revisions for current mapping subjects. Only active, explicitly published MCP releases qualify. The native process sends the selected `definition` and `revision` to `POST /api/v1/connector-reads/declaration` at review and again at confirmation. It recomputes the digest before installation. Both endpoints require the native device proof. No deployment configuration, business calls or grants travel with the declaration. Refresh after a withdrawal, republish or change of account.

## Managed MCP operation and revocation

| Action | Effect |
| --- | --- |
| Take offline | Stop reads for this version. Republishing requires an explicit policy selection and fresh personal consent. |
| Revoke immediately | Retire that version permanently. Revoking a candidate leaves a different live release intact. To stop live traffic, revoke the published version. |
| Change policy, subjects or environment | Replacing or resealing the mapping invalidates the release. After independent review, take it offline and publish against the new target. A changed declaration requires a new version. |
| Inspect history | Expand the details for actions, dates and comments. The general audit log records `connector.review.*` events and digests without policy ciphertext or business responses. |

Each connector ID has at most one pending or approved candidate, one current release and one active enterprise policy. Decisions reference the observed revision. Refresh and reassess on conflict. Hub verifies the release during discovery, issuance, dispatch and delivery. Revocation invalidates cached results and tickets. Requests already transmitted may finish upstream, but late results are withheld. Taking a release offline leaves OAuth accounts and separate identity or tool discovery probes in place. To disable the service completely, withdraw the deployment and upstream access as well.

**Migration.** Outside strict mode, IDs without a review record retain the original independently sealed policy path. The first submission pins existing mapping fingerprints for the transition. It grants no new access. Publication or emergency revocation ends fallback. Strict mode requires a matching publication. Preserve current review, revocation and deployment state during recovery.

**Database rollback.** Disable managed reads and withdraw deployments first. Keep the review table and the `0106` schema. Any browser history blocks downgrade to `0105`, including rejected, withdrawn, offline and revoked submissions. Never delete history to force a downgrade. With only MCP records, `0106 → 0105` removes only `browser_policy`, `site` and `driver`. The `0105 → 0104` downgrade drops the whole review table.

## API and scope

The base is `/api/v1/admin/connector-reviews`. GET the base or `/{id}` for the list or detail. POST the original text as the only property `source` to `/preflight` or `/submit`. POST `action`, `revision` and optional `note` to `/{id}/decision`. Publishing requires `targetId`. Rejection, taking offline and revocation require a reason. The actions are `approve`, `reject`, `withdraw`, `publish`, `offline` and `revoke`. A future review center can reuse the decision contract and revision check while connector services retain validation, policy matching and runtime authorization.

This release has a single review stage. A shared review center, multi-stage routing, developer distribution, publisher signatures and DSH integration belong to P2. Executable uploads and third-party writes remain outside this flow.

## Local regression

Run with dependencies installed. The browser test uses temporary SQLite, the Hub admin API, an isolated Electron profile and synthetic PPM data.

```sh
(cd hub-frontend && npm run build && node --test tests/*.test.mjs)
cd hub-backend
python3 -m unittest test_connector_review_report test_connector_reviews test_connector_read_channel
python3 test_connector_reviews.py --browser
```
