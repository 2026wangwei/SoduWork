# SoduWork 连接器开发包 0.2.0

**简体中文** · [English](README.md)

独立即用服务端和可信插件可用一个 Node.js 入口加载七种数据库和两种只读网络驱动。SDK 不依赖 SoduWork、Hub、DSH 或 Cordis。宿主或应用自行完成授权、确认、事务决策、审计和重试判断。驱动使用应用提供的账号，数据库或服务按账号权限执行。

## 离线开始

将完整压缩包解压到空的 `connector-sdk` 目录。用 Node.js 24 在该目录运行 `node connector-sdk/example.cjs`，本机完成驱动发现与声明检查。网络驱动已随包附带依赖。数据库驱动另需 Python 3.11+，SQLite 只需标准库。若默认解释器过旧，可传第二个参数 `{ python: '/absolute/path/to/python3' }`。远程数据库还需在该解释器中安装对应驱动。

下面的代码在解压目录旁的可信服务端运行。将 `APP_DATABASE` 设为含有 `orders` 表的本机 SQLite 文件绝对路径。由应用在调用前判断业务身份和订单归属。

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

## 只补问缺少的数据库配置

0.2.0 为七种数据库新增两个同步配置接口，0.1.0 的 `drivers()` 和 `connect()` 用法仍然有效。需要兼容旧包时，先检查新接口是否存在。

```js
const { describeConnection, validateConfig } = require('./connector-sdk');
const draft = { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'orders', MYSQL_USER: 'reader' };
const { fields } = describeConnection('mysql');
const { ok, missing, invalid } = validateConfig('mysql', draft);
const questions = fields.filter(field => missing.includes(field.key));
// Only MYSQL_PASSWORD is missing. MYSQL_PORT defaults to "3306".
```

调用方在可信进程中保管草稿，读取字段的 `key`、`required`、`type`、`secret` 和可选的 `pattern`、`default`，用于解析本机答复。字段值均为字符串，布尔选项使用 `"true"` 或 `"false"`。密钥通过本机私密输入收集。整份草稿都应避开模型消息和日志。

每次补填后重新检查。上例只缺密码，端口沿用默认值。`missing` 也包含有条件必填的字段，例如提供 Redis ACL 用户名后缺少的密码。`invalid` 用已知字段名和 `INVALID_VALUE` 或 `CONFLICT` 标明格式错误或选项冲突。未知字段统一返回 `{ field: null, code: 'UNKNOWN_FIELD' }`。结果不回显提交值或未知字段名。传入不支持的驱动（包括两种 HTTP 驱动）或配置对象结构无效时抛出 `INVALID_REQUEST`。

`ok` 只表示本机字段校验通过。两个接口不会启动 Python、打开数据库或验证凭据。配置齐全后，将草稿作为 `env` 交给 `connect`，需要试连时调用 `health()`。

## 应用和 Agent 适配器

| 接口 | 作用 |
|---|---|
| `drivers()` | 离线列出支持的驱动、连接字段名称、事务和 SQL 能力。只代表驱动能力 |
| `describeTools(driver)` | 无需凭据、Python 或数据库连接即可读取数据库工具名、描述、输入结构、只读提示和执行模式。写操作可按 `operationModes` 区分。REST 和 MCP 的工具取决于具体声明 |
| `connect(settings)` | 数据库使用 `provider`、`env`。REST 和 MCP 使用 `declaration`、`target`、`credential`，MCP 另需 `catalog` 和必要的 `mirrors`。声明和目录以原始 JSON 字节传入。两种配置不可混用 |
| `capabilities()` | 返回 `driver`、`transactions`、`querySql` 和 `writes`。连接能力与实际账号权限分开 |
| `await listTools()` | 按名称发现操作与输入 Schema。使用声明中的参数名，不要推测 HTTP 参数名 |
| `await db.validateQuery(args)` | 使用支持自定义 SQL 的数据库连接做本地预检。SQLite 仅检查开头和参数等，MySQL 和 PostgreSQL 可离线编译。表、权限和行级安全策略仍由执行时核实 |
| `await health()` | 核对 `verificationScope`、`connectivityTested` 和 `authenticationTested`。网络声明只做本地配置检查 |
| `await call(name, args)` | 执行已选择的操作。保留各工具原有返回结构。按错误的 `code` 处理，`OUTCOME_UNKNOWN` 需要先核对目标系统 |
| `await close()` | 释放当前连接。关闭后新请求返回 `CLOSED`。挂起事务会中止，已提交的操作不会撤销 |

例如，`describeTools('mysql').find(t => t.name === 'database_change').operationModes.update` 可查询驱动支持的更新方式。账号实际权限仍需单独确认。数据库连接缓存首次成功取得的工具清单，每次返回独立副本。首次失败后可以重试。

数据库适配器从 `listTools()` 读取 `execution`，用 `execution.operations[operation]` 中的 `required`、`optional`、`modes` 判断变更需要哪些参数、能否加入调用方事务。不要从描述文案推断，也不要自动切换提交方式。`query_sql` 通过 `execution.query` 提供 SQL 方言、语法类型和上限。详见[执行方式与查询示例](../connector-runtime/README.zh-CN.md#供调用方发现的执行方式)。

- `writes = explicit` 适用于 SQLite、PostgreSQL、MySQL。用 `await db.begin()` 开启事务，逐项调用 `tx.call('database_change', change)`，显式提交或回滚。单项独立变更使用 `db.autocommit(change)`。`query_sql` 的 `execution.modes` 包含 `transaction` 时，使用 `tx.call('query_sql', args)` 在同一连接上查询未提交的变更。各驱动的事务限制见[数据库指南](../connector-runtime/README.zh-CN.md)。
- `writes = native` 适用于 Redis、MongoDB、ClickHouse、Elasticsearch。按驱动使用 `db.call('database_change', change)`，不提供统一的多步回滚。
- `writes = none` 适用于 `rest.http/1` 和 `mcp.http/1`。目前限公开 HTTPS、个人 Bearer 凭据和受支持的只读声明。受管双凭据和浏览器不在此包范围内。

配置、目标、目录和账号由可信代码保管，不能作为模型输入。不要将本包放入浏览器静态资源。新 Agent 底座可通过自己的适配器调用这些接口。受管调用沿用各自宿主的授权与审批流程。

## 进一步接入

仓库中的 [数据库与升级指南](../connector-runtime/README.zh-CN.md) 和 [网络接入说明](../connector-network-runtime/README.zh-CN.md) 也在解压目录内。两个子目录可单独使用。包根目录的 `versions.json` 记录版本，`SHA256SUMS` 用于与可信交付渠道核对文件完整性。
