# 构建并验证连接器候选包

[English](README.md) · **简体中文**

在仓库根目录使用 Python 3.11 或更高版本、Node.js 24 和已按锁文件安装的 `client/node_modules`。[作者工具包](../contracts/connector-read/kit/README.zh-CN.md)与[独立 SDK](../connector-sdk/README.zh-CN.md)沿用各自的构建脚本。默认命令无需账号、数据库服务、网络或额外的 Python 依赖。

```sh
python3 -I -B -S tools/connector-delivery/build.py outputs/connector-candidate
```

每次指定一个新目录。脚本对两次构建结果逐字节比较，核对包内校验清单后分别解压到空目录。作者工具包使用合成数据生成受管 PPM 声明并回放四次读取。独立 SDK 拒绝该声明，个人凭据无法满足受管 PPM 同时要求的组织授权和个人授权。其余示例检查本机 REST 配置、SQLite 事务和插件调用。全程未调用真实 PPM 或模型。

| 产物 | 用法 |
| --- | --- |
| 作者工具包 ZIP | 文件名包含声明 API 版本与摘要前缀。作者工具包没有独立包版本。 |
| SDK ZIP | 文件名包含 SDK 版本与摘要前缀。将完整包解压到另一个空目录。 |
| `compatibility.json` | 核对文件名、声明与报告格式、组件版本、数据库最低 Python 版本和驱动名称。PPM 的适用范围只针对随包合成案例。 |
| `SHA256SUMS` | 使用可信来源提供的校验清单验证两个 ZIP 和清单文件。例如在输出目录执行 `shasum -a 256 -c SHA256SUMS`。 |

本机构建的候选包尚未签名。校验值可用于检查内容有无变动，不能证明发布者身份。命令不会发布文件或授予访问权限。请勿将生成物提交到 Git。

## 复测

Linux 桌面端到端任务运行下列离线回归，比较不同目录生成的完整候选包，核对损坏归档会被拒绝，已有输出不会被覆盖。

```sh
python3 -I -B -S tools/connector-delivery/test_delivery.py
```

## 可选的数据库实测

使用 macOS 或 Linux 普通用户，在所选 Python 环境中安装待测数据库的驱动。版本取自 [Runner 依赖清单](../../hub-backend/requirements-runner.txt)，也可在 SDK 解压目录中的 `connector-runtime/requirements-network.txt` 查阅。

| 数据库 | 本机测试程序 | Python 驱动 |
| --- | --- | --- |
| PostgreSQL | `--pg-bin` 指向同时包含 `initdb`、`postgres`、`psql` 的目录 | `pg8000` |
| MySQL | `--mysqld` 指向完整 MySQL 发行包中的服务端可执行文件 | `PyMySQL[rsa]` 和 `cryptography` |

将示例路径替换为可信的本机程序。两个参数可以同时使用，只测一个数据库时去掉另一个参数。请将 `TMPDIR` 设为较短的路径，避免仓库层级过深导致 Unix 套接字路径超长。交付目录可另行指定。

```sh
TMPDIR=/tmp python3 -I -B -S tools/connector-delivery/build.py outputs/connector-native \
  --pg-bin /path/to/postgresql/bin --mysqld /path/to/mysql/bin/mysqld
```

[数据库测试](../connector-runtime/test_live.py)使用解压后的 SDK 验证数据库原生权限、查询、事务可见性、回滚、提交与撤权。测试在私有临时目录创建新实例，仅监听本机回环地址，使用合成数据，结束时清理。无需提供凭据、已有数据目录或服务地址。实测失败会停止交付。兼容性清单只描述包的能力，不含本机实测结果。
