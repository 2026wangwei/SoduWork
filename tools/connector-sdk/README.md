# SoduWork connector kit 0.2.0

[简体中文](README.zh-CN.md) · **English**

Independent app servers and trusted plugins can use a single Node.js entry point for seven databases and two network read drivers. No SoduWork, Hub, DSH or Cordis installation is required. Hosts and apps own authorization, confirmation, transaction decisions, auditing and retries. Each service enforces the privileges of the supplied account.

## Offline start

Extract the complete archive into a new `connector-sdk` directory. From that directory run `node connector-sdk/example.cjs` with Node.js 24 for local discovery and declaration validation. The network dependencies are bundled. Database drivers additionally require Python 3.11+. SQLite uses the standard library. Use a second argument `{ python: '/absolute/path/to/python3' }` if the default interpreter is too old. Install the appropriate remote database drivers for that interpreter.

Run the following code in a trusted server next to the extracted directory. Set `APP_DATABASE` to the absolute path of a local SQLite file containing an `orders` table. Check business identity and ownership before calling the function.

```js
const { connect } = require('./connector-sdk');

async function lookup(id) {
  if (!Number.isSafeInteger(id)) throw Error('Invalid id');
  const db = connect({ provider: 'sqlite', env: { SQLITE_PATH: process.env.APP_DATABASE } });
  try {
    return await db.call('read_rows', { table: 'orders', where: { id }, limit: 1 });
  } finally {
    await db.close();
  }
}
```

## Ask for missing database settings

Version 0.2.0 adds two synchronous configuration helpers for all seven database drivers. Existing 0.1.0 calls to `drivers()` and `connect()` still work. When supporting older kits, check for the helpers before calling them.

```js
const { describeConnection, validateConfig } = require('./connector-sdk');
const draft = { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'orders', MYSQL_USER: 'reader' };
const { fields } = describeConnection('mysql');
const { ok, missing, invalid } = validateConfig('mysql', draft);
const questions = fields.filter(field => missing.includes(field.key));
// Only MYSQL_PASSWORD is missing. MYSQL_PORT defaults to "3306".
```

Keep the draft in the trusted caller. Use `key`, `required`, `type`, `secret` and any `pattern` or `default` to interpret local answers. Accept string values, including `"true"` and `"false"` for boolean settings. Collect secrets through a private local input and keep the entire draft out of model messages and logs.

Check again after each answer. `missing` includes conditional fields, such as a password when a Redis ACL user is supplied. `invalid` reports `INVALID_VALUE` or `CONFLICT` with a known field name. An unknown key produces `{ field: null, code: 'UNKNOWN_FIELD' }`. No submitted values or unknown keys are returned. Unsupported drivers, including the two HTTP drivers, and malformed input objects throw `INVALID_REQUEST`.

An `ok` result covers local field checks only. The helpers do not start Python, open the database or verify credentials. Pass the completed draft as `env` to `connect` and use `health()` when ready to test the connection.

## Apps and Agent adapters

| API | Purpose |
|---|---|
| `drivers()` | List available drivers, connection field names, transaction and SQL capabilities offline |
| `describeTools(driver)` | Plan a database call without credentials, Python or a connection. Returns names, descriptions, input schemas, read hints, modes and per-operation `operationModes` for changes. REST and MCP tools depend on a particular declaration |
| `connect(settings)` | Use `provider` and `env` for a database. REST and MCP accept `declaration`, `target` and `credential`. MCP also requires `catalog` and any necessary `mirrors`. Pass declarations and catalogs as original JSON bytes. Do not mix settings |
| `capabilities()` | Returns `driver`, `transactions`, `querySql` and `writes`. Actual account privileges may be lower |
| `await listTools()` | Discover operations by name and input schema. Use declared argument names, which may differ from HTTP parameters |
| `await db.validateQuery(args)` | Check SQL locally on a supported database connection. SQLite checks the statement prefix and parameters. MySQL and PostgreSQL compile offline. Tables, privileges and row policies are checked at execution |
| `await health()` | Check `verificationScope`, `connectivityTested` and `authenticationTested`. Network declarations only check local configuration |
| `await call(name, args)` | Invoke the chosen operation and receive its native result shape. Handle errors by `code`. Verify the target first for `OUTCOME_UNKNOWN` |
| `await close()` | Release this connection. New requests fail with `CLOSED`. Uncommitted sessions end. Completed commits remain in effect |

For example, `describeTools('mysql').find(t => t.name === 'database_change').operationModes.update` lists the available update modes. These are driver capabilities. Check the account separately. The database connection caches its first successful tool listing and returns independent copies. Failed attempts can be retried.

For database tools, read `execution` from `listTools()`. Consult `execution.operations[operation]` for `required`, `optional` and `modes` before including a change in a caller-owned transaction. Avoid interpreting localized descriptions or automatically changing commit modes. The `query_sql` tool exposes the SQL dialect, grammar and limits in `execution.query`. See [execution modes and a query example](../connector-runtime/README.md#discovering-execution-modes).

- `writes = explicit` covers SQLite, PostgreSQL and MySQL. Use `await db.begin()`, then `tx.call('database_change', change)`, followed by explicit commit or rollback. Use `db.autocommit(change)` for independent changes. When `query_sql` lists `transaction` in `execution.modes`, use `tx.call('query_sql', args)` to query uncommitted changes on that connection. See the [transaction limits](../connector-runtime/README.md) for each driver.
- `writes = native` covers Redis, MongoDB, ClickHouse and Elasticsearch. Use `db.call('database_change', change)` with each driver's native semantics. There is no shared multi-step rollback.
- `writes = none` covers `rest.http/1` and `mcp.http/1`. The current scope is public HTTPS, personal bearer credentials and supported read declarations. Managed dual credentials and browser connectors are outside this package.

Keep settings, targets, catalogs and credentials in trusted code and out of model inputs. Do not serve the kit to browsers. New Agent runtimes can call these interfaces through their own adapters. Managed calls retain their host's authorization and approval flow.

## Further integration

The [database migration guide](../connector-runtime/README.md) and [network guide](../connector-network-runtime/README.md) are available in both the checkout and the extracted kit. Each subdirectory is usable on its own. The root `versions.json` records component versions. Check `SHA256SUMS` against a trusted delivery channel.
