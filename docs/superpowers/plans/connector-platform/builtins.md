[简体中文](builtins.zh-CN.md) · [Architecture](README.md) · [Inventory](builtin-inventory.md) · [Verification](verification.md) · [P1.9 acceptance](quality.md)

# P1.8 bundled read pilot

**No provider needs removal on architectural grounds based on this review.** The inventory covers 59 bundled definitions and 221 tools. Six providers offer ten optional read operations. The other 53 keep their existing paths. No default entry has been removed and no access granted automatically. P1.7 third-party protocols, managed PPM and synthetic browser trials retain their scope. The frozen desktop build does not contain this update.

## Decisions for the default directory

| Recommendation | Providers | Rationale |
|---|---|---|
| Review default visibility first | Kling, Runway, Volcengine Ark | Ordinary chat reads can only look up progress by task ID. Generation involves charges and stays outside the pilot. The bundled Kling driver expects the older AK/SK pair and cannot use a single new API key. |
| Review default visibility first | ElevenLabs | Ordinary chat reads can only list voices. Speech generation needs separate quota and consent controls. |
| Defer general migration | Salesforce, Telegram, Trello | Salesforce needs fixed SOQL, bounded results and paging. Telegram and Trello put credentials in the path and query respectively. Review transport and log redaction separately. |
| Review by protocol | Linear, Shopify, Dropbox, GA4, Google Ads, Notion | Verify fixed GraphQL or POST bodies, pagination and response mapping. Linear has separate OAuth MCP and personal API key routes. |
| Keep specialized execution | Seven database and seven cloud providers, S3, Tencent Meeting, Kling | Keep database restrictions, signing, resource access or object transfer in their current drivers. Migrate individual approved operations. This category overlaps earlier rows. |

If users primarily need generation, consider hiding those four default entries while preserving access to existing connections and a way to restore visibility. Retain entries used for task monitoring or voice selection. Check accounts, dependencies, usage and recovery before deleting any implementation. Source inspection cannot establish usage.

45 definitions explicitly report no live connection test. Manual acceptance for the other 14 remains unconfirmed. Routine health checks for 15 providers, including HubSpot, verify only configuration. An identity probe also leaves business permissions untested. The inventory excludes six separate system MCP templates, three desktop platform CLIs and scheduler integrations.

## Offline pilot

1. In an isolated desktop environment enable `SODUWORK_CONNECTOR_IMPORT=1`, `SODUWORK_CONNECTOR_READS=1`, `SODUWORK_CONNECTOR_BINDINGS=1` and `SODUWORK_CONNECTOR_BUILTIN_READS=1`. Setting `SODUWORK_CHAT_CONNECTOR_READS=0` disables reads. Start with the synthetic checks below. **Flags do not mock providers.** A query using a real account can reach that service.
2. Reuse an approved, enabled, read-only personal connection on the device. Both Google services require desktop OAuth. The other four use existing local connections without OAuth. Writable connections are ineligible. Keep existing tool restrictions and explicitly enable the database listing tool. Use only authorized accounts.
3. Choose “Add read-only definition” under “Available local connections”. Review and install the disabled definition, then review access separately. Use distinct account labels. Check the connection, upstream data and visible fields in the native confirmation. File import remains available.
4. Use the full space-delimited selector in ordinary Pi chat. The host owns cursors and resolves details from row references. Agents cannot supply arbitrary IDs, query text, URLs or credentials.

| Provider and tools | Example | Scope |
|---|---|---|
| Gmail · `list_messages`, `get_message` | Show the subject and date of the first inbox message for #soduwork-gmail-inbox-read | Up to ten per page. Details recheck INBOX. Subjects may contain personal information. |
| Google Drive · `list_files`, `get_file_metadata` | Show the modified date of the first item on page two for #soduwork-google-drive-metadata-read | Exclude trashed files from the list, up to ten per page. Retain drive.readonly. Names, links and owners may reach the host. The agent sees position, fixed category and UTC date only. |
| Jira Cloud · `search_issues_jql`, `get_issue` | Show the status of issues assigned to me for #soduwork-jira-assigned-read | Filter by currentUser() at list time. Reject pages above 100. Details check the key but cannot recheck reassignment. Return position, status category and date. Summaries stay local. |
| HubSpot · `list_contacts`, `get_contact` | Show the lifecycle stage of the first contact for #soduwork-hubspot-contacts-read | Up to ten per page. Names and emails stay local. Return position, standard stage and date. Reject archived records and unknown custom stages. |
| MySQL · `list_tables` | Count visible tables for #soduwork-mysql-metadata-read | Inspect at most 21 directory entries locally. Count up to 20 visible tables or views. |
| MongoDB · `list_collections` | Count visible collections for #soduwork-mongodb-metadata-read | Current visible database directory with no per-collection filter. Count up to 20 collections. |

Databases return first-batch coverage, observed count, cap and evidence of further entries. Do not infer totals. Names, schemas, rows and documents remain outside the projection. Upstream permissions may be broader. Legacy chat, plugins and writes retain their own policies.

## Implementation, rollback and next steps

- The [registry](../../../../client/main/connector-platform/builtins/registry.cjs) pins static loaders and bundled provider digests. The `builtin.oauth/1` and `builtin.local/1` drivers bind only exact reviewed declarations. Passing structural validation cannot register code. Third parties keep using MCP or REST and independent policies.
- The [account bridge](../../../../client/main/connector-platform/local-account.cjs) reuses the existing directory and credential storage. It rechecks identity, connection revision, policy, device context and fields. Only the exact original Gmail digest preserves the old receipt format. Review upstream changes and update the digest or projection revision when behavior changes.
- Consent applies to one device and account for up to 30 days. Revoke or uninstall to invalidate cached results and reject late responses. Existing accounts remain intact. Sent requests and delivered transcripts cannot be recalled. Turning off the pilot and restarting suspends reads. Revoke in the UI for permanent withdrawal.
- The next major version can move trusted adapters into the shared Cordis lifecycle and DSH caller model. Preserve declarations, projections, account revisions and test vectors. Writes, arbitrary queries, third-party code loading and background grant inheritance stay outside this pilot.

## Reproduction

Run from the repository root with desktop dependencies installed. No live account is needed. On Windows use the full Python 3 executable path if necessary.

```sh
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --check
python3 -I -B tools/contracts/connector-read/builtin_inventory.py
node --test tools/contracts/connector-read/builtin-inventory.test.cjs
cd client
node --test tests/connector-builtin-*.test.cjs tests/connector-account-read.test.cjs tests/connector-drive-read.test.cjs tests/pi-connector-reader.test.cjs
node e2e/connector-definitions.cjs
```

The default output is JSON. Review changes to the generated `--markdown` report before refreshing it. The inventory cannot authorize calls. Host policy reserves 24 of 166 declared reads, leaving an upper bound of 142 including database ping. All 55 non-reads stay on their old paths. Before release, retain redacted per-service evidence of authorized testing, scope, paging, empty results, denial, revocation, version and date.
