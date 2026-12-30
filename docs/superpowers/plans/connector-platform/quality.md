[简体中文](quality.zh-CN.md) · [Design](README.md) · [Inventory](builtin-inventory.md) · [Verification](verification.md)

# P1.9 business acceptance for bundled connectors

**Recommend only read tools that have passed human business acceptance.** Account consent, valid configuration, identity probes, template review and business acceptance are separate decisions. Quality metadata cannot enable a connection, extend permissions, approve writes or deliver credentials to a model.

## Reading the catalog

| Status | Initial count | Behavior |
|---|---:|---|
| Verified | 0 | Only recommend the listed provider's accepted read tools in `verifiedTools`. Do not extrapolate to other tools, tenants or writes. |
| Pilot | 6 | Gmail, Google Drive, Jira, HubSpot, MySQL and MongoDB passed synthetic checks for [ten read tools](builtins.md). Live business acceptance remains unconfirmed. |
| Pending | 53 | Available for explicit selection. Insufficient evidence for a featured placement. |
| Disabled | 0 | Stop new instances and grants through the template. Existing accounts remain available for management, use, export and revocation. |

Default visibility is a separate setting. Kling, Runway, Volcengine Ark and ElevenLabs are four of the 53 pending entries. Search by name on the desktop. In the Hub connector catalog, use search, the status filters or “Hidden by default”. The default 61 entries consist of 55 bundled providers and six separate system templates. Native platforms and company services are outside these 59 ratings.

## Selecting tools to retest

Run these commands from the repository root. The first lists active pilot tools, including the database pilots. The second compares local changes to drivers, providers, adapters and SDK code against a local Git commit. Replace `origin/main` with the last reviewed commit when comparing releases.

```sh
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --pilots
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --since origin/main
```

The output lists public tool metadata, reasons and checks. Changes to shared implementations include the whole affected group. The comparison covers staged and unstaged changes and new files outside ignore rules. It cannot detect changes in upstream behavior, account privileges or deployment settings. Even an empty result needs human review. Neither command reads accounts, executes tools or changes acceptance status.

## Collecting evidence

Use dedicated test accounts and controlled data within the system owner's authorization. Confirm the service, operations, scope and recipients first. Stay offline without permission. Exclude passwords, one-time codes, tokens, URLs, identities, raw responses and screenshots from forms and the repository.

Run from the repository root using a new filename to protect previously completed forms. Windows users can substitute the full Python 3 path.

```sh
python3 -I -B tools/contracts/connector-read/builtin_quality.py --draft jira > jira-form.json
python3 -I -B tools/contracts/connector-read/builtin_quality.py --review jira-form.json
```

The second command rejects an untouched form. Preserve `provider` and `revision`. Keep only tools that were actually accepted in `tools`. Eligible legacy reads can exceed the pilot projection. Every retained tool must pass every check. Leave incomplete checks false.

| Check | Required evidence |
|---|---|
| authorized | Permission to test, known identity, least privilege and intended target. |
| businessRead | Read controlled records and compare expected results, including applicable empty results, paging or detail. Probes and tool listings alone are insufficient. |
| fieldScope | Inspect fields, references, errors and records reaching the agent. Confirm no excess data or credentials. |
| denial | Verify that unauthorized targets, operations or fields are denied in permitted test cases. |
| revocation | Verify new reads and cache reuse stop after withdrawal and late responses never reach the agent. |

After all checks pass, record `environment=live`, the actual date in `testedOn` (YYYY-MM-DD) and a pseudonymous `review` reference (QA- followed by a positive integer up to 12 digits). Keep the corresponding restricted evidence with the organization. **The validator cannot authenticate a human assertion.** It contacts no service, updates no record and publishes nothing. A reviewer must check the tested version, authorization, execution path and redacted evidence.

## Publishing and reverting

1. After independent review a maintainer puts the accepted form under `providers.<id>.acceptance` in the [bundled manifest](../../../../skills/mcp-tools/connectors/quality.json). Keep the original `pilot` and `listed` settings. Only accepted tools may be recommended. To hide an entry from the default list set `listed=false`.
2. To stop new connections remove the acceptance and set `disabled=true`. Remove the flag to reopen setup. Removed evidence stays removed. To stop current access, revoke grants or disable the account separately. Reimport creates a new instance and is subject to retirement.
3. Regenerate offline author resources and review the inventory differences with the code change. Compare new output before refreshing [builtin-inventory.md](builtin-inventory.md).

```sh
node tools/build-connector-catalog.cjs
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --markdown
node tools/build-connector-catalog.cjs --check
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --check
```

The generator uses Node and the Python 3 standard library. Hub and local Runner use their own bundled records. The offline author catalog carries only public status and tool scope. Update and restart desktop, Hub and Runner together. Older versions do not receive new policy automatically. A changed provider digest invalidates the claim and fails the publication check. The digest covers the normalized provider definition only. Withdraw evidence and retest after material changes to the driver, permissions or upstream service.

This phase adds no online approval database. Managed MCP and browser publication keep their original review flows. DSH and Cordis can later consume the public metadata while the host enforces execution rights.
