# REST 与 HTTP MCP 直连读取 SDK 0.1.0

**简体中文** · [English](README.md)

独立部署的即用服务端和可信插件可直接加载 SoduWork 使用的读取声明。运行只需 Node.js 24，无需启动桌面端、Hub、Runner、DSH，也无需 Python 或安装 npm 依赖。调用方负责身份核对、业务授权、账号选择、确认、审计和重试决策。外部服务按实际账号执行。声明只描述数据，不授予访问权限。

## 离线试运行

将 ZIP 解压到全新的 `network-sdk` 目录，运行 `node network-sdk/example.cjs`。示例生成临时占位凭据，在本机列出一个 REST 工具和一个 MCP 工具并检查配置。整个示例不访问外部服务。

## 接入应用

下面的代码放在与解压目录相邻的业务服务端。部署前独立核对声明、目标和业务含义。请从可信服务端配置和密钥存储中读取设置。不要从模型参数或网页请求接收目标网址、目录文件、声明或凭据。只向不受信任的调用方提供限定用途的业务函数，返回内容按外部数据处理。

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

[示例服务](example.cjs)的 `await service.status()` 使用包内样例的工具和参数，执行两次独立读取。调用前应确认用户可以接收两份结果，目标服务也要实现相应的接口。停用凭据时调用 `close()`，配置变更后重新建立连接。

| 设置 | 要求 |
|---|---|
| `declaration` | 已核对的 `soduwork.connector/v1alpha1` 声明文件原始 UTF-8 字节。使用 `rest.http/1` 或 `mcp.http/1` 和 `authNeeds: ["personalKey"]`。凭据与目标独立配置 |
| `target` | REST 使用公共 HTTPS 源地址。MCP 使用带固定路径的完整 HTTPS 地址。域名使用规范小写形式并省略默认端口。拒绝 IP 字面量、私网解析、重定向、内嵌凭据和查询串 |
| `credential` | 服务端提供的个人 Bearer 令牌，不含 `Bearer ` 前缀。使用时令牌位于进程内存，SDK 不持久化凭据 |
| `catalog` | 仅用于 MCP。提供预先独立核对的工具记录或 `{"tools":[...]}` 目录的 UTF-8 字节，覆盖声明内全部工具。远端工具记录变化时在业务调用前停止 |
| `mirrors` | 仅用于 MCP。按工具明确给出输入与 HTTP 头后缀的对应关系。示例将 `limit` 同步发到 `Mcp-Param-Limit`。不需要复制时省略。与已核对目录的要求不匹配时拒绝 |

可以直接使用作者工具包生成的声明。SDK 包内的 `examples/observatory.connector.json` 为 REST 示范。MCP 配合使用 `examples/observations.mcp.connector.json` 和 `examples/observations.tool.example.json`。本版不支持受管组织凭据、OAuth、PPM 双凭据、网页读取或写操作。

## 调用契约

- `connection.driver` 是从已验证声明中取得的只读驱动标识。
- `await connection.listTools()` 返回本地工具说明、输入和投影后输出的 Schema 副本。`await connection.health()` 只验证本机配置。二者均不发请求，配置就绪不代表远端账号可用。
- `await connection.call(name, args)` 返回 `{ rows: [...] }`，仅保留声明列出的展示字段。REST 支持固定路径 GET、有界整数查询和 JSON 列表。MCP 沿用现有 2026-07-28 无状态子集，按顺序调用 `server/discover`、`tools/list` 和至多一次 `tools/call`，支持扁平标量输入和结构化列表。没有协议降级、任意请求头或跨工具引用。
- 一次调用的全部请求共用 15 秒时限，每次响应最多 1 MiB，结果最多 100 行。`connection.close()` 取消进行中的请求并拒绝后续调用。
- 查看 `ConnectorError.code`。`INVALID_REQUEST` 或 `UNSUPPORTED` 时核对输入和接口支持范围。`NOT_ALLOWED` 时检查账号与目标。`SCHEMA_CHANGED` 时重新核对声明和目录。其他错误有 `LIMIT_EXCEEDED`、`CLOSED` 和 `FAILED`。`OUTCOME_UNKNOWN` 表示请求可能已送达，先核对结果再决定是否重试。SDK 不自动重发。

## 从源码构建

仓库内构建需要 Python 3.11+ 和在 `client` 中执行 `npm ci` 得到的锁定依赖。校验模块及许可文件与作者工具包共用同一份已审核依赖清单。请在仓库根目录运行，输出路径须尚未创建。

```sh
python3 -I -B -S tools/connector-network-runtime/build.py .local/network-sdk.zip
node --test tools/connector-network-runtime/node.test.cjs
```

测试使用 Node.js 24、Python 和 OpenSSL 命令行，在本机启动隔离 HTTPS 测试服务。临时凭据和证书均在本机生成，无需真实账号或站点。
