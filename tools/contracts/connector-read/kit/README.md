# SoduWork read-only connector author kit

English · [简体中文](README.zh-CN.md)

## Start in the extracted directory

This offline pilot targets `soduwork.connector/v1alpha1`. Use Node.js 24. No desktop install or npm command is needed. Check the SHA-256 of the whole ZIP against a trusted source before extracting into a fresh local directory. The enclosed `SHA256SUMS` can detect damaged files. It cannot establish publisher identity. Run only the bundled entry point. Treat third-party documents and declarations as data.

Run the following commands from the extracted directory. The examples are synthetic and need no address, account, credential, login or network access. Generation creates one disabled declaration. To generate again, use a fresh working directory with absolute paths to the entry point and inputs. Existing output is preserved.

```sh
node connector.cjs --help
node connector.cjs generate examples/observatory.openapi.example.json examples/observatory.author.example.json
node connector.cjs verify outputs/connector-v1/connector.json examples/observatory.cases.example.json examples/observatory.openapi.example.json examples/observatory.author.example.json
node connector.cjs check examples/observations.mcp.connector.json
node connector.cjs verify examples/observations.mcp.connector.json examples/observations.cases.example.json examples/observations.tool.example.json examples/observations.author.example.json limit=Limit
node connector.cjs replay examples/ppm.connector.json examples/ppm.cases.example.json
node connector.cjs diff examples/ppm.connector.json examples/ppm.extended.connector.json
node connector.cjs replay examples/ppm.extended.connector.json examples/ppm.extended.cases.example.json
node connector.cjs reference outputs/connector-v1/connector.json viewing find_sky_windows
node connector.cjs reference-check outputs/connector-v1/connector.json outputs/reference-v1/references/soduwork-connector.json viewing find_sky_windows
```

Each command prints one JSON line. Exit 0 with `ok: true` means the selected offline check passed. Exit 1 means failure. Reports use `soduwork.connector-check/v1alpha1` and always include `enabled: false` and `reviewRequired: true`. For successful MCP and REST checks, `AUTH_POLICY_REQUIRED` indicates pending independent review and consent. Browser commands omit this code on success and keep `reviewRequired` true. The installer recomputes `definition`. Never use a report as a credential or policy.

To generate the MCP example separately without replacing the REST artifact, run these commands from the extracted directory.

```sh
mkdir next-draft
cd next-draft
node ../connector.cjs generate ../examples/observations.tool.example.json ../examples/observations.author.example.json
node ../connector.cjs verify outputs/connector-v1/connector.json ../examples/observations.cases.example.json ../examples/observations.tool.example.json ../examples/observations.author.example.json limit=Limit
cd ..
```

## Check the intended runtime

Run `node connector.cjs doctor examples/ppm.extended.connector.json` to compare the desktop, standalone network SDK and managed Hub profiles. Supply `desktop`, `standalone` or `managed` as the final argument to require that target in CI. An incompatible target exits with status 1. Without a target, at least one profile must match. Each entry in `targets` lists its route and prerequisites or a reason code and, when available, the zero-based tool index.

PPM requires the managed route on desktop. The personal-key SDK cannot use this declaration. The command checks only the declaration. It never contacts a service, reads credentials, verifies a deployment or enables a connection. Check the catalog and run the synthetic cases separately. For browser plans use `browser-check` and `browser-replay`.

## Declare one connection reference for a personal method plugin or skill

The first example uses `reference` and `reference-check` to write and check an unbound reference for a local REST read. Copy `references/soduwork-connector.json` from `outputs/reference-v1/` to the same relative path in the package. Include only that reference and the method instructions or `SKILL.md`. The four fields hold the format version, purpose slot, exact tool name and definition digest. Use a generic slot starting with a lowercase letter, followed by lowercase letters, numbers, underscores or hyphens, up to 48 characters in total. Keep targets, accounts, personal information and credentials out of the slot.

