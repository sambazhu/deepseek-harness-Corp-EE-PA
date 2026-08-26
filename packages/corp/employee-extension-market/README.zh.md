# @deepseek-ai/dsh-employee-extension-market

[English](README.md) | 中文

读取部署配置的企业 MCP 与 Skill 目录，并通过 `ctx.enterpriseDirectory` 发布不可变员工安装修订。员工请求只标识本人助理、目录类别和目录记录 id；服务会在安装或升级前从目录重新读取全部运行字段。URL、命令、传输方式、Skill 正文和执行参数都不来自浏览器请求。

## 配置

- `baseURL` 是可选的目录绝对 HTTP 或 HTTPS 基础 URL，优先于启动环境快照中的 `DSH_CORP_EXTENSION_MARKET_BASE_URL`，且不得包含凭据、查询或 fragment。两种来源至少配置一种。
- `apiKeyRef` 可选，通过 `ctx.credentials` 解析每次请求使用的 `X-API-Key`；本服务不会返回其值。
- `requestTimeoutMs` 限制完整目录请求时间，默认 10000。
- `maxResponseBytes` 限制接受的响应体大小，默认 16777216。
- `mcpToolCallTimeoutMs` 限制每次已安装 MCP 工具调用，默认 60000。

provider 只读取企业准入的本地 `/api/v1/mcps` 与 `/api/v1/skills` 清单。registry-market 候选接口不进入员工安装路径。

## 服务 API

- `listCatalog(kind)` 返回本地每条身份可识别记录的员工可见元数据；inactive 或不兼容记录也会返回，并携带明确原因。空白可选展示文本会被省略；身份有效但其余字段损坏的记录仍以不可安装状态显示，缺少可用身份的记录会被跳过，并在不记录字段值的前提下输出日志。
- `install(principal, input)` 校验助理所有权，重新读取目录记录，再原子发布一份完整替换修订。重复安装同一类别和目录 id 会保留安装 id，并快照当前目录版本。
- `remove(principal, input)` 发布不含指定安装项的新修订。早期修订继续保留，供既有 Session 恢复。
- `listInstalled(principal, assistantId)` 只返回已认证员工本人的当前不可变快照。
- `mountRevision(agentCtx, revisionId, agentPreset)` 在尚未发布的 Agent 与常驻 preset 之间组合所有权记录的 revision。同一 revision 的存活 Agent 共享 Skill/MCP 注册；最后一个 Agent 释放时会关闭该层及其 MCP 连接。

SQLite 目录对助理当前修订执行 compare-and-swap；并发写不会静默覆盖。安装操作会重新读取并严格校验一条详情记录；目录不可用或详情损坏会在修订发布前失败，因此当前安装集合保持不变。

## 兼容性

首个运行目标接受 active、无认证的 `http` MCP 记录，其端点必须是不含嵌入凭据的绝对 HTTP 或 HTTPS URL。旧式 `sse`、命令字符串形式的 `stdio` 和需认证 MCP 保持可见，但不可安装。正文不超过 1 MiB 且不带附件或脚本的 Skill 可以安装；带附件或脚本的记录要等受管物化能力完成后再开放。

## 模型体验

### 已安装扩展 revision

#### 模型看到的内容

已安装的纯正文 Skill 提供稳定的作用域 Skill 指令，已安装的 Streamable HTTP MCP 条目提供发现到的 `mcp__<serverName>__<tool>` schema。只有 Session 所有权记录指向该 revision 的 Agent 才能看到它们。

#### Token 影响

Skill 指令会把正文加入稳定 Skill 目录，每个 MCP 工具会加入发现到的 schema。只有模型调用工具时，工具结果才会增加 token。

#### KV Cache 影响

改变助理的活动 revision 只影响后续会话。同一会话内，所有权记录的 revision 会在冷恢复后保持工具 schema 和 Skill 指令稳定。

## 已知限制与延后工作

- 认证 MCP、结构化 stdio 命令、旧式 SSE 和受管 Skill 附件仍不兼容；它们不能产生部分安装。
