# Generate a read-only connector from API documentation

[简体中文](authoring.zh-CN.md) · [Architecture](README.md) · [Grants and calls](bindings.md) · [Verification](verification.md)

## Third-party author kit

Static checks require Node.js 24. Synthetic browser replay also requires local Chrome for Testing. Check the archive digest through a trusted channel, extract it and follow the [enclosed guide](../../../../tools/contracts/connector-read/kit/README.md). Use `generate` to create a disabled declaration, `check` for host preflight and `replay` for synthetic argument, output and relationship checks across all tools. For generated personal-key declarations, `verify` also regenerates from source and plan and compares definition digests. MCP uses an in-memory peer to check catalog constraints and explicit mirrors. Run `diff` on two versions sharing the same ID before upgrades. Reports provide offline evidence and convey no authority. For managed MCP tools use the separate offline kit commands below. The desktop Studio generator accepts personal-key plans only.

Run `node connector.cjs doctor connector.json [desktop|standalone|managed]` before deployment to check static compatibility. The PPM example requires a managed Hub and both credentials even when launched from desktop. A successful check lists prerequisites and leaves the declaration disabled.

### Deliver a connection reference

For a local personal-key read used by a method plugin or skill, select the purpose and operation using the [product model](product-model.md). Run `node connector.cjs reference connector.json orders list_orders`. Copy only the reference under `outputs/reference-v1/`, keeping the relative path. The recipient confirms the declaration independently and runs `node connector.cjs reference-check connector.json references/soduwork-connector.json orders list_orders` with the slot and tool from independently reviewed requirements. The report retains `bindingRequired: true`. Continue with [recipient binding](bindings.md). Managed PPM is excluded.

### Independent reads and browser profiles

For independent reads with the same verified grant, put `id`, `version` and `authNeeds` at the root and the remaining fields into 2 to 16 entries in `operations`. One invalid entry blocks the whole draft. Multi-tool MCP verification requires explicit `tool.input=Suffix` mirrors and synthetic cases for every tool. Local policy still authorizes one tool at a time. Use the managed flow below for relationships.

The [PPM plan](ppm.browser-plan.json) and [ERP plan](erp.browser-plan.json) support `browser-draft`, `browser-check`, `browser-diff` and `browser-replay`. Only two pinned synthetic profiles are supported. New domains, arbitrary layouts and custom code cannot load. See [Hub review](hub-review.md) for independent evidence.

### Managed list and linked reads

Run in a fresh directory inside the extracted kit. Supply an independently confirmed [synthetic tools/list result](ppm.tools.example.json) and an explicit [relationship plan](ppm.managed.example.json). The four-tool sample reproduces [this disabled definition](ppm.extended.connector.json). The operator separately [checks schema digests](bindings.md). When the real service omits output schemas, handwrite a declaration from reviewed structured samples and run the last two commands with its path. Never fabricate the missing schemas.

```sh
node ../connector.cjs managed-draft ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json
node ../connector.cjs replay outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json
```

With a complete plan, run `verify` to check the declaration and each reply. Operators can use `managed-template` to prepare a comparison worksheet with placeholders. Follow the [kit guide](../../../../tools/contracts/connector-read/kit/README.md) to extract `candidate`, verify it independently and run `managed-check`. The worksheet confers no approval.

Maintainers can build the pilot from the repository root with locked desktop dependencies installed. Use a local directory with hard-link support and a fresh output name.

```sh
python3 -B tools/contracts/connector-read/build_author_kit.py ./soduwork-connector-author-kit.zip
```

The builder uses a fixed file list and checks versions and digests of runtime dependencies and their licenses. Revisit the [build inventory](../../../../tools/contracts/connector-read/build_author_kit.py) on dependency changes. Standard output contains the whole archive SHA-256. The enclosed `SHA256SUMS` checks content integrity only. Keep generated output local and outside Git. This pilot is unsigned and unpublished.

## Try it in chat

Set `SODUWORK_CONNECTOR_IMPORT=1` before desktop startup. Select Connector Quick Setup, attach the [synthetic OpenAPI example](observatory.openapi.example.json) and explicitly request a portable declaration. For example, try this request.

> Create a portable read-only connector for telescope viewing windows. Use find_sky_windows. The take parameter limits the number of rows and windowId identifies each record. Only show dome, minutes and available. This test service requires only a personal Bearer key.

The plugin prepares a temporary plan from confirmed choices and should ask about missing details. The user need not write JSON. The plugin runs the bundled [offline generator](../../../../client/main/connector-platform/author-connector.cjs) and delivers only `outputs/connector-v1/connector.json` for this turn. Choose **Check and install** to review the tools and configuration needs. The host checks the archived bytes again and saves a disabled definition on this device after confirmation. The legacy configuration flow remains available. Turning the switch off removes the generator from the plugin.

Only provide redacted, public material in chat. Attachments may enter model context even though the script runs offline. For documents that must stay outside model context, generate and inspect the declaration locally as described below and import it under **My Connectors**. The script never fetches URLs or resolves external references. Keep accounts, addresses, login information, header values and private examples out of the plan. Static checks cannot identify secrets in every format.

