# Browser connector security pilot P1.7

**English** · [简体中文](security.zh-CN.md) · [Browser replay](README.md) · [Architecture](../../../docs/superpowers/plans/connector-platform/browser-access.md)

**Scope**　This opt-in source build works only with the bundled PPM defect table and ERP purchase grid. Sign-in on a live enterprise site remains unverified. Keep real passwords, verification codes and site tokens out of both the test browser and chat.

## Data boundaries

| Data | Local handling | Storage and external delivery |
| --- | --- | --- |
| Sign-in form, password, code, cookies | Stop on login markers, input controls, forms, editable content and frames without reading input values. No permission for cookies or network interception | The pilot connector does not collect, store or send these to a model. This claim covers the tested connector path only |
| Synthetic account A or B | Checked by the extension, native host and desktop | Used for this turn by default. A separate checkbox enables an encrypted account pin. The tool omits the account |
| Identifiers, status, optional business date | Preview in the extension. After approval the native host receives encrypted records for deduplication and aggregation | The native host keeps individual rows out of connector storage, desktop handoff and model output |
| Counts, range and pagination flag | The desktop displays the exact counts. If dates are enabled the model gets only the demonstration week within the selection | Pi needs matching policy and explicit consent. Tool results and answers can persist in conversation history and enter future model context |
| Test browser profile | Temporary site origins, extension copy, host registration and browser files | Removed on normal shutdown. The account vault does not cover browser files, crash dumps or chat history |

**Encryption**　[Account pins](../../../client/main/connector-platform/browser-pins.cjs) are limited to site, synthetic account and version metadata. The [desktop vault](../../../client/main/personal-connectors/vault.cjs) separates them by SoduWork account, device environment and purpose. It encrypts content using AES-256-GCM and wraps the data key with the OS secure storage service. A locked key store, unavailable encryption or a basic_text backend cannot trigger plaintext fallback. With no existing pin, one-time use can continue without saving. Failure to read an existing pin or perform a requested save stops delivery. Updating either site invalidates pending reads for that SoduWork account.

**After delivery**　The test found approved counts in a persisted Pi conversation. Chat and provider retention policies apply. Revocation stops new reads and retrieval of cached results. It cannot recall information already shown or sent. For confidential counts, decline the model request and use the [local preview](README.md). The original question also goes to the model on an approved turn. Common credential labels and URLs are blocked on the pilot path, but the column restrictions cannot protect arbitrary secrets typed into chat.

## Scope and bindings

In the enabled source pilot, use My Connectors → Connect from web to inspect model policy availability, copy a question, refresh status or forget a binding. The panel accepts no URL or credentials. Forgetting one binding invalidates concurrent shares for that user, including other sites. Other saved bindings remain intact.

PPM uses discovery dates and the same five statuses as the offline report. Pending verification is a separate count. The unresolved formula is unknown. ERP uses request dates. The reader, popup and native host each verify fixture entitlements. Both ERP users have rows, so unverified empty ERP pages are rejected. The desktop receives only counts, scope and dates plus the site and synthetic account for local checks.

## Use and control

1. Install the desktop development dependencies and [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/). Use a separate test account and data directory. See [replay setup](README.md) for the binary path or set `CHROME_FOR_TESTING`. The bundled adapters only recognize two ephemeral loopback origins. They take no user URL, external script or personal browser profile.
2. Before launching the desktop, set both `SODUWORK_CONNECTOR_READS=1` and `SODUWORK_BROWSER_READS=1`. Set `SODUWORK_BROWSER_MODEL_POLICY` to a JSON array. Match site, active model ID and provider ID exactly. Use an empty string for an absent provider. It never acts as a wildcard. The example below uses the regression fixture model. Missing, invalid or unmatched policies block sharing. Model names and configuration alone cannot establish that requests stay local.
3. In ordinary Pi chat, ask “Show defect counts for the current #webppm view” or “Count purchase approvals in #weberp”. Review the first desktop prompt. Select a synthetic account in the test browser and open SoduWork from the extensions menu. Check the local preview. Approval hands the summary and verification account to the desktop.
4. Check the counts, scope and model in the second desktop prompt. The default declines delivery. Allow one turn and optionally remember the account. To change a saved account, choose the forget action at the first prompt. This ends that turn. A pin never waives future confirmation.
5. Disable `connector-browser-reads` or its dependency `connector-reads` to revoke at runtime. Restart with the browser flag off to remove the pilot. `SODUWORK_CHAT_CONNECTOR_READS=0` takes precedence. There is no Hub policy editor for this pilot. DSH, Runner, skills, application plugins and background jobs cannot inherit the grant.

