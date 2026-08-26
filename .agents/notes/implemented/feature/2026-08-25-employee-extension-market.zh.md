# Agent Note: 员工扩展市场使用 Session 固定的不可变 revision

Status: implemented

[English](2026-08-25-employee-extension-market.md) | 中文

## Problem

集中式企业助理允许每名员工从一个已批准的内部市场安装 MCP 服务和 Skills。若浏览器可以提交 URL、命令、正文或路径，就会绕过来源限制。修改进程全局扩展集合还会在历史记录不变时改变正在运行和恢复的 Session；不同员工安装同一 MCP 服务器时会发生冲突；升级后废弃的 MCP 连接也会一直存活。

更完整的[集中式企业员工助理](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md)提案定义了不可变扩展 revision 和 `agent → revision → preset → global` 作用域链。本记录负责该提案中已经交付的第一版运行时。

## Decision

`@deepseek-ai/dsh-employee-extension-market` 只读取部署配置的本地 `/api/v1/mcps` 与 `/api/v1/skills` 清单。员工请求只包含本人助理 ID、类别和市场条目 ID。服务会重新读取条目并快照所有被接受的运行字段；浏览器请求绝不提供端点、传输类型、Skill 正文、可执行文件、参数或文件系统路径。市场不可用、条目停用、响应损坏或运行时不支持都会在持久状态改变前失败。

目录列表把空白可选展示文本视为缺省。ID 和名称有效的损坏列表记录仍会以不兼容状态显示；缺少可用身份的记录会被跳过，并输出不含字段值的警告，因此一条坏数据不会移除无关的可安装条目。安装和升级始终重新读取并严格校验所选详情，列表容错不会把损坏的运行字段写入不可变 revision。

`@deepseek-ai/dsh-enterprise-extension-market-web` 提供经过认证的 `/corp/extensions` 页面。它根据管理员指定的助理 Profile 解析员工分配，只呈现展示元数据与兼容性，并只提交不透明市场 ID 或安装 ID。HTML 中没有 MCP 端点、请求头、凭据值、Skill 正文或可执行数据。标准企业 Web shell 链接该页面，市场 provider 从不可变启动环境快照解析 `DSH_CORP_EXTENSION_MARKET_BASE_URL`。

目录 SQLite schema 版本 5 在 `employee_extension_revisions` 与有序 `employee_extension_installations` 中存储完整不可变快照。发布时对 `employee_assistants.extension_revision_id` 执行 compare-and-swap；并发安装、升级或卸载不会静默覆盖另一项结果。升级保留安装 ID，但快照重新读取的市场版本。Session 预留会把所选 revision ID 复制到 `session_ownership`，因此已有 Web 或企微 Session 在冷恢复后仍保持原组合，后续 Session 才接收新 revision。

## Runtime composition

`EnterpriseConversationService` 仍是唯一的 Agent Consumer。发布 Agent 前，它先安装管理员模型选择，再直接挂载 preset，或让市场挂载所有权记录中的 revision。缺失运行时支持或缺失 revision 会使 setup 失败、回滚所有权发布，且绝不会产生未受约束的 Agent。

一个常驻 revision scope 位于 Agent 与 preset 之间。[分层 Skill 注册表](../../implemented/architecture/2026-08-09-layered-skill-registry.md)在该 scope 注册纯正文市场 Skill，现有 MCP client 在该层注册发现到的工具。同一 revision 的 Agent 共享一个层及其 MCP 连接。该层按存活 Agent scope 引用计数：最后一个 Agent 释放时，会删除全部注册并关闭 MCP client。Subagent 继承父 Agent 的直接 revision 与 preset 组合，不会再次解析员工当前 revision。

MCP `serverName` 和 Skill 名称是市场条目 ID 的稳定 hash，不是员工控制的名称。[MCP client](2026-07-07-mcp-client-plugin.md)按注册层预留 `serverName`：同一层的重复名称仍明确失败，不同员工 revision scope 可以携带相同公开名称，且不会看到彼此的工具。

## Supported catalog records

第一版运行时接受 active、无认证的 `http` MCP 记录，其 `server_url` 必须是不带嵌入凭据的绝对 HTTP 或 HTTPS URL。市场的 `http` 传输映射到 MCP client 的 Streamable HTTP 传输。它还接受 active、非空、不超过 1 MiB、不含附件或脚本的纯正文 Skill。不支持的记录仍会向员工显示确切兼容性原因，但没有安装操作。

认证 MCP、旧 SSE、命令字符串 stdio、Skill 附件和 Skill 脚本不会被推测解释。它们的市场元数据不足以建立受管凭据字段、结构化可执行参数、制品完整性与沙箱策略。增加这些运行时必须先形成单独的已接受表示和验证路径；不得削弱浏览器只提交市场条目 ID 的规则。

## Alternatives considered

**安装变化时修改员工的存活 Agent scope。** 否决，因为当前轮次和后续冷恢复会在同一 Session 历史下得到不同工具和指令。Session 所有权固定一个不可变 revision。

**把市场条目安装为进程全局 MCP 与 Skill 插件。** 否决，因为每名员工都会看到相同注册，重复服务器 namespace 会冲突，卸载还可能删除另一名员工的能力。Revision scope 让可见性和生命周期都明确。

**检查市场 ID 后信任浏览器提交的完整运行配置。** 否决，因为修改过的请求仍可替换已批准的端点、命令、Skill 内容或路径。每次发布都由服务器重新读取并验证源记录。

**把 Skill 正文复制到员工 workspace。** 对纯正文记录予以否决，因为这会增加可能偏离 revision 的可变文件状态。不可变数据库快照直接注册进作用域 Skill 注册表。开放附件或脚本前仍需要受管文件。

**让每个历史 revision 的常驻 scope 一直保留到 Host 重启。** 否决，因为每次升级都可能无限保留空闲 MCP 连接。按存活 Agent 引用计数既保留共享，又不会保留未使用 revision。

## Consequences

- 安装、升级和卸载只影响后续 Session。新建会话是明确采用点；已有 Web 与企微会话保持可复现。
- 按仓库不提供迁移的预发布规则，SQLite 版本 5 有意拒绝更早的企业数据库。部署验证使用全新目录数据库或明确重新置备的数据库。
- 内部市场仍是准入权威，但 Harness 兼容范围小于市场可见范围。运维无需改代码即可增加记录；不支持的运行类型在其表示完成设计前不可安装。
- 被接受的 MCP 端点不可用时，revision 可能使 Agent setup 失败。`failOnStartupError` 保持 fail-closed 组合，不会静默启动缺少已安装工具的 Session。
- 活动提案对认证 MCP 凭据、受管 Skill 制品、健康投影和管理员控制台仍有价值；本 implemented 记录不取代这些后续阶段。
