# 数据库连接器直连 SDK 0.5.0

**简体中文** · [English](README.md)

独立部署的即用服务端和可信插件进程可以直接调用数据库驱动，无需启动 SoduWork、Hub、Runner、DSH 或 Cordis。调用方决定谁可以执行什么操作、是否需要确认。数据库按账号权限执行，SQLite 文件的访问权限由操作系统控制。

SDK 负责连接数据库、校验操作参数和返回结果。它没有授权配置、默认授权、确认界面或公共 HTTP 接口，也不会借用桌面端的账号和凭据。

## 从 0.4.x 迁移

SQLite、PostgreSQL 和 MySQL 现在支持 `tx.call("query_sql", args)`。先确认该工具的 `execution.modes` 包含 `transaction`。查询在同一连接中执行，可以看到本事务中尚未提交的变更。由调用方决定提交或回滚。查询失败会结束整笔事务，之前的变更也无法单独提交。单独调用 `db.call` 会另开连接，无法替代这一步核对。

两种方式使用相同的参数、语法和结果限制。PostgreSQL 事务内查询另要求目标表未启用行级安全策略。策略表达式在可写事务中可能产生副作用，SDK 保留原策略并拒绝这类查询。如需读取这类表，可在提交后另行执行独立只读查询。

如需在开启事务前离线预检，在 Node.js 中用 `await db.validateQuery(args)`，在 Python 中用 `db.validate_query(args)`。参数与 `query_sql` 相同。成功时返回 `ok: true`、`dialect`、`verificationScope` 和 `connectivityTested: false`。SQLite 检查语句开头、参数类型、占位符和上限（`parameters`），到执行时才解析 SQL。MySQL 和 PostgreSQL 还会编译所支持的 SQL 子集（`compiled`）。预检失败不会改变已有事务。执行时会重新校验请求，并核实实际表、账号权限及适用的 PostgreSQL 行级安全策略。

MongoDB 使用 SRV 发现时，省略 `MONGO_PORT` 或保留默认值 `27017`，实际端口由 DNS 提供。若要指定其他端口，请使用主机直连并设置 `MONGO_SRV=false`。同时指定 SRV 和自定义端口会被拒绝。

## 从 0.3.x 迁移

0.4.0 保留显式事务用法。新增 `driver` 和 `capabilities()`，可在本机获取驱动名称、`transactions`、`querySql` 和 `writes`，无需访问数据库。配置字段按驱动固定，未知字段会被拒绝。

- Node.js 在 `finally` 中调用 `await db.close()`，关闭本连接的事务进程并等待已派发的单项操作完成。
- Python 使用 `with connect(...) as db:` 或 `db.close()`。在开启事务的同一线程完成或关闭事务。事务正在建立或其他线程仍持有事务时，关闭请求返回 `INVALID_REQUEST`，待原线程完成后再关闭。
- 关闭可重复调用，未提交的事务会被清理。后续操作返回 `CLOSED`。关闭无法撤销已派发且可能已提交的操作。

如需同时加载声明式 REST 或 MCP，可使用同一发行套件内的统一入口。

## 从 0.2.x 迁移

**SQLite、PostgreSQL 和 MySQL 的写入接口有不兼容变更。** 调用方选择事务边界和提交时机。旧写法 `db.call("database_change", change)` 在这三种驱动上返回 `INVALID_REQUEST`，不会写入。参数中加入 `commit` 或 `autocommit` 也不会开启提交。

- 独立的一次变更使用 `db.autocommit(change)`。它只提交这一次操作，不修改后续调用的默认行为。结构变更必须单独提交。
- 多步增删改使用 `tx = db.begin()`，随后在同一事务中调用 `tx.call("database_change", change)`。结果中的 `pending: true` 表示等待提交。通过 `tx.call("read_rows", ...)` 可以检查当前事务中普通表的行。请始终使用同一个 `tx`，外部的 `db.call` 会另开连接。
- 由调用方选择 `tx.commit()` 或 `tx.rollback()`。执行错误会结束事务并尝试回滚，之前成功的步骤不能单独提交。不支持嵌套事务或跨库事务。如果调用方需要确认，请在开启事务前完成，避免长期占用锁。
- Redis、MongoDB、ClickHouse 和 Elasticsearch 保留原生单次调用方式 `db.call("database_change", change)`。这些驱动没有上述事务接口，SDK 不模拟跨操作回滚。

## 从 0.1.x 迁移

**本版本变更了连接契约。** 切换前，先将原有限制迁移到调用方或数据库账号。例如，插件只能追加发货事件时，可以仅授予其数据库账号相应的新增权限，或在插件的业务函数中只允许追加事件。共用 SQLite 文件时，由调用方限制可以操作的表和操作类型。

