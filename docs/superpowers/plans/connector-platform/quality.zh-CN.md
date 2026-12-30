[English](quality.md) · [总体设计](README.zh-CN.md) · [逐项清单](builtin-inventory.md) · [测试记录](verification.md)

# P1.9 内置连接器质量分级

**只有经过人工业务验收的只读工具才能作为已验证能力推荐。** 账号授权、配置就绪、身份探测、模板代码审核和业务验收各自独立。质量记录不会启用连接、扩大权限、替用户确认写入或把凭据交给模型。

## 如何看目录

| 状态 | 初始数量 | 产品行为 |
|---|---:|---|
| 已验证 | 0 | 仅推荐默认列出的连接器中 `verifiedTools` 指定的只读工具。即使有一项通过，也不能推断其他工具、租户或写操作通过。 |
| 试验中 | 6 | Gmail、Google Drive、Jira、HubSpot、MySQL、MongoDB 的 [10 个只读工具](builtins.zh-CN.md)通过合成试验，尚无本次可核实的真实业务验收。 |
| 待验证 | 53 | 允许主动选择。没有足够证据，不进入重点推荐。 |
| 目录已停用 | 0 | 暂停以该内置模板新增连接和授权。仍可管理、使用、导出和撤销已有连接。 |

默认收起是独立的展示选项。可灵、Runway、火山方舟和 ElevenLabs 属于 53 项待验证中的 4 项。桌面可按名称搜索，Hub 在「能力目录 → 连接器」提供「已收起」、各分级及搜索。默认目录中的 61 项由 55 个内置连接器及另外 6 个系统模板组成。原生平台和企业自建服务不纳入这 59 项分级。

## 确定复测范围

在仓库根目录运行以下命令。第一条列出仍可验收的试点工具，包含数据库组的只读试点。第二条以本机已有的 Git 提交为基线，比较工作区的驱动、提供方定义、适配器及 SDK 变更。将 `origin/main` 换成上次验收的提交即可检查两个版本间的影响。

```sh
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --pilots
python3 -I -B -S tools/contracts/connector-read/builtin_governance.py --since origin/main
```

结果只列出公开的工具清单、复测原因和核对要求。共享实现的变更会列出整个相关组。比较包括已暂存、未暂存和未被忽略的新文件。工具无法发现服务端行为、实际账号权限或部署环境的变更，空结果也需要人工确认。两条命令均不读取账号、不执行工具、不更新验收状态。

## 准备真实业务验收

仅在系统所有者已批准的范围内使用专用测试账号和可控数据。开始前明确服务、操作、范围和接收方。未获许可时只做离线试验。不要把密码、验证码、令牌、网址、账号、原始响应或截图写入表单或仓库。

在仓库根目录运行以下命令。命令只生成和校验本地文件。请使用新的输出文件名，避免覆盖已填表单。Windows 可替换为 Python 3 的完整路径。

```sh
python3 -I -B tools/contracts/connector-read/builtin_quality.py --draft jira > jira-form.json
python3 -I -B tools/contracts/connector-read/builtin_quality.py --review jira-form.json
```

初始表单会被第二条命令拒绝。保留 `provider` 和 `revision`，在 `tools` 中只留下实际验收通过的工具。候选包含传统只读路径，可能多于试验适配器开放的范围。每一项保留的工具都要通过下列检查，未完成请保留 false。

| 检查 | 通过条件 |
|---|---|
| authorized | 获得测试许可，验证实际身份、最小权限及目标范围。 |
| businessRead | 实际读取受控记录，对照预期结果，测试适用的空结果、翻页或详情。连接探测和列工具不能代替业务读取。 |
| fieldScope | 复核 Agent 实际收到的字段、引用、错误和记录，确保没有越权数据或凭据。 |
| denial | 在已批准的受控用例中，未授权的目标、工具或字段被拒绝。 |
| revocation | 撤权后新请求和缓存复用均失效，迟到结果不再交给 Agent。 |

五项全部通过后填 `environment=live`、实际日期 `testedOn`（YYYY-MM-DD）和匿名复核编号 `review`（QA- 加最多 12 位正整数）。编号仅索引组织内部的受控验收记录。**校验命令不能核实人的陈述**，不会访问外部系统、更新质量记录或自动发布。审核人还要核实测试版本、许可、真实执行路径和脱敏证据。

## 发布与回退

1. 独立复核通过后，由维护者在[随包记录](../../../../skills/mcp-tools/connectors/quality.json)的 `providers.<id>.acceptance` 下放入已核准表单。保留原有 `pilot` 和 `listed`。只有验收范围内的工具可推荐。需要隐藏默认展示时使用 `listed=false`。
2. 停止新增时移除该项的 `acceptance`，设置 `disabled=true`。恢复时去掉此标记。恢复展示不会恢复已移除的验收记录。需立即阻断在用账号时另行撤销授权或禁用账号。重新导入会创建新实例，受停用限制。
3. 从根目录重新生成离线作者目录，检查清单差异并纳入同次代码审核。使用新文件进行比较，确认差异后再更新 [builtin-inventory.md](builtin-inventory.md)。

```sh
node tools/build-connector-catalog.cjs
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --markdown
node tools/build-connector-catalog.cjs --check
python3 -I -B tools/contracts/connector-read/builtin_inventory.py --check
```

生成器使用 Node 和 Python 3 标准库。Hub 和本机 Runner 读取各自随包的记录，离线作者目录只携带公开状态和工具范围。部署时同步更新客户端、Hub、Runner 并重启。旧版本不会自动获得新策略。提供方定义变更导致摘要不匹配时，失效的声明不能保持已验证，发布检查会拒绝差异。驱动实现、权限或真实上游行为变化时需主动撤下原记录并复测，摘要只覆盖规范化的提供方定义。

本阶段未引入在线审批数据库。企业托管 MCP 及网页发布仍走原审核流程。后续 DSH 与 Cordis 可以直接消费同一份公开质量元数据，调用权限仍由宿主核对。
