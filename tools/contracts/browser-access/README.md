[简体中文](README.zh-CN.md) · **English** · [Architecture](../../../docs/superpowers/plans/connector-platform/browser-access.md) · [Official PPM baseline](../../../docs/superpowers/plans/connector-platform/ppm.md)

# Browser connector verification

**Verified scope.** P0 verifies local summaries of a PPM issue table and an ERP purchasing grid. The [P1.6 desktop pilot](security.md) adds one-turn access from ordinary Pi chat in a source build. It is off by default. Both checks use Chrome for Testing and synthetic accounts. Keep real credentials out of the browser and chat.

## Reproduce the P0 local demo

Run from the repository root. Tested on macOS arm64 with Node.js 24.18.0 and [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) 159.0.8154.112. Use a dedicated test binary. The example also shows the default location. No npm installation, Hub, database, personal profile, password or external business service is required.

~~~sh
export CHROME_FOR_TESTING="$PWD/.local/browser-p0/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
node --test tools/contracts/browser-access/native/host.test.cjs
node tools/contracts/browser-access/replay.mjs
node tools/contracts/browser-access/replay.mjs --demo
~~~

The last command is optional. Select a synthetic account and open SoduWork from the browser's extensions menu. Enable dates, click the local preview button, verify the account, fields, count and rows, then approve one use. The scenario selector includes paging, empty views and failure cases. Reopen the extension to start a new selection. Quit the test browser to end the demo.

The [launcher](lab.mjs) serves only static pages on two ephemeral loopback ports. Each run creates a separate profile, an extension copy and a native host registration allowing only that extension ID. Automation uses child pipes without a debugging port. Only the temporary copy receives the generated site origins. Normal shutdown removes the temporary directory. Separate SIGINT tests during startup and replay left both isolated test directories empty. Keep these test extensions, scripts and debugging flags out of production.

## Local replay results

Both business systems are locally authored fixtures. Accounts A and B have five and four records respectively. The fixed business week runs from 14 December 2026 inclusive through 21 December exclusive. Account B includes an upper-bound record. The examples below show the normal view for account A.

| View | Page structure | Page rows | Sample week |
| --- | --- | ---: | --- |
| [PPM issues](fixtures/ppm.html) | HTML table | 5 | 4 discovered, one each open, processing, pending verification and closed |
| [ERP purchasing](fixtures/erp.html) | ARIA grid with a different column order | 5 | 4 requested, 2 currently pending approval |

- [Chrome replay](replay.mjs) passed 100 accepted cases, 50 per site. Both identities, required status with optional dates, normal and empty views, first and last pages and hostile titles were exercised. All 270 row observations matched [independent expected data](fixtures/expected.json), unavailable through the site. Previews dispatched nothing. Each accepted case used one native connection. Displayed accounts, dates, statuses and totals matched expectations. Checks compare the actual fields, rows, subject and aggregates.
- The two sites passed 70 stop cases and blocked 10 additional login or credential scenarios. Each suite includes ambiguous tables, duplicate or changed columns, loading, virtualization, missing identity, hostile status, transparent or obscured text, invalid dates, duplicate keys, overflow, untrusted interaction, switching accounts and back, navigation, logout, invalid origin/path combinations, expiry, bridge loss, cancellation, closure, backgrounding, reload and cross-origin navigation to a login screen.
- The current [native suite](native/host.test.cjs) passed 13 tests covering framing, invalid input, caller and site checks, single-use tickets, repeated commits, expiry, cancellation, calendar boundaries and desktop delivery. The 100 accepted replays also verified 600 encrypted business frames.
- Accepted cases left the fixture DOM unchanged and loaded no additional page assets. Neither HTTP server received an unexpected request. Messages excluded hidden fields, titles, suppliers and owners, and excluded dates when unchecked. Every result covered only the selection. Hostile titles caused no extra native calls. This replay runs locally without a model.

## Reusable boundaries

1. The [manifest](extension/manifest.json) requests only activeTab, scripting and nativeMessaging. The [Chrome extension test interface](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/) invokes the real toolbar action. The site cannot initiate it. Execution targets the matching active top document. The [popup](extension/share.js) previews only selected fields and starts [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) after confirmation.
2. [Adapters](extension/adapters.json) specify table and column names, order, key prefixes and status vocabularies. The [isolated reader](extension/reader.js) supports two specific structures and stops on uncertainty. Visible keys are for local deduplication. Synthetic page markers cannot attest server identity, row permissions or authenticity. Paging evidence sets partial. Even without it, coverage remains selection.
3. The [native host](native/host.cjs) processes one operation per port. Begin binds the request to a challenge. Prepare validates the fields, drops the rows and retains the counts. The pilot also retains the site and synthetic account for local review. Commit consumes a receipt and returns the summary to the extension. In the pilot, desktop delivery also requires a single-use ticket and a final document check. The extension rechecks origin, document, identity, revision and selected rows before each business request and before showing the summary. Revocation cannot retract a displayed result. Limits are 100 rows, 16 KiB per frame, 120 seconds for the popup and 15 seconds after confirmation. Visibility constraints apply to the two simple layouts only.
4. The [test driver](chrome.mjs) is separate from the site, extension and host. Automated replay observes actual port traffic inside the test popup and forwards accepted messages unchanged. Manual demos install no observer. The driver controls fixture scenarios. The extension never signs in, clicks business actions, turns pages or reads network traffic.

