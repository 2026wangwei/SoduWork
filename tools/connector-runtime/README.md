# Direct database connector SDK 0.5.0

[简体中文](README.zh-CN.md) · **English**

Independent app servers and trusted plugin processes can use the same database drivers without starting SoduWork, Hub, Runner, DSH or Cordis. The caller decides who may act, what they may do and whether to ask for confirmation. The database enforces the account’s privileges. For SQLite, the operating system controls file access.

The SDK connects to the database, validates operation parameters and returns results. It has no authorization settings, default grants, confirmation UI or public HTTP endpoint. It cannot borrow an account or credentials from the desktop.

## Migrating from 0.4.x

SQLite, PostgreSQL and MySQL now support `tx.call("query_sql", args)`. Check that the tool's `execution.modes` includes `transaction`. The read uses the same connection and can see earlier uncommitted writes. The caller decides whether to commit or roll back. A failed query ends the transaction, including earlier changes. A separate `db.call` uses its own connection and cannot substitute for this check.

The same parameter, grammar and result limits apply in both modes. Transactional PostgreSQL queries also require tables without row-level security. Policy expressions can have side effects in a writable transaction. The SDK leaves those policies in place and rejects such queries. Use an independent read-only query after commit if the application requires access to those tables.

For an optional offline check before opening a transaction, use `await db.validateQuery(args)` in Node.js or `db.validate_query(args)` in Python. Supply the same arguments as for `query_sql`. A successful check returns `ok: true`, `dialect`, `verificationScope` and `connectivityTested: false`. SQLite checks the statement prefix, parameter types, placeholders and limits (`parameters`). It only parses SQL when executing it. MySQL and PostgreSQL also compile the supported SQL subset (`compiled`). Check failures leave existing transactions untouched. Execution validates the request again and checks the actual tables, account privileges and PostgreSQL row security where applicable.

With MongoDB SRV discovery, omit `MONGO_PORT` or keep the default `27017`. DNS supplies the actual ports. To select a non-default port, use a direct host with `MONGO_SRV=false`. The SDK rejects a custom port combined with SRV discovery.

## Migrating from 0.3.x

0.4.0 retains explicit transaction semantics. Inspect `driver` and `capabilities()` locally for the driver identifier, `transactions`, `querySql` and `writes`. Each driver accepts only its declared connection fields.

- In Node.js use `await db.close()` in `finally`. It closes transaction workers for this connection and waits for dispatched standalone operations.
- In Python use `with connect(...) as db:` or `db.close()`. Finish each transaction on its opening thread. A close request during transaction startup or while another thread holds a transaction returns `INVALID_REQUEST`. Close after the original thread finishes.
- Close is idempotent and releases pending work. Subsequent operations return `CLOSED`. Closing cannot reverse an operation that may already have committed.

The combined distribution provides the same entry point for database, REST and MCP drivers.

## Migrating from 0.2.x

**The SQLite, PostgreSQL and MySQL write API has changed.** The caller chooses transaction boundaries and when to commit. The old `db.call("database_change", change)` returns `INVALID_REQUEST` for these three drivers without writing. Passing `commit` or `autocommit` in tool arguments cannot select a commit mode.

- For an independent change, use `db.autocommit(change)`. This commits one change and leaves subsequent calls unchanged. Submit schema changes separately.
- For related inserts, updates and deletes, open `tx = db.begin()` and call `tx.call("database_change", change)` on that transaction. A receipt with `pending: true` still needs a commit. Read ordinary table rows inside the transaction with `tx.call("read_rows", ...)`. Always use the same `tx`. Calls on `db` use separate connections.
- The caller chooses `tx.commit()` or `tx.rollback()`. A failed operation ends the transaction and attempts rollback, preventing a later partial commit. Nested and cross-database transactions are unsupported. Resolve any required confirmations before starting a transaction to avoid holding locks.
- Redis, MongoDB, ClickHouse and Elasticsearch keep their existing single-operation API, `db.call("database_change", change)`. These drivers do not expose this transaction interface. The SDK does not simulate rollback across their operations.

## Migrating from 0.1.x

**This release changes the connection contract.** Before switching, move existing restrictions into the calling application or database account. For example, if a plugin may only append shipping events, grant its account the required insert privilege or restrict its business handler to appending events. For a shared SQLite file, enforce operation and table restrictions in the caller.

1. Check both an intended action and a forbidden action with the deployment identity. Include schema changes and access to other tables in this review.
2. Pass only the provider and connection settings. Remove `tools`, `ALLOW_WRITES`, `READ_TABLES`, `SQL_QUERY_TABLES`, all resource scopes such as `DATA_*_SCOPE` and `SCHEMA_WRITE_SCOPE`, and legacy insert lists such as `*_INSERT_TABLES`, `MONGO_INSERT_COLLECTIONS` and `REDIS_INSERT_PREFIXES`. The SDK rejects old configuration even when a field is empty.
3. Choose the write API described above. Check the operation schema in discovery. Do not infer permission from the presence of a tool.