1. 使用实际部署身份，分别核对一项应允许和一项应拒绝的操作。检查范围应涵盖结构变更和其他表的访问权限。
2. 连接时只传数据库类型和连接配置。移除 `tools`、`ALLOW_WRITES`、`READ_TABLES`、`SQL_QUERY_TABLES`、所有资源范围字段（如 `DATA_*_SCOPE` 和 `SCHEMA_WRITE_SCOPE`）及旧版仅新增清单（如 `*_INSERT_TABLES`、`MONGO_INSERT_COLLECTIONS` 和 `REDIS_INSERT_PREFIXES`）。旧配置即使留空也会被 SDK 拒绝。
3. 按上节选择写入方式。通过工具发现查看参数结构。工具出现在清单中，仅表示驱动支持该操作。

SoduWork 托管的 Agent 调用继续由宿主适配层执行已保存的限制和逐次确认。请保留这些宿主配置。

## 试运行

收到 ZIP 时，解压后进入包含本文件的目录。从仓库构建时，在仓库根目录任选一条命令，输出目录或压缩包须尚未创建。

```sh
python3 -I -B tools/connector-runtime/build.py .local/database-sdk
python3 -I -B tools/connector-runtime/build.py .local/database-sdk.zip
```

使用 Python 3.11 或更高版本。SQLite 仅需 Python 标准库。Node.js 接入和双调用方示例还需要 Node.js 22 或更高版本。在生成的目录或解压目录内运行示例。

```sh
python3 -I -B -S example.py
```

示例创建临时 SQLite 数据库，结束后自动清理。[即用服务端](example-app.cjs)在取消时跳过更新，在保存时提交订单 42 的变更。[Python 插件](example.py)追加发货事件。遇到删除订单的请求时，插件按自己的业务规则拒绝，调用不会到达 SDK。

## 离线检查部署环境

在解压后的数据库包目录，用应用实际调用的 Python 解释器执行检查。Node.js 调用方可在连接时通过 `{ python }` 指定解释器绝对路径。参数只填写驱动名，切勿传配置或凭据。

```sh
python3 -I -B doctor.py sqlite
python3 -I -B doctor.py postgres
python3 -I -B doctor.py
```

省略驱动名时检查全部七种驱动。退出码 0 和 JSON 代码 `OK` 表示解释器满足 Python 3.11 的最低要求，并且能找到共享运行环境 `runtime` 和所选驱动的 `required` 模块。所有驱动共用的运行环境都会加载 SQLite 和 TLS。`optional` 模块缺失不影响检查结果。MongoDB 的 SRV 解析依赖 `dns`，自定义 CA 依赖 `cryptography`。MySQL 的 RSA 认证可能需要 `cryptography`。

退出码 1 对应 `PYTHON_UNSUPPORTED`、`MODULE_MISSING`、`DISCOVERY_FAILED` 或 `INVALID_REQUEST`。检查脚本可在 Python 3.9 上提示解释器过旧。它不会导入、安装驱动，读取连接配置或访问服务器。检查只确认能否找到模块，版本、实际加载、连通性和账号权限需单独验证。

## 连接应用

把解压目录作为服务端的私有依赖。从可信部署配置和密钥存储中加载连接参数和凭据。权限不同的应用或插件应分别使用独立数据库账号。对不受信任的代码，在独立进程中仅提供限定用途的业务接口。不要将 SDK、配置或数据库文件放入静态站点。

以下两种写法任选其一。假设已建好 `orders(id INTEGER PRIMARY KEY, status TEXT)` 和 `events(order_id INTEGER, kind TEXT)` 两张表，并在 `ORDERS_DB` 中配置了 SQLite 文件绝对路径。**调用 `ship` 前**，由服务端核对用户身份、订单归属和发货权限。每次调用都会尝试更新记录。操作、表和字段均由服务端指定。

```js
// server.cjs 与解压后的 database-sdk 目录相邻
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

Node 的 `connect({ provider, env }, { python })` 可通过第二个参数指定 Python 解释器的绝对路径。默认使用 `python3`，Windows 使用 `python.exe`。Node 在一次事务内复用同一个本机 Python 进程，通过私有标准输入传递配置。请按顺序等待每个调用。空闲 60 秒会关闭未完成的事务。提交后再次调用 `rollback()` 不会撤销已提交的结果，可用于 `finally` 清理。Python 在同一线程中使用 `with`，退出时未显式提交会回滚。

```python
# 将解压目录加入应用的 Python 模块搜索路径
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

提交后另行查询时，用占位符绑定业务值。