## Offline PPM acceptance report

Use the test browser above and run these commands from the repository root. Each generation runs the synthetic site, extension and native host in an isolated Chrome session. A report is emitted only after all checks pass. Open the generated `.local/ppm-acceptance/index.html` to compare results offline. In JSON, each `observed` array follows the order of `statusCodes`.

~~~sh
mkdir -p .local/ppm-acceptance
node tools/contracts/browser-access/acceptance.mjs --html > .local/ppm-acceptance/index.html
node tools/contracts/browser-access/acceptance.mjs --json > .local/ppm-acceptance/acceptance.json
node --test tools/contracts/browser-access/acceptance.test.mjs tools/contracts/browser-access/native/acceptance.test.cjs
~~~

For a hands-on run, use `node tools/contracts/browser-access/acceptance.mjs --demo`. Select a synthetic account, product, filter and page. Open the extension, optionally select the discovery date, preview and confirm. Quit the test browser to finish. The [runner](acceptance.mjs) accepts no URL or credentials and cannot run alongside the desktop pilot. Reports retain synthetic scopes, counts and stop reasons without row keys or transport tickets.

| Question | Steps and expected observations |
| --- | --- |
| Do equal counts imply the same records? | Choose Atlas (星图), all statuses and page 1. A and B each see three rows. The sample week includes three for A and two for B. Nova (新星) is unavailable to B |
| Does zero mean the list is empty? | Both rows on A’s second Atlas page fall outside the sample week. A’s Nova list filtered to open and processing is empty |
| What if the page changes after preview? | Changing the account, product or page invalidates the preview. Changing a filter and restoring its original value also requires a new preview |

The PPM interface describes five codes, `OPEN`, `PROCESSING`, `PENDING_VERIFY`, `CLOSED` and `REJECTED`. The Chinese labels are illustrative. The sample week includes discovery dates from December 14 through 20, 2026. The two-status subtotal includes only open and processing. The interface description supplies neither a defect creation timestamp nor a formula for `unresolvedBugCount`. Coverage is limited to the selected page. Product-wide figures for newly created or unresolved defects remain unknown. The original stress replay uses different rows. The Pi pilot uses the same PPM fixture and entitlement checks as this report. Grants stay separate.

The [synthetic entitlement ledger](extension/selection.cjs) is independent of the page. The reader checks visible keys, statuses, selected dates and page scope before returning a preview. The popup and native host repeat the checks. This validates the fixture only. Live access still requires site permission and trustworthy evidence of server-side authorization. Seven views with and without dates produced 14 summaries and 84 verified encrypted business frames. Twelve scope violations, four stale previews and one cancellation opened zero native connections. This mode delivers nothing to the desktop, Hub or a model.

## P1.7 author replay and review

Use the [kit](../connector-read/kit/README.md) to generate and check profiles. At the repository root, run `hub-backend/.venv/bin/python -B tools/contracts/browser-access/hub-replay.py` to build and extract two copies, generate declarations, replay Chrome, publish and revoke on a temporary Hub database. No personal bindings are modified. Publication never activates desktop access.

## Desktop pilot

With the desktop dependencies installed, follow the [policy, test commands and data boundaries](security.md). Specify `#webppm` or `#weberp` in ordinary Pi chat. The site, model and provider must match an explicit policy. Review the selected fields in Chrome, then separately approve the statistics and recipient on the desktop. The `view_summary` tool exposes counts, selection coverage and the paging flag. Selecting dates limits the counts to the sample week and adds its date range. Approved results may remain in chat history.

The [handoff suite](pilot.test.mjs) passed four tests. An [Electron check](electron.e2e.cjs) verified native delivery and revocation. A separate [Cordis and Pi check](../../../client/e2e/connector-browser-pilot.cjs) exercised both sites with a real Pi worker and a scripted loopback model. Approval led to five model requests per site. Refusal led to zero. The tests simulate dialog choices and system key storage.

## Local timing baseline

From the repository root run `node tools/contracts/browser-access/benchmark.mjs`. Each site uses 20 fresh Chrome profiles and two repeated actions per profile. Cold runs include profile creation, Chrome startup and synthetic account selection. Warm runs start at the next toolbar invocation. Both end at the verified aggregate. Automated actions exclude human review time, Hub, models and live network latency.

## Limits and next steps

A separate [login URL check](security.md) confirmed that the extension refused the PPM login page. No authenticated PPM or ERP business data was accessed. Enterprise SSO, MFA, site policy and real layouts remain unverified. Official PPM MCP access still requires organizational and personal credentials. Never use the browser path to replace refused or revoked authorization. Live validation needs permission, a test tenant, two permission levels and manual comparison of identity, product, time zone, status definitions and paging evidence.

Signed installation, updates, removal, device binding and the system key store still need independent validation. P1.7 publishes only synthetic profile metadata. Live review and distribution remain open. DSH validation belongs to P2. The pilot supplies no production driver, persistent authorization or background access.