~~~json
[
  {"site":"ppm","model":"browser-fixture","provider":""},
  {"site":"erp","model":"browser-fixture","provider":""}
]
~~~

## Trust assumptions

- The [extension channel](extension/secure-channel.mjs) and [native host](native/host.cjs) use ephemeral P-256 keys, HKDF-SHA256 and separate AES-256-GCM keys for each direction. Version and ephemeral public keys are visible during handshaking. Mode, sequence and authentication tags are checked. Plaintext fallback is rejected. The extension checks the document and account again after encryption. Receipts and final release tickets are single-use and scoped to one connection.
- [Desktop delivery](pilot.mjs) uses a one-use Unix socket inside a restricted temporary directory. A new key travels via the dedicated test browser's child environment. The [sender](native/delivery.cjs) seals only the summary, site and synthetic account. Chrome registration, the local executable and the launch environment must be trustworthy. This does not cover an attacker able to inspect same-user processes or replace local programs.
- The [Cordis plugin](../../../client/main/connector-platform/browser-pilot.cjs) uses the desktop root and [read host](../../../client/main/connector-platform/read-host.cjs). Verification and the grant share a 120-second lifetime. A local call has a 15-second limit. Cancellation, model, account, session, policy, window or plugin changes block delivery. The model can use only the [fixed summary projection](../../../client/main/connector-platform/browser-reader.cjs). It cannot supply URLs, scripts, record IDs or arbitrary filters.

## Independent verification

Run from the repository root. Tests use private temporary directories and real Chrome for Testing, Electron, Cordis and Pi processes. OS key wrapping, dialog answers and the loopback model service are test doubles. Electron main and the Pi worker are verified separately. No live model provider, enterprise SSO or OS keychain was exercised.

~~~sh
node --test client/tests/connector-browser-*.test.cjs
node --test tools/contracts/browser-access/native/host.test.cjs tools/contracts/browser-access/pilot.test.mjs tools/contracts/browser-access/redirect.test.mjs
node tools/contracts/browser-access/replay.mjs
node tools/contracts/browser-access/electron.e2e.cjs
node --test client/e2e/connector-browser-pilot.cjs
~~~

| Check | Observation |
| --- | --- |
| Browser replay | 100 approvals, 270 row observations, 600 sealed business frames, 70 stops and 10 blocked sign-in or credential risks |
| [Electron](electron.e2e.cjs) | Hidden window with a real browser and native process. Three in-week discoveries on the first Atlas page. Revocation denied in-flight, cached and new reads |
| [Pi requests](../../../client/e2e/connector-browser-pilot.cjs) | Five chat requests per approved site to the loopback model, covering search, describe, call and result. Zero after refusal on either site, cancellation during collection or a prompt with an OTP field. No remaining leases |
| [Output inspection](../../../client/e2e/connector-browser-pi.cjs) | Checked complete tool responses, model request bodies, snapshots, worker output, temporary desktop storage and persisted conversation for private markers. No tested raw row, site account, origin or handoff key was found |

Live site permission, identity, access controls, signed installation and updates, OS secure storage, crash dumps and retention require separate acceptance. The official PPM MCP requirements for organization credentials and personal authorization still apply. Synthetic catalog review never authorizes desktop execution.

## Optional login URL check

The [redirect suite](redirect.test.mjs) stays offline. It uses a third loopback origin to show that the original preview and turn expire on a login redirect. Returning to the selected site needs fresh confirmation. The extension made zero script injections, business reads and native calls on both synthetic identity pages. The suite also checks malformed input and an HTML 404 response.

[check-login.mjs](check-login.mjs) is a separate networked developer command. Run it only for a login URL you are authorized to open. Set `SW_VERIFY_LOGIN_PAGE` in the test shell to the exact, lowercase HTTPS URL ending in `/login` or `/login/`, without credentials, a custom port, query or fragment. Run `node tools/contracts/browser-access/check-login.mjs` from the repository root. No desktop flag starts this command.

Chrome uses a temporary profile with no registered native host, browser pilot secret or personal session. The site can serve its own resources and receives a normal visit. The driver checks the main navigation status via the Performance API in an isolated world. It never reads the form, DOM, request headers or cookies. The extension checks the active tab against its unchanged loopback allowlist. The probe checks the tab and document again, then reports only HTTP status, refusal and counters. Other documents, redirects to a different address and errors are inconclusive.

At the supplied PPM login URL, the main HTML document returned HTTP 200 and the extension returned `SCOPE_DENIED` with zero injections, reads and native dispatches. This measures refusal at that URL. It gives no evidence about sign-in, permission to automate, the authenticated layout or business results.