SoduWork-hosted Agent calls keep their existing saved restrictions and per-write approval in the host adapter. Leave those settings in place.

## Try the offline example

For a ZIP distribution, extract it and open the directory containing this file. From a checkout, run one of these commands in the repository root to create a new directory or archive.

```sh
python3 -I -B tools/connector-runtime/build.py .local/database-sdk
python3 -I -B tools/connector-runtime/build.py .local/database-sdk.zip
```

Use Python 3.11 or later. SQLite needs only the standard library. The Node.js adapter and the two-caller example also require Node.js 22 or later. Run the example from the generated directory or extracted archive.

```sh
python3 -I -B -S example.py
```

The example creates and cleans up a temporary SQLite database. The [app server](example-app.cjs) skips the update on cancel and sends an update for order 42 on save. The [Python plugin](example.py) appends a shipping event. Its own business logic refuses a request to delete an order before it reaches the SDK.

## Check a deployment offline

Run the check from the extracted database package with the same interpreter the application uses. Node.js callers can set the absolute interpreter path with `{ python }` when connecting. Pass only the driver name, without settings or credentials.

```sh
python3 -I -B doctor.py sqlite
python3 -I -B doctor.py postgres
python3 -I -B doctor.py
```

Omitting the name checks all seven drivers. Exit status 0 and JSON code `OK` mean the interpreter meets the Python 3.11 minimum and the shared `runtime` and selected `required` modules are discoverable. The shared runtime loads SQLite and TLS for every driver. Missing `optional` modules do not fail this check. MongoDB uses `dns` for SRV and `cryptography` for a custom CA. MySQL may require `cryptography` for RSA authentication.

Exit status 1 reports `PYTHON_UNSUPPORTED`, `MODULE_MISSING`, `DISCOVERY_FAILED` or `INVALID_REQUEST`. The checker runs on Python 3.9 to diagnose an older interpreter. It never imports or installs drivers, reads connection settings or contacts a server. Discovery checks module names only. Verify versions, imports, connectivity and account access separately.

## Integrate an application

Keep the extracted package private to the server. Load connection settings and credentials from trusted deployment configuration and secret storage. Use a separate database identity for each application or plugin that needs different privileges. Give untrusted code a narrow business interface in a separate process. Never serve SDK files, settings or database files to browsers.

The following alternatives assume two existing tables, `orders(id INTEGER PRIMARY KEY, status TEXT)` and `events(order_id INTEGER, kind TEXT)`, and an absolute SQLite path in `ORDERS_DB`. Check the user’s identity, order ownership and permission to ship **before** calling `ship`. Each call attempts a real update. The server fixes the operation, table and fields.

```js
// server.cjs next to the extracted database-sdk directory
const { connect } = require('./database-sdk');
const orders = connect({
  provider: 'sqlite',
  env: { SQLITE_PATH: process.env.ORDERS_DB },
});
async function ship(orderId) {
  if (!Number.isSafeInteger(orderId) || orderId < 1) throw Error('Invalid order');
  const query = { sql: 'SELECT status FROM orders WHERE id = ?', params: [orderId] };
  await orders.validateQuery(query);
  const tx = await orders.begin();
  try {
    await tx.call('database_change', {
      operation: 'update', table: 'orders', where: { id: orderId }, values: { status: 'shipped' },
    });
    await tx.call('database_change', {
      operation: 'insert', table: 'events', values: { order_id: orderId, kind: 'shipped' },
    });
    const result = await tx.call('query_sql', query);
    if (result.rows[0]?.[0] !== 'shipped') throw Error('Unexpected order status');
    await tx.commit();
  } finally {
    await tx.rollback();
  }
}
```

Node accepts an optional second argument in `connect({ provider, env }, { python })`. Use an absolute path for the Python interpreter. The default is `python3` or `python.exe` on Windows. Node keeps one local Python process per transaction and passes settings through private standard input. Await operations in order. An unfinished transaction closes after 60 seconds of inactivity. Calling `rollback()` after a commit does nothing, so it is safe to use in `finally`. In Python, stay on the same thread and use `with`. Leaving the block without an explicit commit rolls back the transaction.

