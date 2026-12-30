# Connector product model and integration boundaries

[简体中文](product-model.zh-CN.md) · **English** · [Architecture and roadmap](README.md) · [Author guide](authoring.md) · [Binding and revocation](bindings.md)

This page covers the product model after P1.9, including direct database access and host permissions. It retains `soduwork.connector/v1alpha1`, the driver registry and the binding store. Existing host-managed accounts require no migration. Third parties describe business capabilities for review. People manage connectors and their own connection settings. Agents and approved programs invoke tools.

## Who decides to execute

| Context | Decision | Call path |
|---|---|---|
| Agent conversation | The desktop asks for each change. Cancellation ends the request | Agent → host approval → Runner adapter → database driver |
| Independently deployed app | The application authorizes the user and decides when to save or cancel | Application server → direct SDK → database driver |
| Trusted plugin | The plugin applies its business rules | Plugin process → direct SDK → database driver |

The [standalone SDK 0.4.0](../../../../tools/connector-runtime/README.md) and Runner share driver code, input validation and result handling. Trusted code selects the adapter. Tool arguments cannot change callers.

- **Direct calls** use the caller’s connection settings and database identity. The SDK has no authorization settings or implicit grants. Discovery describes everything the driver supports. Applications and plugins decide whether to make each call. The database or filesystem enforces actual access. Before upgrading from 0.1.x, move existing restrictions into application code or database grants. A plugin that only appends events can reject deletion before calling the SDK.
- **Hosted calls** retain saved tool and resource restrictions. The host adapter enforces Agent confirmation and uses its own credentials. Hosted pages, fixed plugin bindings, skills and automation receive no additional write rights. Future DSH and Cordis changes belong in the host adapter.

### Who controls database transactions

| Responsibility | Caller (app, trusted plugin or SoduWork host) | Connector and driver |
|---|---|---|
| Transaction boundary | Decide which operations succeed or fail together | Keep those operations on one database session |
| Commit and rollback | Choose an explicit commit, rollback or independent single change | Relay the instruction and clean up unfinished work after an error or disconnect |
| Result | Evaluate the business outcome and decide what happens next | Distinguish pending work, confirmed commits, errors and uncertain commits |

For example, an app can update an order and insert its event together. Complete any user interaction before opening a short transaction with `begin()`. Call `commit()` after both operations satisfy the business rules or `rollback()` to cancel. The SoduWork host explicitly selects one commit per approved change. Neither the model nor tool arguments can choose the host transaction policy.

SQLite, PostgreSQL and MySQL support this interface. Multi-step transactions cover row inserts, updates, deletes and reads on ordinary tables in one session. Submit schema changes separately. The other four drivers retain their native semantics.

The remaining sections describe the SoduWork host.

## Primary acceptance criterion

Start with redacted API documentation for a previously unknown system. When existing drivers and authentication cover it, Quick Setup should generate a declaration that can be checked, installed, privately configured, authorized, tested and called without changing desktop core, Hub core, Runner or general conversation code, or releasing a new desktop build. A new protocol requires a trusted driver. The same connector should work across agent backends, with separate authorization for chat, plugins, skills and packaged pages.

This is the long-term criterion. Current tests cover constrained read-only REST and HTTP MCP paths. Source material, purpose, policy and consent still require human review. Personal connections retain local configuration and execution. Enterprise governance is optional. Users express business intent. Technical identifiers and CLI examples are for authors and reviewers.

## 1. Assign a change to the right component

Consider a daily check for overdue orders that sends a notification after a manager confirms. Identify the missing operation before deciding which component to change.

| Requirement | Component | Responsibility |
|---|---|---|
| Query orders in ERP and notify someone through messaging | Two connectors | Each targets one system. Reports, departments and accounts reuse the same tools |
| Compute lateness and choose priority and output format | Skill | Methods, steps and constraints. No self-granted data access |
| Package lookup, analysis and messaging as an overdue order workflow | Business plugin | Declare purpose and dependencies. Bind for each recipient |
| Understand a chat request and clarify scope | Agent | Select approved tools and preserve host confirmation |
| Filter regions, preview and confirm recipients | Packaged page | Interaction. The current page bridge supports approved local reads only |
| Run at nine each morning and handle timeouts | Automation | Review the trigger, execution identity and confirmation separately. Background access is outside this pilot |

This is a design example. Individual local reads can be tested today. Cross-system delivery and unattended execution require separate admission. Cordis plugins load modules and release resources. Business plugins compose capabilities. They have separate permission boundaries.

## 2. Five concepts using existing storage

| Product concept | Representation | Ownership |
|---|---|---|
| Connector | Versioned definition and registered adapter | Authors declare capabilities and a driver ID. The host selects trusted code. Declarations cannot load author code |
| Tool | A named operation with a capability, inputs and output constraints | The host validates each operation. Matching names do not imply identical grants |
| Connection configuration | Target, public parameters, credential reference and policy | Users choose accounts and scope. Vaults in the execution domain retain secrets. Consent records are separate |
| Connection instance | A pinned installation and definition digest using a configuration | The host checks installation identity, account and security revisions. Reinstallation or reuse of a name cannot revive a grant |
| Connection reference | A caller requests a connection by purpose | The package carries a slot and dependency. The recipient host owns the actual binding, caller identity, installed digest, instance and approved scope |