## Decisions for the author

| Selection | Meaning |
|---|---|
| `id`, `version`, `capability` | Use lowercase dotted identifiers and a three-part numeric version. Request one capability per tool. Recheck the digest and permissions after changes |
| `tool`, `purpose`, `terms` | Select the exact operation or tool name, give the Agent a business purpose and optionally include search terms. The generator discards remote descriptions, examples, addresses and instructions |
| `authNeeds` | Only explicitly confirmed `["personalKey"]` is supported. HTTP Bearer, GET and read-only hints alone cannot establish authentication requirements or absence of side effects. An MCP catalog cannot prove that one key suffices |
| `key`, `expose` | Reserve a required string or integer key for resource checks. Select at least one other field for potential display. Policy and per-caller consent may narrow this set further |
| `maxItemsFrom` | OpenAPI only. Identify the positive integer query parameter that limits the result count |

The following single-operation examples each produce a `soduwork.connector/v1alpha1` draft. Use regular UTF-8 JSON files of at most 1 MiB each for source and plan. Nesting is limited to 32 levels. Duplicate keys, non-ASCII keys, reserved prototype keys, floating-point numbers and unsafe integers are rejected. Use a trusted local directory. The script refuses linked files, existing destination directories and linked output directories. Start each revision in a fresh output root.

- The [OpenAPI example](observatory.openapi.example.json) and [author plan](observatory.author.example.json) produce `rest.http/1`. Select one fixed-path GET in 3.0.x or 3.1.x by unique `operationId`. Omit servers or give one root HTTPS origin. The operation's own or inherited security requirement must specify a single HTTP Bearer scheme. Supply up to 16 required nonnegative integer query parameters with explicit bounds. The 200 `application/json` response must contain one named array of records with 2 to 48 required scalar fields. Constraints the reader cannot enforce, including `$ref`, enums, formats and additional property restrictions on selected schemas, cause refusal. This example keeps the wire names `take` and `fromHour`, with a different version and digest from the [handwritten aliases](observatory.connector.json).
- The [MCP tool record](observations.tool.example.json) and [author plan](observations.author.example.json) produce `mcp.http/1`. A single object containing only `tools` or a complete single-page `tools/list` result compatible with the pilot also works. Up to 500 unique tool names are supported. The selected tool must have an explicit read-only hint, no destructive hint set to true, flat scalar inputs and one named array output. The host rechecks remote constraints against the [independently reviewed tool digest](bindings.md). The generator cannot approve header mirroring, even when `x-mcp-header` appears in the record.
- [PPM](ppm.md) still uses managed policy for its organization credential and user login. Preserve both requirements. Writes, generic database modeling, YAML, Swagger 2, linked tools and fetching every page are outside this pilot.

## Reproduce offline

Run from the repository root with Node 24 and desktop dependencies installed. The script writes two declarations in a temporary directory and prints its path. Use `--help` for field guidance or `--check` to check generation without writing. The final review command uses `limit=Limit` as an independently specified mapping for this synthetic tool.

```sh
set -eu
root="$PWD"
base="$root/docs/superpowers/plans/connector-platform"
author="$root/client/main/connector-platform/author-connector.cjs"
checks="$root/tools/contracts/connector-read"
out="$(mktemp -d)"
mkdir "$out/rest" "$out/mcp"
node "$author" --help
node "$author" --check "$base/observatory.openapi.example.json" "$base/observatory.author.example.json"
(cd "$out/rest" && node "$author" "$base/observatory.openapi.example.json" "$base/observatory.author.example.json")
(cd "$out/mcp" && node "$author" "$base/observations.tool.example.json" "$base/observations.author.example.json")
draft=outputs/connector-v1/connector.json
node "$checks/check.cjs" < "$out/rest/$draft"
node "$checks/check.cjs" < "$out/mcp/$draft"
node "$checks/review-mcp.cjs" "$out/mcp/$draft" "$base/observations.tool.example.json" limit=Limit
printf '%s\n' "$out"
```

Both host checks should return `valid: true`, `enabled: false` and `AUTH_POLICY_REQUIRED`. The MCP definition digest matches the [handwritten declaration](observations.mcp.connector.json). Only the declaration goes to the installer. An independent reviewer must verify the source, destination, credential requirements, fields and resources and follow the [grant guide](bindings.md). Neither installation nor consent automatically issues a test read. Request one business read explicitly after authorization and verify the result. Chat, personal plugins, installed skills and app pages have separate grants.

Failures exit with status 1 and fixed codes. Correct the plan for `PLAN_INVALID`. Recheck the authentication path for `AUTH_UNSUPPORTED`. The codes `SOURCE_UNSUPPORTED`, `OPERATION_UNSUPPORTED`, `INPUT_UNSUPPORTED` and `OUTPUT_UNSUPPORTED` identify the unsupported part. Inspect sensitive or active content for `PRIVATE_DATA` or `UNSAFE_CONTENT`. Never discard a real constraint to pass checks. For `OUTPUT_UNAVAILABLE`, check the output root and preserve existing files.
