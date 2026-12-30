# SoduWork 连接器开发包 0.1.0

**简体中文** · [English](README.md)

独立即用服务端和可信插件可用一个 Node.js 入口加载七种数据库和两种只读网络驱动。SDK 不依赖 SoduWork、Hub、DSH 或 Cordis。宿主或应用自行完成授权、确认、事务决策、审计和重试判断。驱动使用应用提供的账号，数据库或服务按账号权限执行。

## 离线开始

将完整压缩包解压到空的 `connector-sdk` 目录。用 Node.js 24 在该目录运行 `node connector-sdk/example.cjs`，本机完成驱动发现与声明检查。网络驱动已随包附带依赖。数据库驱动另需 Python 3.11+，SQLite 只需标准库。若默认解释器过旧，可传第二个参数 `{ python: '/absolute/path/to/python3' }`。远程数据库还需在该解释器中安装对应驱动。

下面的代码在解压目录旁的可信服务端运行。将 `APP_DATABASE` 设为含有 `orders` 表的本机 SQLite 文件绝对路径。由应用在调用前判断业务身份和订单归属。

```js
const { connect, drivers } = require('./connector-sdk');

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

## 应用和 Agent 适配器

| 接口 | 作用 |
|---|---|
| `drivers()` | 离线列出支持的驱动、连接字段名称、事务和 SQL 能力。只代表驱动能力 |
| `connect(settings)` | 数据库使用 `provider`、`env`。REST 和 MCP 使用 `declaration`、`target`、`credential`，MCP 另需 `catalog` 和必要的 `mirrors`。声明和目录以原始 JSON 字节传入。两种配置不可混用 |
| `capabilities()` | 返回 `driver`、`transactions`、`querySql` 和 `writes`。连接能力与实际账号权限分开 |
| `await listTools()` | 按名称发现操作与输入 Schema。使用声明中的参数名，不要推测 HTTP 参数名 |
| `await health()` | 核对 `verificationScope`、`connectivityTested` 和 `authenticationTested`。网络声明只做本地配置检查 |
| `await call(name, args)` | 执行已选择的操作。保留各工具原有返回结构。按错误的 `code` 处理，`OUTCOME_UNKNOWN` 需要先核对目标系统 |
| `await close()` | 释放当前连接。关闭后新请求返回 `CLOSED`。挂起事务会中止，已提交的操作不会撤销 |

数据库适配器从 `listTools()` 读取 `execution`，用 `execution.operations[operation]` 中的 `required`、`optional`、`modes` 判断变更需要哪些参数、能否加入调用方事务。不要从描述文案推断，也不要自动切换提交方式。`query_sql` 通过 `execution.query` 提供 SQL 方言、语法类型和上限。详见[执行方式与查询示例](../connector-runtime/README.zh-CN.md#供调用方发现的执行方式)。

- `writes = explicit` 适用于 SQLite、PostgreSQL、MySQL。用 `await db.begin()` 开启事务，逐项调用 `tx.call('database_change', change)`，显式提交或回滚。单项独立变更使用 `db.autocommit(change)`。只读 SQL 使用 `query_sql`。
- `writes = native` 适用于 Redis、MongoDB、ClickHouse、Elasticsearch。按驱动使用 `db.call('database_change', change)`，不提供统一的多步回滚。
- `writes = none` 适用于 `rest.http/1` 和 `mcp.http/1`。目前限公开 HTTPS、个人 Bearer 凭据和受支持的只读声明。受管双凭据和浏览器不在此包范围内。

配置、目标、目录和账号由可信代码保管，不能作为模型输入。不要将本包放入浏览器静态资源。新 Agent 底座可通过自己的适配器调用这些接口。受管调用沿用各自宿主的授权与审批流程。

## 进一步接入

仓库中的 [数据库与升级指南](../connector-runtime/README.zh-CN.md) 和 [网络接入说明](../connector-network-runtime/README.zh-CN.md) 也在解压目录内。两个子目录可单独使用。包根目录的 `versions.json` 记录版本，`SHA256SUMS` 用于与可信交付渠道核对文件完整性。