The recipient independently confirms the declaration, intended slot and exact tool. Pass the latter two as the final arguments to `reference-check`. Copying these values from the file under review would defeat the check. A changed digest returns `DEFINITION_MISMATCH` and a different slot or tool returns `REFERENCE_MISMATCH`. Current local policy permits one slot and tool pair per definition. The host must review the installed identity, bind the recipient’s own connection and obtain separate consent. The report keeps `bindingRequired: true`. The check covers neither recipient policy nor other package files. Only individual local REST and restricted HTTP MCP reads using a personal key qualify. Packaged pages use their own bridge. Managed PPM is excluded. Regenerate the reference, review and approve again after a definition change. Start a new generation in a fresh directory.

## Managed reads with organization credentials and user login

Run these commands in the extracted directory. A complete synthetic single-page `tools/list` result and an explicit relationship plan produce a disabled draft. Its four-step replay uses the same definition digest as the extended example. The original `generate` command still requires a personal key.

```sh
mkdir managed
cd managed
node ../connector.cjs managed-draft ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json
node ../connector.cjs replay outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json
node ../connector.cjs verify outputs/connector-v1/connector.json ../examples/ppm.extended.cases.example.json ../examples/ppm.tools.example.json ../examples/ppm.managed.example.json
node ../connector.cjs managed-template outputs/connector-v1/connector.json ../examples/ppm.tools.example.json > worksheet.json
node -e "const w=require('./worksheet.json');if(!w.ok)process.exit(1);require('node:fs').writeFileSync('candidate.json',JSON.stringify(w.candidate,null,2),{flag:'wx'})"
node ../connector.cjs managed-check outputs/connector-v1/connector.json ../examples/ppm.tools.example.json candidate.json
cd ..
```

- Supply only `{"tools":[...]}` with unique names and explicit read-only hints on selected operations. Confirm authentication and side effects independently. Keep both `userOAuth` and `organizationHeader` in the plan's `authNeeds`. Keep secrets, login tokens and addresses out of the plan.
- Select one to eight tools. Start with a zero-argument list, then add lists or details. Each list declares its array in `items` and a hidden required integer `key`. A child's `from` names an earlier list, a required reference parameter and the response root field that echoes the integer key. Use a `root` check for single-object details too. A child list can add one `select` with a parameter, a per-row field and allowed choices. The model and cases use an array of enum values. The host joins them with commas. Replay uses zero-based `from.step` and `row`.
- Drafting requires both input and output schemas. Reference parameters accept integer, number or a disjoint number/string `anyOf`. Record fields must be required integers, strings or booleans. This limited subset excludes external references, extra bounds, nullable fields and header mirrors. Stop on unsupported structures. Do not remove constraints from a real catalog.
- For a managed plan, `verify` regenerates the declaration, compares its digest and checks each synthetic reply against the corresponding output schema. The scope is `managed-plan`. Header mirrors are unsupported. Use `managed-check` and `replay` for a handwritten declaration without a plan.
- `managed-template` prints a comparison worksheet. Save just the `candidate` object as a new file. It contains selected tools, parameters, visible fields and digests. The sample binding ID, issuer reference, organization header and key reference are placeholders. It lacks endpoints, credentials, subjects and resource scopes and cannot be deployed. Never include key values. The operator must obtain evidence independently and narrow the fields. Comparing the worksheet to its own input checks format only. `EXAMPLE_AUTH_PLACEHOLDERS` flags known example values. Always verify references independently even when no warning appears.
- To test refusals, replace `deployment.bindings[0].tools[0].schemaDigest` in one copy with 64 zeros. Expect `INPUT_DIGEST_MISMATCH`. In a second copy replace `review.outputDigest` with 64 zeros. Expect `OUTPUT_DIGEST_MISMATCH`. Ordering of secondary tools is immaterial.
- Operators should independently obtain a trusted catalog. Run `managed-check connector.json catalog.json [candidate.json]`. The optional third file contains a single-binding `deployment` and corresponding `review`. Read `catalog.pins` in declaration order. Match each input `schemaDigest` to the deployment tool, the root `outputDigest` to the review and other outputs to `review.related[toolName]`. If the catalog omits an output schema, check a handwritten declaration with an empty output digest and still verify structured replies.
- For each schema separately, sort object keys recursively in lexical order, preserve array order, serialize compact UTF-8 JSON without escaping non-ASCII characters and compute lowercase hexadecimal SHA-256. Never substitute the whole-record `toolDigest`. Locate mismatches with zero-based `toolIndex`. Candidate comparison checks the dual-authentication shape, definition, tools, parameters, visible columns and schema digests. The trusted Hub operator must still verify endpoints, key references, user mappings, expiry and per-tool resources independently and seal the policy. No command issues a grant.