```python
# Include the extracted package directory on the application's import path.
import os
from soduwork_connector import connect

orders = connect("sqlite", env={"SQLITE_PATH": os.environ["ORDERS_DB"]})

def ship(order_id):
    if type(order_id) is not int or order_id < 1:
        raise ValueError("Invalid order")
    query = {"sql": "SELECT status FROM orders WHERE id = ?", "params": [order_id]}
    orders.validate_query(query)
    with orders.begin() as tx:
        tx.call("database_change", {
            "operation": "update", "table": "orders", "where": {"id": order_id}, "values": {"status": "shipped"}
        })
        tx.call("database_change", {
            "operation": "insert", "table": "events", "values": {"order_id": order_id, "kind": "shipped"}
        })
        result = tx.call("query_sql", query)
        if result["rows"] != [["shipped"]]:
            raise ValueError("Unexpected order status")
        tx.commit()
```

For a separate read-only query after commit, bind the business value using a placeholder.

```python
result = orders.call("query_sql", {
    "sql": "SELECT status FROM orders WHERE id = ?", "params": [42]
})
```

## Contract

| API | Behavior |
|---|---|
| `connect` | Copies the provider and connection settings. Supply string values for `env`. Node validates driver settings on the first request |
| `listTools()` / `list_tools()` | Lists the full set of supported tools, schemas and operation names for this driver. The account can still be denied at execution |
| `db.validateQuery(args)` / `db.validate_query(args)` | Validate a `query_sql` request locally. Invalid input raises `INVALID_REQUEST`. The report omits SQL and values |
| `health()` | Performs a read-only connectivity check. Check business permissions separately |
| `db.call(tool, args)` | Read or run native operations on the other four drivers. Tool arguments are limited to 32 KiB per call. No `confirmed` parameter |
| `db.autocommit(change)` | Choose one independent SQL commit. Inserts return `inserted` and a possibly null `insertId`. Other successful changes return `completed` |
| `db.begin()` | Return a transaction bound to a dedicated connection. Await this in Node.js |
| `tx.call(tool, args)` | Insert, update, delete or read via `read_rows` and `query_sql` inside the transaction. Write receipts carry `pending` |
| `tx.commit()` / `tx.rollback()` | Commit or cancel. A finished transaction cannot execute operations or commit again |

- Use `query_sql` for standalone read-only queries on SQLite, MySQL and PostgreSQL. Updates and deletes on these three databases require the complete primary key. A ClickHouse sorting key can match several rows. Check constraints and triggers when assessing indirect effects.
- The `database_change` tool schema defines the change arguments. The caller can read back the record explicitly if needed. Node preserves integers outside its safe range as decimal strings.
- `ConnectorError.code` distinguishes invalid settings or parameters (`INVALID_REQUEST`), explicit denial by the database or filesystem (`NOT_ALLOWED`) and read or runtime failures (`FAILED`). If the result of a submitted change is uncertain (`OUTCOME_UNKNOWN`), inspect the target before considering another attempt. Do not replay automatically. The caller manages auditing and idempotency.
- A `query_sql` request with a different number of `?` placeholders and parameters returns `INVALID_REQUEST` before dispatch. The MySQL and PostgreSQL compilers also report unsupported queries at this stage. SQLite parses the statement during execution. A missing table or an unexpected compiler failure returns `FAILED`. Diagnostics omit SQL text and parameter values.

## Discovering execution modes

Database tools expose `execution.modes`. The values `call`, `autocommit` and `transaction` map to `db.call`, `db.autocommit` and `tx.call`. For `database_change`, consult `execution.operations[operation]` for the selected action's `required` and `optional` arguments and its own `modes`. For example, MySQL supports `update` in a transaction or as a single commit, while `drop_table` only supports a single commit. The caller chooses the mode. Never fall back automatically to an independent commit. Discovery grants no database privileges.

The `query_sql` tool's `execution.query` describes the dialect, placeholders and limits. SQLite uses `sqlite-select`. MySQL and PostgreSQL use `bounded-select` with explicit columns, at most four physical table references, 16 outputs, 32 parameters and 100 rows. On servers with window functions, pass `params: ["active", 3]` to return the three highest scoring active records per team.

```sql
WITH ranked AS (
  SELECT team, id, ROW_NUMBER() OVER (PARTITION BY team ORDER BY score DESC, id) AS rn
  FROM records WHERE status = ?
)
SELECT team, id FROM ranked WHERE rn <= ? ORDER BY team, rn
```

Use a single nonrecursive CTE with one outer read of that CTE, or combine two projections of equal width with `UNION` or `UNION ALL`. For a union, sort by output names from the first branch. Apply sorting and row limits only to the final result. The only window function is a projected `ROW_NUMBER()` with mandatory ordering inside `OVER`, optional partition columns and no aggregation in the same block. Bind filter values to `?` in source order. Check `truncated` for incomplete results.

## Network drivers

For `postgres`, `mysql`, `mongodb` or `redis`, install the corresponding dependencies from `requirements-network.txt` in the interpreter used for the SDK. ClickHouse and Elasticsearch use the built-in HTTP client. The archive includes no third-party drivers, accounts or databases. Configure trusted TLS certificates for remote deployments.