A regional read account, an after-sales account and a training database can share one product definition with separate settings and permissions. An application calls the role “Order source” and uses a generic slot such as `orders`. Short-lived result handles only resolve in the approved session and turn. They cannot serve as connection references.

### Share and bind again

1. In the [offline kit](../../../../tools/contracts/connector-read/kit/README.md), run `reference connector.json orders list_orders`. Package only `version`, `slot`, `tool` and `definition` in `references/soduwork-connector.json`. The version identifies the reference format. The definition digest covers the connector version.
2. The recipient independently confirms the declaration, slot and operation and runs `reference-check connector.json references/soduwork-connector.json orders list_orders`. The kit and desktop share a [strict parser](../../../../client/main/connector-platform/connection-reference.cjs). Extra account or grant fields, duplicate keys, oversized input, digest drift and substitutions fail. Success retains `bindingRequired: true`.
3. After installation the recipient selects their own connection, [reviews the installed caller](bindings.md), purpose, fields and resources, and grants access separately. Missing bindings, mismatched principals, revocation and stale references stop access. Never fall back to a name match or the author's account.
4. Today a personal method plugin or skill can reference one local REST or restricted HTTP MCP read using a personal key. A local policy must match one slot and tool per definition. Packaged pages have a separate bridge. Managed PPM remains limited to ordinary Pi chat and cannot become a local single-credential call through sharing.

## 3. Five independent dimensions

| Dimension | Values and use | Evidence today |
|---|---|---|
| Business domain | Business systems, collaboration, knowledge and files, databases and analytics, development and operations, websites and online services, general APIs and specialized services, local and intranet tools | [Legacy metadata](../../../../skills/mcp-tools/connectors/taxonomy.json) ships with the connector bundle. The [desktop](../../../../client/core/connector-taxonomy.js) reads generic enumerations only. The directory offers domains with listed entries |
| Access method | Local or remote MCP, REST or other HTTP APIs, GraphQL, native drivers, trusted SDKs, specialized adapters and browser access | Describe the upstream interface separately from the local stdio wrapper. OpenAPI is authoring input. New SDKs or scripts require trusted implementation and review |
| Identity | Personal setup, organization template with individual consent, shared service, organization and user together | Managed profiles come from Hub policy. Names, source and execution location do not prove identity |
| Origin | Official, third party, organization or individual | Derive origin from publication and installation evidence. A file proves the import channel only. Preserve unknown origin |
| Execution location | Device, Hub or controlled remote host | Policy and driver determine where execution occurs. A remote target URL cannot establish the execution location. Remote extensions are future work |

Filter the directory by provider (All, Enterprise or Personal) and search by domain, access method or action. These labels affect navigation only. Legacy `category`, `readOnly`, business evidence, agent discovery and saved permissions remain independent. Unknown tools retain their existing information. Tests compare all 59 definitions and 218 tools against the bundled files. Local and intranet tools is reserved. SQLite belongs to databases and analytics.

### Classifying a bundled template

Legacy providers use bundled compatibility data to preserve pinned digests. New bundled providers can supply the following optional field covering the complete tool set. Missing, unknown, mismatched or misleading metadata falls back to the old category. The author kit's portable read declaration retains its original schema and works independently of these labels.

```json
{
  "taxonomy": {
    "domain": "business",
    "access": "rest",
    "tools": { "list_orders": "query", "book": "perform" }
  }
}
```

## 4. Identity, operations and authorization

| Mode | Execution identity | Boundary |
|---|---|---|
| Personal setup `personal` | Individually configured account | Local setup or personal managed login. A user-provided gateway key remains personal |
| Organization template `organization_user` | Individually signed-in employee | The organization maintains target and template. Each employee consents |
| Shared service `organization_service` | Fixed service principal | Staff can use approved operations without obtaining credentials. Audit caller and execution principal separately |
| Combined `organization_and_user` | Enterprise application and current employee | Both must be valid. Managed PPM requires both. A login page or browser adapter cannot replace either requirement |

The [Hub catalog](../../../../hub-backend/app/services/managed_bindings.py) adds `identityMode` only to desktop management summaries. Conversation projections keep their existing contract. Older records display the available evidence. Inconsistent, duplicate or missing identities require verification. Identity describes the execution principal, health describes connectivity and business evidence describes tested operations.

Effective access is the intersection of upstream permissions, enterprise policy, individual consent and the caller's approved purpose, resources and fields. If a required condition fails, stop. Action labels describe semantics only.