## Connect your own service

1. Select a safe list operation. Supply a redacted OpenAPI 3.0/3.1 JSON document, one MCP tool record, a complete single-page `tools/list` result or a catalog containing only `tools`. Generate automatically only after confirming independently that a personal Bearer key suffices. GET, read-only hints and Bearer alone cannot establish authentication requirements.
2. Copy the corresponding `*.author.example.json` plan. Set lowercase dotted `id` and `capability`, three-part numeric `version`, exact tool name or operation ID in `tool`, your own business `purpose` and optional search `terms`. Keep `authNeeds` set to `["personalKey"]`. Specify the required record `key` and minimum visible fields in `expose`. Exclude the key. For OpenAPI, use `maxItemsFrom` to name the positive integer parameter limiting the row count.
3. Run `generate`, or write a declaration using the two read schemas under `client/main/connector-platform/`. Use `check` for the same structural, semantic, configuration and sensitive content checks as the host. Passing preflight does not guarantee live driver or policy support. Static checks cannot identify every secret. Inspect every field, path and description before sharing.
4. Run `replay` with synthetic fixtures of your own. Use `{version:1,steps:[...]}` with `tool`, `args`, `response` and `expect` for the tool, arguments, simulated upstream object and expected array of visible rows. For MCP provide the structured business content. For linked inputs, use `from: {step:0,row:0}` to select an allowed row from an earlier step by zero-based index. Omit raw IDs. Include at most 128 steps and at least one example with visible data for every tool. Replay checks arguments, relations, types, limits and projection within the declaration.
5. For generated declarations, run `verify` with the original source and plan. It replays the cases, regenerates the declaration and compares definition digests. For MCP, an in-memory peer also checks input constraints, structured results and header mirrors. Specify each reviewed mirror explicitly as `input=HeaderSuffix`. The example mapping `limit=Limit` is specific to this tool. Record `catalog.toolDigest` for independent comparison. This confers no header permission. Changes to discarded descriptions and addresses do not affect the declaration digest.
6. Run `diff` on two declarations sharing an ID. The tool requires a version increase for changed contents. Codes and zero-based tool positions identify changes in tools, capabilities, authentication, requests, results, links and exposure. Grants never transfer through this command. The PPM example grows from three tools to four. Its original three-step fixture no longer covers the full declaration. The final example reuses the same product reference for both defects and to-dos.
7. Give the installer only `connector.json`. Give the reviewer separate redacted documentation, synthetic cases and reports. The host must independently verify the destination, permissions, actual authentication, records and fields. The user then authorizes access and requests a test read. PPM retains its managed organization credential and user sign-in. The kit neither creates a binding nor tests live connectivity.

## Limits and troubleshooting

