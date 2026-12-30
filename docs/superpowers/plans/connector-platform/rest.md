# Importing a read-only REST tool for an unfamiliar ERP

[简体中文](rest.zh-CN.md) · **English** · [Architecture](README.md) · [ERP declaration](erp.connector.json) · [Shape constraints](../../../../client/main/connector-platform/rest-read.schema.json)

**Proposed `soduwork.connector/v1alpha1` design with offline checks and opt-in installation in a disabled state.** An independent author delivers one declaration without deployment addresses to a frozen build. Bind it to two environments. Ask the agent for the latest order's status. The host resolves a unique authorized binding or asks for clarification. The caller submits `{slot:"orders",tool:"list_orders",args:{limit:1}}` and sees only status and opaque references.

## P0.1 Separate the two digests

At `4be951f6`, the [OpenAPI compiler](../../../../skills/mcp-tools/connectors/api-definition.cjs#L133-L147) includes `servers` in the compiled ID and omits `responses`. The [Hub](../../../../hub-backend/app/services/connector_api.py#L77-L86) checks `approvedTarget` against this ID. The [current executor](../../../../skills/mcp-tools/connectors/api-runtime.cjs#L66-L77) returns serialized text. Keep legacy checks intact. For new declarations extract response constraints from the original document and validate and project inside the trusted executor before returning data. If only the compiled artifact is available, require the missing constraints.

| Object | Digest inputs and use | Invalidation |
|---|---|---|
| Portable definition | Compute `definition` over the complete strictly parsed declaration, including driver, authentication needs, tools, method, relative path, query mapping, response shape, visible fields and key. Check publisher and origin separately | Reject changed content under the same origin, ID and version. Changed response constraints require a new version and review |
| Private binding | Include the definition digest, canonical target, local scope, immutable instance ID and generation, principal, authentication profile revision, review, policy and grant revisions in `instance`. Encrypt binding and approval records. Exclude secret values and keep private digests local | Invalidate leases and references on target, principal or security revision changes. Approve each new target independently. Exclude display names |

Use distinct version labels. The fixture uses SHA-256 over compact UTF-8 JSON with recursively sorted ASCII property names and preserved array order. Require valid Unicode and lossless safe integers. Reject duplicate keys, dangerous properties and unknown fields before hashing. The [Node and Python tests](../../../../tools/contracts/connector-read/check.test.cjs) compare canonical bytes, definition hashes and synthetic binding hashes. Digests pin reviewed content. Approval remains a separate decision.

## P1.2 Acceptance on a frozen build

1. Studio reads the original OpenAPI document locally and separates private targets, authentication settings and examples. The author delivers only a reviewed definition. This sample covers a fixed relative path, GET, required bounded integers, HTTP 200 and a JSON list. Report missing capabilities for unverifiable outputs, operations requiring pagination or unsupported features. Preserve every applicable constraint or reject the operation.
2. Beyond shape checks, verify capability references, unique tool names, ranges and complete mappings. Map each input name in `http.query` to one distinct query parameter. Point `output.maxItemsFrom` to a positive integer bound. Require a private integer or nonempty string key. Expose only declared, approved fields.
3. The host verifies read-only evidence and field access independently, then obtains user consent. Append the fixed path and encoded query to the approved HTTPS target. The executor injects a personal static key according to the reviewed authentication profile at dispatch. Reject caller overrides of destinations, headers or credentials and refuse redirects. The sample has no probe. Never read orders automatically to test connectivity.
4. Cap body size and depth before checking status, media type, list shape, row count, field types and key uniqueness. Return only approved projections. On type drift stop with `SCHEMA_CHANGED`, discard the response, invalidate affected references and require review. Count a mismatch detectable only after receipt as one dispatched request. Never replay automatically.
5. Give chat, personal plugins, installed skills and app pages independent slots and grants. Require one definition and separate bindings across two environments. Reject cross-environment references. Compare client, Hub, Runner and bundled catalog build digests before and after import.

## Offline check

Run from the repository root with client dependencies. This offline fixture compares the old compiler and proposed digests using two synthetic addresses, three invalid declarations, key type drift, field projection and excessive rows. [Separate tests](../../../../client/tests/connector-definition-install.test.cjs) cover disabled installation. P0.5 tests [consent](bindings.md), one target, one GET, a personal credential and row and field controls. Concurrent environments, a live ERP and four-caller execution remain untested.

```sh
node <<'JS'
const assert = require('node:assert/strict')
const {check, bindingDigest} = require('./tools/contracts/connector-read/check.cjs')
const {compile} = require('./skills/mcp-tools/connectors/api-definition.cjs')
const Ajv = require('./client/node_modules/ajv/dist/2020').default
const dir = './docs/superpowers/plans/connector-platform/'
const spec = require(dir + 'erp.connector.json')
const valid = new Ajv({strict: true}).compile(require('./client/main/connector-platform/rest-read.schema.json'))
assert.ok(valid(spec), JSON.stringify(valid.errors))
for (const patch of [{path: '//example.invalid'}, {method: 'POST'}, {headers: {}}]) {
  const changed = structuredClone(spec)
  Object.assign(changed.tools[0].http, patch)
  assert.equal(valid(changed), false)
}
const a = 'https://a.example.invalid', b = 'https://b.example.invalid'
function legacyId(url, type) {
  const row = {type: 'object', properties: {id: {type}, status: {type: 'string'}}}
  const schema = {type: 'object', properties: {orders: {type: 'array', items: row}}}
  const get = {operationId: 'list_orders', responses: {
    '200': {description: 'Orders', content: {'application/json': {schema}}}
  }}
  return compile({openapi: '3.0.3', info: {title: 'ERP'}, servers: [{url}], paths: {'/orders': {get}}}).id
}
assert.notEqual(legacyId(a, 'integer'), legacyId(b, 'integer'))
assert.equal(legacyId(a, 'integer'), legacyId(a, 'string'))
function bind(def, target) {
  const {valid, definition} = check(Buffer.from(JSON.stringify(def)))
  assert.ok(valid)
  const instance = bindingDigest(definition, [target, 'fixture-scope', 'fixture-id', 1,
    'fixture-principal', 'fixture-auth-profile', 'fixture-review', 'fixture-policy', 'fixture-grant'])
  return {definition, instance}
}
const first = bind(spec, a), second = bind(spec, b)
assert.equal(first.definition, second.definition)
assert.notEqual(first.instance, second.instance)
const changed = structuredClone(spec)
changed.tools[0].output.fields.id.type = 'string'
assert.ok(valid(changed))
assert.notEqual(first.definition, bind(changed, a).definition)
assert.notEqual(first.instance, bind(changed, a).instance)
const {inputs, http, output} = spec.tools[0]
assert.deepEqual(Object.keys(inputs).sort(), Object.keys(http.query).sort())
function project(body, args) {
  const rows = body[output.items], n = args[output.maxItemsFrom]
  assert.ok(Array.isArray(rows) && rows.length <= n)
  return rows.map(row => {
    for (const [k, field] of Object.entries(output.fields)) {
      assert.ok(Object.hasOwn(row, k))
      assert.ok(field.type === 'integer' ? Number.isSafeInteger(row[k]) : typeof row[k] === field.type)
    }
    return Object.fromEntries(output.expose.map(k => [k, row[k]]))
  })
}
const order = {id: 71, status: 'pending', comment: 'private fixture'}
assert.deepEqual(project({orders: [order]}, {limit: 1}), [{status: 'pending'}])
assert.throws(() => project({orders: [{...order, id: '71'}]}, {limit: 1}), assert.AssertionError)
assert.throws(() => project({orders: [order, {...order, id: 72}]}, {limit: 1}), assert.AssertionError)
console.log('PASS: legacy compiler, REST shape, target separation, response drift and projection')
JS
```