```python
result = orders.call("query_sql", {
    "sql": "SELECT status FROM orders WHERE id = ?", "params": [42]
})
```

## 调用契约

| 接口 | 行为 |
|---|---|
| `connect` | 复制数据库类型和连接配置。`env` 中的值均为字符串。Node 在首次请求时校验驱动配置 |
| `listTools()` / `list_tools()` | 返回驱动支持的完整工具清单、参数结构和操作枚举。执行时数据库仍可因账号权限不足而拒绝请求 |
| `db.validateQuery(args)` / `db.validate_query(args)` | 在本机预检 `query_sql` 请求。参数无效时抛出 `INVALID_REQUEST`，报告不含 SQL 或参数值 |
| `health()` | 只读检查连接。业务权限需要单独核对 |
| `db.call(tool, args)` | 查询或调用其他四种驱动的原生操作。每次工具参数上限 32 KiB，无 `confirmed` 参数 |
| `db.autocommit(change)` | 由调用方选择单独提交一次 SQL 变更。新增返回 `inserted` 和可能为空的 `insertId`，其他成功变更返回 `completed` |
| `db.begin()` | 返回当前数据库连接专用的事务对象，Node.js 需要 `await` |
| `tx.call(tool, args)` | 在事务中增删改，或使用 `read_rows` 和 `query_sql` 读取普通表，写入回执带 `pending` |
| `tx.commit()` / `tx.rollback()` | 提交或撤销该事务。结束后不可继续执行或再次提交 |

- SQLite、MySQL 和 PostgreSQL 的独立只读 SQL 查询使用 `query_sql`。修改与删除要求完整主键。ClickHouse 的排序键可能命中多行。评估间接影响时应核对目标库的约束和触发器。
- 工具清单中的 `database_change` 定义变更参数。写入后需要核对时，由调用方另行读取。Node 将超出安全整数范围的结果保留为十进制字符串。
- `ConnectorError.code` 的 `INVALID_REQUEST` 表示配置或参数不符，`NOT_ALLOWED` 表示数据库账号或文件系统明确拒绝访问，`FAILED` 表示读取或运行失败。已提交的变更在结果不明时返回 `OUTCOME_UNKNOWN`。先核对目标记录，切勿自动重试。调用方负责审计和幂等处理。
- `query_sql` 的 `?` 占位符与参数数量不符时，在派发查询前返回 `INVALID_REQUEST`。MySQL 和 PostgreSQL 编译器也在此阶段报告不支持的查询。SQLite 在执行时解析语句。表不存在或编译器意外出错时返回 `FAILED`。诊断信息不回显 SQL 和参数值。

## 供调用方发现的执行方式

数据库工具清单中的 `execution.modes` 返回可用入口。`call`、`autocommit` 和 `transaction` 分别对应 `db.call`、`db.autocommit` 和 `tx.call`。对 `database_change` 必须进一步读取 `execution.operations[operation]`。每项通过 `required`、`optional` 和 `modes` 标明参数和执行方式。以 MySQL 为例，`update` 支持单独提交或事务，`drop_table` 只支持单独提交。由调用方选择执行方式，不能因缺少事务支持自动改为单独提交。发现能力不代表获得账号授权。

`query_sql.execution.query` 提供方言、占位符和查询上限。SQLite 使用 `sqlite-select`。MySQL 和 PostgreSQL 使用 `bounded-select`，必须逐列投影，最多 4 个物理表引用、16 个输出列、32 个参数和 100 行。在支持窗口函数的服务器上，以下查询传入 `params: ["active", 3]`，按团队取分数最高的三条有效记录。

```sql
WITH ranked AS (
  SELECT team, id, ROW_NUMBER() OVER (PARTITION BY team ORDER BY score DESC, id) AS rn
  FROM records WHERE status = ?
)
SELECT team, id FROM ranked WHERE rn <= ? ORDER BY team, rn
```

可使用一个非递归 CTE，外层仅读该 CTE 一次。另一种写法是用 `UNION` 或 `UNION ALL` 合并两段列数相同的查询，按首段输出名排序。排序和行数限制只用于最终结果。窗口函数仅支持投影中的 `ROW_NUMBER()`，须在 `OVER` 中指定排序，可按列分区，同一查询块不支持与聚合混用。筛选值按出现顺序用 `?` 绑定，结果截断时 `truncated` 为真。

## 网络驱动

使用 `postgres`、`mysql`、`mongodb` 或 `redis` 时，在实际使用的 Python 环境中安装 `requirements-network.txt` 所列相应依赖。ClickHouse 和 Elasticsearch 走内置 HTTP 客户端。包内不附带第三方驱动、账号或数据库。为远程数据库配置受信任的 TLS 证书。