- Use regular UTF-8 JSON files up to 1 MiB each, with at most 32 levels of nesting. Duplicate keys, non-ASCII keys, reserved prototype keys, floating-point numbers, unsafe integers and linked files are rejected. Use a local directory you control.
- OpenAPI generation supports fixed-path GET requests, required bounded nonnegative integer queries and a 200 JSON response with one array. MCP generation supports read-only tools with flat scalar inputs and one named output array. Unsupported references or constraints cause refusal. Preserve the real requirements.
- For `OUTPUT_UNAVAILABLE`, check for existing output and use a fresh directory. For `INVALID_ARGUMENT`, check the indicated step against the input types and bounds. For `PLAN_INVALID` or `AUTH_UNSUPPORTED`, check the plan and authentication. For `DEFINITION_MISMATCH`, the source and plan yielded a different declaration. For `SCHEMA_CHANGED`, check the response shape, MCP record and mirrors. For `EXPECTATION_MISMATCH`, check visible fields and row order. For `COVERAGE_INCOMPLETE`, at least one tool lacks a useful case. A reported `step` is zero-based. Keep private material out of chat and diagnostics.

See `LICENSE` and `third-party/licenses/soduwork-legacy-MIT.txt` in this kit. Versions and licenses for Ajv, fast-uri, fast-deep-equal, json-schema-traverse and require-from-string are in their respective `client/node_modules` directories.

## Multiple personal reads

The original plan still works with `generate`. For 2 to 16 independent read-only lists sharing the same verified personal authorization and one redacted OpenAPI document or complete MCP catalog, put `id`, `version` and `authNeeds` at the root. Put the remaining fields for each approved operation in an `operations` array. Each requires an explicit purpose, capability, key and visible fields. Nested plans, authorization overrides and duplicate tools are rejected. Any failure stops the entire draft. Include a non-empty replay for every tool. To verify MCP mirrors use `tool.input=Suffix` for multiple tools and `input=Suffix` for a single tool.

A local policy currently approves one tool. Other declarations in the same package receive no automatic access. For related reads such as product to issue queries, use the managed plan above with explicit keys and input mappings. Similar field names do not establish a relationship.

## Offline browser adapter delivery

This release covers only the synthetic PPM issue table and ERP purchase grid. Reads are limited to the current page. Use Node.js 24. The first three static commands require no browser. Replay requires a locally installed Chrome for Testing executable specified by the absolute path in `CHROME_FOR_TESTING`. Tested on macOS arm64. Keep personal browsers and profiles out of this exercise. The runner creates a temporary profile, extension copy and loopback sites and removes them on exit.

Run from a fresh extraction. Use a new working directory for each draft. Replace ppm with erp to try the other site.

~~~sh
node connector.cjs browser-draft examples/ppm.browser-plan.json
node connector.cjs browser-check outputs/connector-v1/connector.json
node connector.cjs browser-check examples/erp.browser.json
node connector.cjs browser-replay outputs/connector-v1/connector.json
~~~

1. Copy a plan and choose a lowercase dotted ID in your namespace such as `vendor.issues.browser`. Use at least three segments ending in `.browser` and an increasing three-part version. Site is `ppm` or `erp`. Fields are `["status"]` or `["status","date"]`. Dates mean discovery for PPM and request for ERP. Exclude accounts, URLs, selectors, scripts, website data and review results.
2. Submit the generated `connector.json` to Hub connector management. The personal MCP installer cannot install this format. Compare revisions with `node connector.cjs browser-diff old.json new.json`. An ID cannot switch sites or downgrade. A narrower scope also needs fresh review.
3. Administrators independently run `browser-replay` from a trusted kit. Compare `definition` and `recipeDigest`, inspect successful and blocked cases and retain `evidence` and `replayDigest`. The latter is the SHA-256 of the compact sorted-key UTF-8 encoding of the evidence object, including browser version and replay file digest. Never rely on author-supplied results. Missing browsers or failed checks yield `REPLAY_UNAVAILABLE` without evidence.
4. An operator supplies a separate read-only JSON file via `SODUWORK_BROWSER_REVIEW_FILE`. Use top-level `version` 1 and `entries` containing `site`, `definition`, `replayDigest` and UTC `expiresAt` in `YYYY-MM-DDTHH:mm:ssZ` format. Keep it out of the author package. Publication updates the review catalog only. It grants no live site, desktop or model access.