| Action | Example | Review |
|---|---|---|
| Search and retrieve | List, detail or search | Objects, fields, row count and visibility |
| Aggregate and analyze | Grouped report | Input visibility and permissible release of aggregates |
| Create and edit | Create ticket or update row | Target, preview, retry and receipt |
| Business actions | Approve, publish or acknowledge consumption | Side effects, reversibility and actor |
| Export and deliver | Email or upload | Source, payload, recipient and destination. Contacts access and send rights alone cannot authorize transferring orders |
| Administration and high-impact actions | Deletion, permission change or DDL | Separate capabilities and resources. Review each operation. Classify multi-purpose tools by highest impact |

## 5. Installation, review and versioning

Check installed and approved capabilities first. Authors can generate drafts from redacted materials or write declarations. Users can preflight local files. Quick Setup retains its existing entry point. A URL alone cannot confer tools or access. [Submission, independent review, publication and withdrawal](hub-review.md), device installation, user consent and caller approval take effect separately. New installs stay disabled.

| Desktop status | Evidence | Next action |
|---|---|---|
| Up to date | Main process confirms an actual built-in installation matching the active registry in this build | Applies to this desktop build only |
| Update available | A higher version submitted for manual import passes compatibility checks | Compare versions, digests, tools and field changes. Added tools or visible fields call for explicit scope review and new consent |
| Cannot check | Local file, generated draft, missing or unavailable source | Retain the installed version. Marketplace status remains unknown |

Existing rules reject changed content at the same version, downgrades and changes of driver or authentication. Compatible updates require confirmation. Reusable settings still require review. Enter the personal key again where applicable. A switch invalidates earlier references and related grants. Regenerate dependencies pinned to the old digest. Cancellation retains the original installation. Managed execution follows the effective release and policy. Emergency revocation takes priority. Restore old content under a higher version.

The desktop DSH marketplace manages native extensions. Portable connector declarations support only the version checks listed here. Online update checks, automatic upgrades and arbitrary URL installs remain out of scope. Installing an extension grants no connection access. If any installed version of a plugin or packaged app has an enterprise source, rolling back cannot qualify it for read grants reserved for local personal packages.

## 6. Delivery and compatibility

- **This baseline** retains the protocol, drivers and vaults and adds directory classification, identity hints, reference generation and checking, and update hints. A new service on a supported protocol needs no vendor branch in the agent. The bundled metadata preserves old definition digests. New bundled providers can supply optional `taxonomy` in their own definitions. Missing metadata retains the original category. Keep these display fields outside strict portable read declarations.
- **Hosted database permissions** use the same five concepts. Quick Setup uses the native 1.15.0 `AskUserQuestion` dialog for read-only access, common writes or custom permissions. Common writes allow inserts and updates only. Custom permissions separate inserts, updates, deletes and schema changes. Schema changes can drop tables. Redis omits this option. Type specific resources or explicitly select all. Enter credentials in protected fields. Choose write scopes again if the target or account changes.
- **Hosted execution** checks the operation and resource against saved restrictions before passing the request to the [database executor](../../../../hub-backend/app/services/connector_database_change.py). Host discovery lists only granted operations. Desktop personal connections run a preflight before confirmation. Each agent write requires confirmation and another check at execution. Legacy record grants and separate record scopes cannot be combined. Write scopes do not limit reads. SQLite requires explicit ordinary table grants for the read-only `query_sql` tool within existing read limits. Other drivers require separate dialect verification.
- **Custom queries** reuse the connection and tool policy. The [SQLite executor](../../../../hub-backend/app/services/connector_sqlite_query.py) limits tables, columns, functions, execution cost and output. MySQL and PostgreSQL share a [restricted compiler](../../../../hub-backend/app/services/connector_query_compiler.py) and [native driver checks](../../../../hub-backend/app/services/connector_network_query.py) that require a dedicated read account. Revocation invalidates previous conversation leases. Copies and exports do not carry this grant. Custom SQL results cannot establish writable row references. Updates still require an identified table and complete primary key.
- **Single-row SQL** is an input format for a confirmed change. The desktop [compiler](../../../../client/main/conversation/connector-sql-change.cjs) creates a proposal from the original request. The [host](../../../../client/main/conversation/connector-write.cjs) compares the agent's arguments before the user sees the preview. Future DSH and Cordis integration can reuse the structured contract and host approval boundary.
- **Next major release** will register connector tools through DSH and use Cordis for host service lifecycles. Reuse the existing desktop services for capabilities (`soduWorkCapabilities`) and UI extensions (`soduWorkUiExtensions`). Preserve declarations, references, policies and test cases. Stage driver isolation, managed callers, automation identities and signed distribution separately. Only one backend may execute a request during transition.

Related products can share protocols, author tooling, adapter code, audit formats and review procedures. Navigation, listings and entitlements remain product decisions. Only reviewable public material may cross products. Verify product, tenant, user and device separately. Isolate installed identities, credentials, bindings, grants and business data. Future compatibility tests must install one declaration on two isolated hosts. The second starts without access, sees only its own data after approval and remains independent on revocation. Separate installations and principals are covered today. Cross-product release testing remains open.
