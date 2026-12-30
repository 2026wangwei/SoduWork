# Direct REST and HTTP MCP read SDK 0.1.0

[简体中文](README.zh-CN.md) · **English**

An independent app server or trusted plugin can import the same read declarations used by SoduWork. The SDK runs in Node.js 24 without Electron, Hub, Runner, DSH, Python or an npm install. The caller owns authentication, business authorization, account choice, confirmation, logging and retry decisions. The server acts with the supplied account. A declaration describes data and never grants access.

## Try the offline example

Extract the ZIP into a new directory named `network-sdk` and run `node network-sdk/example.cjs`. The example uses random placeholder credentials. It lists a REST and an MCP tool and checks their configuration locally. No service is contacted.

## Integrate an application

The example below runs on a server next to the unpacked SDK. Review the declaration, target and business semantics independently before deployment. Supply settings from trusted server configuration and secret storage. Never accept endpoint URLs, catalog files, declarations or credentials from model arguments or web requests. Expose only the business function to an untrusted caller. Treat returned data as untrusted.

```js
const { readFileSync } = require('node:fs');
const { connect } = require('./network-sdk');
const { observatory } = require('./network-sdk/example.cjs');

function createService(settings) {
  const windows = connect({
    declaration: readFileSync(settings.restFile),
    target: settings.restOrigin,
    credential: settings.restToken,
  });
  const observations = connect({
    declaration: readFileSync(settings.mcpFile),
    target: settings.mcpEndpoint,
    credential: settings.mcpToken,
    catalog: readFileSync(settings.catalogFile),
    mirrors: { list_observations: { limit: 'Limit' } },
  });
  return {
    service: observatory(windows, observations),
    close() {
      windows.close();
      observations.close();
    },
  };
}
```

The [sample service](example.cjs) implements `await service.status()` using the tools and argument names in the archive's example declarations. It performs two independent reads. Invoke it only after checking the user's access to both results. The two services must implement the example contracts. Call `close()` when retiring those credentials. Create a new connection after changing settings.

| Setting | Contract |
|---|---|
| `declaration` | Reviewed UTF-8 file bytes for `soduwork.connector/v1alpha1`. Select `rest.http/1` or `mcp.http/1` with `authNeeds: ["personalKey"]`. Keep credentials and destinations outside the file |
| `target` | Public HTTPS origin for REST or full endpoint with a fixed path for MCP. Use a canonical lowercase DNS name and default port. IP literals, private DNS results, redirects, embedded credentials and query strings are rejected |
| `credential` | Personal bearer token supplied by the server without the `Bearer ` prefix. Tokens remain in process memory while needed. The SDK has no credential store |
| `catalog` | MCP only. UTF-8 bytes for a trusted copy of the tool definition or a `{"tools":[...]}` catalog. Pin every declared tool. A changed remote record stops the call before business dispatch |
| `mirrors` | MCP only. Explicit input-to-header suffix mapping by tool. The example also sends `limit` in `Mcp-Param-Limit`. Omit for tools without mirrored inputs. Mismatches with the pinned schema are rejected |

Use the author kit's generated declarations unchanged. In the SDK archive, `examples/observatory.connector.json` is a REST example. Pair `examples/observations.mcp.connector.json` with `examples/observations.tool.example.json` for MCP. Managed organization headers, OAuth, PPM dual-credential connections, browser reads and writes fall outside this release.

## Runtime behavior

- `connection.driver` is the immutable driver ID taken from the validated declaration.
- `await connection.listTools()` returns independent copies of the local descriptions, input and projected output schemas. `await connection.health()` checks configuration only. Both avoid network traffic. A configured connection gives no assurance of remote access.
- `await connection.call(name, args)` returns `{ rows: [...] }` with only the declaration's exposed fields. REST supports a fixed GET path, bounded integer queries and a JSON list response. MCP uses the existing stateless 2026-07-28 profile with `server/discover`, `tools/list` and at most one `tools/call`. It supports flat scalar inputs and a structured list. No fallback handshake, arbitrary headers or chained references.
- Calls share a 15-second deadline across their exchanges. Each response is limited to 1 MiB and the result to 100 rows. `connection.close()` cancels active requests and rejects future calls.
- Inspect `ConnectorError.code`. Correct settings or inputs on `INVALID_REQUEST` or `UNSUPPORTED`. Check the account or destination on `NOT_ALLOWED`. Review declarations and catalogs on `SCHEMA_CHANGED`. Other failures include `LIMIT_EXCEEDED`, `CLOSED` and `FAILED`. `OUTCOME_UNKNOWN` means a request may have reached the service. Verify before considering another call. The SDK never replays a request.

## Build from source

The repository build uses Python 3.11+ and the locked dependencies from `npm ci` in `client`. Runtime validation and license files are packed from the same reviewed subset as the author kit. From the repository root choose a fresh output path.

```sh
python3 -I -B -S tools/connector-network-runtime/build.py .local/network-sdk.zip
node --test tools/connector-network-runtime/node.test.cjs
```

The test suite uses Node.js 24, Python and the OpenSSL CLI to run an isolated HTTPS fixture. Temporary credentials and certificates are generated locally. No production account or service is needed.
