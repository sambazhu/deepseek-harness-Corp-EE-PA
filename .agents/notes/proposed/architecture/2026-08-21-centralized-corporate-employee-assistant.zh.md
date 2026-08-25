# Agent Note: 集中式企业员工个人助理

Status: proposed

[English](2026-08-21-centralized-corporate-employee-assistant.md) | 中文

## 问题

企业部署需要由一套集中运维的 Harness，通过经过认证的 Web 应用和企业微信 AI 机器人服务多名员工。员工需要在两个渠道使用同一套由管理员分配的助理组合、工作区、skills 和 MCP 安装项，同时让每个渠道保留独立会话。管理员负责模型提供方和凭据，并需要查看员工助理的运行情况。

当前 Web Host、API Proxy、设置、凭据、工作区和持久化都假定只有一名受信任的本地用户。Agent scope 和 preset 控制注册可见性，但不是授权边界。现有[租户沙箱强化](../../implemented/feature/2026-08-19-sandbox-tenant-hardening.md)约束 spawn 的命令，但明确保留 Host 设置、凭据、会话和其他进程服务的共享状态。因此，即使每条 shell 命令均得到正确约束，直接暴露 API Proxy 或全局挂载员工插件仍会使一名员工的请求或扩展触达另一名员工的 Host 数据。

ACP 和 SDK server 不能提供所需的产品生命周期。ACP 会话归属于一条自动化连接，SDK server 使用进程级初始化且不提供逐会话 preset 组合。企业运行时需要在任何渠道驱动 agent 前落实持久化员工归属、渠道消息去重、冷会话恢复和管理员策略。

## 提案

在独立的 `packages/corp/` 插件中增加企业控制面。Web 和企业微信作为同一员工会话服务之上的渠道适配器；两个适配器都不能直接驱动 `ctx.agents`、`ctx.sessions`、API Proxy、MCP 插件或文件系统 skill 根目录。企业包复用现有 Agent、Session、preset、tool、skill、MCP、设置、凭据、工作区和沙箱扩展点，不修改 `agent-loop`。

首个部署是在一个 Linux Host 进程中使用 SQLite 持久化企业状态。其标识和归属记录不假设只有一个进程，以便后续多进程部署无需修改渠道或员工身份即可增加租约。高可用、企业微信群聊、员工任意提供扩展来源以及 Web 对企微会话的写入不属于首个实现。

## 产品身份

| 对象 | 身份与职责 |
|---|---|
| `Employee` | 一个不透明的 branded `employeeId`、生命周期状态和非权威展示元数据。外部账号标识永远不成为路径或 Session id。 |
| `IdentityBinding` | 从永久稳定的 UMS 登录 `data.id` 或企业微信 bot/用户二元组到一个 `employeeId` 的唯一绑定。 |
| `AssistantProfile` | 管理员拥有的产品 profile，选择一个 Harness preset、一项模型策略、工具策略和渠道展示方式。 |
| `EmployeeChannelAccount` | 员工拥有的一个企业微信 AI 机器人及其凭据引用。每名员工在每个渠道最多持有一个账号，由 provider 侧验证激活身份绑定。 |
| `EmployeeAssistant` | 一名员工到一个 `AssistantProfile` 的分配，包含员工工作区和当前扩展修订。它是逻辑聚合，而不是永久运行的 agent 进程。 |
| `ConversationBinding` | 一个渠道内会话到一个 Harness `SessionId` 的映射。Web 可以创建多个绑定；企业微信私聊只有一个当前绑定，并可通过明确的新建会话操作轮换。 |
| `SessionOwnership` | 从 `SessionId` 到 `EmployeeAssistant`、渠道、工作区、preset 和扩展修订的权威映射。每次会话读取、变更、附件、导出、恢复和管理操作都检查该记录。 |
| `InboundReceipt` | 持久化的企业微信 `(botId, msgid)` 去重记录，包含准入、Session、Message 和回复状态。 |
| `EmployeeExtensionRevision` | 不可变的企业目录 skill/MCP 安装版本集合和员工凭据引用。 |

Web 和企业微信身份汇聚到 `employeeId`，但保留不同的 `ConversationBinding` 记录。它们共享同一个 `EmployeeAssistant`、工作区、profile、模型策略和扩展修订。首个企业微信适配器只接受员工私聊，并在查找或创建 Session 前拒绝群聊流量。

## 能力与包拓扑

企业代码采用仓库的 Service Definition / Service Provider / Consumer 模式：

- `corp/enterprise-identity` 定义不透明内部 id、外部身份二元组和认证主体值。`corp/enterprise-auth` 定义认证 seam，`corp/enterprise-auth-ums` 实现 UMS password grant，`corp/enterprise-web-auth` 管理不透明的服务端浏览器 Session 和请求守卫。企业微信适配器通过同一目录解析 bot/用户二元组。
- `corp/enterprise-directory` 定义员工、非权威员工资料、身份绑定、助理分配、员工渠道账号和 Session 归属操作；`corp/enterprise-directory-sqlite` 使用独立企业数据库提供这些操作，并随对应交付阶段加入会话绑定、入站回执、扩展修订和管理员角色。
- `corp/enterprise-conversation` 是唯一可以创建、恢复、输入、取消或列出员工 Session 的 Agent 消费方。`corp/enterprise-web-workbench` 从服务端 Web Session 派生员工 API 视图，在 HTTP、Typert interceptor 和 WebSocket 事件流上应用同一归属检查，并把 Web 创建委托给企业会话服务。`corp/enterprise-web-shell` 在原 Web 主界面提供员工身份、企微绑定和退出入口。
- `corp/channel-wecom` 管理官方[企业微信 AI 机器人长连接 SDK](https://github.com/WecomTeam/aibot-node-sdk)、员工机器人验证、连接健康、帧确认、去重准入、回复传输和渠道错误。`corp/enterprise-wecom-web` 管理经过认证的员工绑定页面。
- `corp/employee-extension-market` 投影企业 MCP 和 skill 目录、管理员工安装项和凭据，并在 agent setup 中组合不可变的扩展修订。
- `corp/enterprise-admin` 向管理员投影目录以及实时 Agent/Session 状态，并管理禁用、停止和分配操作。
- `bundle/corp-employee-assistant` 组装企业提供方和 Web 界面，同时保持模型适配器、AgentLoop、Session 持久化和沙箱实现可替换。

企业会话提供方只有在预留 `SessionOwnership` 后才调用 `ctx.agents.create()` 或 `ctx.agents.resume()`。Agent 创建的 `setup` 回调在发布前挂载记录的 preset 和员工扩展修订。其同步 setup commit 在同一发布点完成归属预留；失败会删除预留，既不发布员工 Session，也不发布只完成部分组合的 agent。恢复操作必须在读取持久化 Session 前确认已有归属记录。

企业归属保留在 `SessionHeader` 之外。`employeeId` 是托管授权信息，不是模型可见的会话元数据；将其加入核心 header 会改变所有上游部署的 Session 格式。`SessionOwnership` 保存重建员工组合所需的 preset 和扩展修订，并拒绝其与持久化 `agentPreset` 不一致的情况。

## Scope 与授权

目标注册链为 `agent/session → employee extension revision → assistant preset → corporate global`。现有 scope parent 机制可以提供继承的工具和提示词区段，但只有支持 scope 的注册表会参与。每个 Host 数据操作仍需明确执行 `SessionOwnership` 或员工资源归属检查；带 scope 的 Cordis 上下文永远不能证明授权。

标准工作区为 `/data/dsh/tenants/<employeeId>/workspace`，其中不透明 id 满足强化租户 id pattern。Web 和企业微信共享该工作区。spawn 的命令继续通过现有强化 bwrap profile，Host 侧 Session、附件、凭据、skill、MCP 和管理 API 则分别执行归属检查。

Web 网关把员工账号和密码直接提交到配置的 UMS 部署。它使用登录响应中永久稳定且与人员查询 id 一致的 `data.id` 作为外部 subject，并在配置允许时原子创建首个内部员工绑定。UMS access token 只保留在 provider 内部，用于人员查询、部门树查询和退出；token 刷新和 OA 浏览器登录延后。资料查询成功时，只有选中的人员 `id` 精确等于已认证 subject，才会刷新非权威目录快照；查询失败会保留上次快照，不会拒绝原本有效的登录。企业网络中的 UMS 同时存在带前缀的网关端点和无前缀的直连节点端点，因此部署可以选择网关基础 URL 或完整的认证与资料端点对，无需修改代码或增加代理。在稳定映射表交付前，UMS 错误保留原始错误码和消息。详细同步决策见 [UMS 员工与部门资料同步](../../implemented/feature/2026-08-24-ums-employee-directory-profile.md)。

Web 网关绝不信任未经服务端解析的员工 id、工作区路径、Session id 或角色。进程内不透明 cookie Session 在 HTTP 和 upgrade 分发前执行守卫，并在每次请求时重新检查员工仍为 active。连接层允许一个部署插件为每项 HTTP、Typert interceptor 和 WebSocket 请求选择 `ApiProxy` 视图；企业工作台使用该扩展点过滤 Session、搜索、工作区、附件、导出和事件，并拒绝员工访问 Host 文件、设置、凭据和模型配置。现有本地 Models 和凭据管理界面变为仅管理员可用；员工只能使用获分配 `AssistantProfile` 的 preset 和模型策略。

## 会话路由

经过认证的员工在 Web 中登记一个个人机器人。目录先预留该员工唯一的企微账号，再写入 secret。账号保持 pending，直到员工在企业微信中私聊机器人并发送短期有效的一次性命令；只有这项 provider 侧证明才会把 `[botId, from.userid]` 绑定到 UMS 认证的 `employeeId`。解除绑定后，bot id 仍保留原员工所有者，避免转移历史会话。适配器随后只接纳私聊文本消息，并在输入前写入 `InboundReceipt`。重复的已完成帧复用记录的回复状态，重复的运行中帧观察原任务，两条路径都不会再创建用户消息或模型轮次。

`EnterpriseConversationService` 解析员工分配和当前企业微信会话，创建或恢复归属 Session，并把消息插入 agent inbox。同一会话按 FIFO 顺序接纳轮次。适配器可以发布渠道进度，但持久化且已提交的 `assistant/message` 是回复权威；重连和重试永远不会把未提交的提供方 chunk 变成第二次回答。

Web 请求携带统一认证主体，通过同一会话服务处理。Web Session 与当前企业微信 Session 默认分离，因此两个渠道同时输入不会交错写入同一份 transcript。员工的 Web 会话列表投影两个渠道的归属 Session；企微 Session 在 Web 中可以查看历史但不能输入、取消、重命名、分叉、归档或回答交互请求。Web 输入始终进入 `channelId=web` 的 Session。

## 企业扩展目录

首个部署把[内部 Agent Skill 与 MCP 平台](http://192.10.50.172:8089/)配置为市场基础 URL；任何包都不硬编码该地址。平台的 registry-market 接口是候选池。企业运行时仅将本地 `/api/v1/mcps` 和 `/api/v1/skills` 清单中的 active 记录视为员工无需逐次审批即可安装的企业目录。把 registry 候选项导入这些清单仍是管理员或市场运营人员的操作。

员工安装请求只携带目录记录 id 和所需凭据值。服务端重新读取记录，确认其 active 且受支持，通过员工凭据引用存储凭据值，快照所选目录版本和运行配置，并创建新的 `EmployeeExtensionRevision`。浏览器请求不能提供 MCP URL、命令、传输方式、skill 路径或可执行参数。删除或禁用安装项也会创建修订；现有 Session 保留其记录的修订，直到明确升级或新建会话。

运行时可以执行企业目录准入且已有 Harness 适配器支持的每种传输方式。不受支持的目录传输方式保持可见并显示兼容性原因，不能产生不完整安装。市场限制来源，而不是形成逐员工审批队列。

MCP 实例使用由 `employeeId`、目录 id 和安装 id 派生的内部限定身份，使不同员工安装同名 server 时不会触发当前的进程级 `serverName` 冲突。只有该员工的 scope 获得投影后的 `mcp__<serverName>__<tool>` 名称。员工 MCP 凭据和个人企微 bot secret 位于员工拥有的凭据记录；管理员模型凭据使用独立的存储和访问策略。

Skills 遵循相同目录规则。提供方将选定版本落入受管理的员工根目录，挂载关闭默认根目录的 `dsh-skill-filesystem`，并且永远不会把任意项目、Harness home 或用户 home 文件当成员工目录内容。Skill 附件和脚本属于目录版本快照。

如果市场不可用，新安装和更新会失败且不改变当前修订。已经落盘的修订继续可用，除非本地记录的禁用或撤销阻止它们。目录同步任务向管理员投影可用性、版本和健康状态。

## 模型与管理员控制面

管理员配置模型提供方、提供方凭据、模型目录和 profile 级模型策略。员工不写入提供方端点或模型凭据。逐请求 LLM 解析继续使用现有机制，但其企业提供方根据所分配 profile 解析管理员配置，而不是读取进程级个人设置文档。

管理员投影报告每个员工助理的启用状态、已分配 profile 和 Bot、最近活动、live/idle/running/queued/failed 状态、活跃 Session 数、当前运行时长、沙箱故障、已安装扩展修订、MCP 健康和目录同步健康。查看会话内容是一项独立且经过审计的权限，而不是查看运行状态的自然结果。管理操作可以禁用员工助理、停止归属正确的实时 Session、修改未来 Session 的分配、禁用扩展或轮换企业微信绑定。

## 持久化与部署

首个提供方在企业部署状态根目录下使用独立的单调 schema SQLite 数据库。它不会向上游 Session 持久化 schema 增加企业表。企业写入使用明确的 provisioning 状态，使崩溃留下可恢复预留，而不是看似已有归属的 Session；启动协调会在接收流量前比对预留、持久化 Session 和实时 agent。

部署配置指定企业统一认证提供方、市场基础 URL 和服务凭据引用、租户根目录、企业数据库、管理员角色映射、企微渠道 profile、presets、模型策略和强化 profile。员工 bot 凭据只通过经过认证的绑定流程进入。原始 IP 地址和凭据始终是部署值。进程使用已经验证的专用 Linux 账号和强化 bwrap/systemd 配置运行。

## 交付分支与阶段

开发遵循[企业 fork 上游集成决策](../../implemented/process/2026-08-20-corporate-fork-upstream-integration.md)：产品代码绝不在 `corp/integration` 上开发，每次活体验证均指向准确的集成 OID。

1. `feat/corp-platform-foundation` 增加 branded 企业身份、SQLite 目录、归属预留、会话服务和非 Web 服务测试。
2. `feat/corp-web-ums-password-auth` 增加 UMS 密码认证、稳定 subject 绑定和受守卫的服务端 Web 登录 Session；`feat/corp-web-workbench-authz` 在其后增加员工归属的原 Web 工作台、跨渠道会话列表、员工 API 授权以及管理员管理的设置和模型界面。
3. `feat/wecom-channel` 增加一个或多个私聊 Bot 连接、持久化回执、排队、回复、重连处理和渠道诊断。
4. `feat/employee-extension-market` 增加内部 MCP/skill 目录、员工安装项、凭据引用、版本化 scope 组合和健康投影。
5. `feat/corp-admin-console` 增加员工、分配、agent 状态、Session 状态、扩展健康和运维操作，并且不依赖会话内容访问。

Web、企业微信、扩展和管理分支共享已评审的 foundation，并在代码允许时保持为兄弟功能。真实源码依赖使用仓库官方 stacked-PR 工作流。`corp/integration` 只合并已评审的功能分支头，不直接接收产品实现。

## 备选方案

**把现有 Web API Proxy 暴露给两个渠道。** 不采用，因为其 Session、工作区、设置、凭据、附件和事件投影都假定只有一名受信任的本地用户，无法建立员工归属。

**使用 ACP 或 SDK server 作为企业网关。** 不采用，因为 ACP 把新 Session 绑定到自动化连接，而 SDK server 初始化进程级 agent 选项且缺少逐 Session preset 组合。包装其中任意一个仍然需要本提案中的企业目录、授权、去重和恢复服务。

**每名员工运行一个 Host 进程。** 首个部署不采用，因为它会成倍增加插件树、模型连接、bot 路由、升级、内存和运维状态。专用进程仍是未来的隔离或扩展选项；不透明身份和目录记录不会阻止该演进。

**每名员工使用一个 preset 或 Cordis patch。** 不采用，因为 preset 是受信任的可执行组合，会作为进程常驻 scope 挂载，并非员工授权或扩展安装模型。员工选择目录项；管理员拥有 profile 和组合代码。

**把 `employeeId` 放入 `SessionHeader`。** 不采用，因为员工归属是 Host 授权而非会话历史，修改 header 会造成上游 Session 格式变更。企业目录可以在 Session 恢复前拒绝缺失或不一致的归属。

**让 Web 和企业微信隐式共享一个 Session。** 不采用，因为同时发出的提示词会使渠道顺序和回复预期交错。两个渠道共享员工助理和工作区，但保留明确的会话历史。

**允许员工提交任意 MCP URL、命令或 skill 文件。** 不采用，因为已接受的产品规则授予从企业目录自助安装的权利，而不是定义新扩展来源的权限。内部市场是准入边界。

**第一阶段支持企业微信群聊。** 不采用，因为群聊包含多个发言人，不能继承某一员工的个人工作区、凭据或扩展授权。群助理需要独立的群身份和授权决策。

## 验收标准

- 一名员工通过企业统一认证 Web 和已绑定的企业微信私聊访问同一个 `EmployeeAssistant`、工作区、profile、模型策略、MCP 安装项和 skills，而两个渠道默认创建不同的 Session；Web 列表可以读取企微历史但不能向企微 Session 写入。
- 两名员工不能通过 Web、企业微信、冷持久化或猜测标识，列出、搜索、读取、导出、恢复、输入、取消、附加或管理对方的 Session、工作区、附件、凭据、扩展修订或运行时事件。
- 重复和重放的企业微信帧只产生一条持久化用户消息和一个模型轮次；重连和 Host 重启保留回执、会话绑定、排队工作和最终回复状态。
- 企业微信群聊、未验证或不匹配的发送者、已禁用员工、连接失败的 bot 和不一致的 Session 归属记录在创建 agent 或执行命令前失败。Web 认证状态把已禁用员工报告为未认证，而不暴露目录失败。
- 员工无需逐次审批即可安装、禁用、升级和删除企业 `/api/v1/mcps` 与 `/api/v1/skills` 清单中的每项 active 且兼容的记录，但不能安装 registry 候选项、inactive 记录、任意 URL、命令、路径或不支持的传输方式。
- 两名员工可以同时安装同名 MCP，而不会发生工具名称冲突或跨员工工具可见性；员工 MCP 与 bot secret 和管理员模型凭据不会跨越各自存储，也不会进入模型可见参数。
- 管理员可以查看已定义的员工助理状态和健康字段，并执行限定范围的停止、禁用、分配和绑定操作；仅有状态访问权不会暴露会话内容。
- 只有管理员授权操作可以写入模型提供方配置和凭据，员工界面不能暴露或修改现有个人 Models 配置平面。
- 单元与集成测试覆盖身份绑定、归属执行、预留回滚、去重竞态、扩展修订组合、目录失败和重启协调。产品可见的 Web、企业微信、授权和扩展失败具有组装后的无密钥快照；GUI 变更包含浏览器 e2e 覆盖和规定的真实流程 GIF。
- 创建 `corp-verified-*` 标签前，准确 OID 的 Linux 验证覆盖两名员工、两个 Bot、两个渠道、并发轮次、重复投递、重连、重启、MCP/skill 安装、跨租户探针、凭据 canary、bwrap/systemd 配额、管理员操作以及零残留进程或 scope。

## 风险

最大风险是某个未经包装的 Host API 或全局插件绕过企业归属；scope 过滤和沙箱通过都不能弥补这种遗漏。实现必须盘点每个 Session 派生的读取和变更，包括搜索、导出、附件、subagent、队列、设置和事件流。

企业目录成为权限真源。一次错误导入可能向所有员工授予高权限 MCP 或 skill，活跃 MCP 也可以调用命令沙箱之外的服务。因此，即使员工安装无需审批，市场治理、传输支持、目录撤销和运行时健康仍由管理员负责。

版本化扩展修订增加存储和生命周期工作，但原地修改安装项会使恢复的 Session 使用不同于产生其历史记录时的工具和指令。实现前需要明确修订保留和垃圾回收策略。

单个共享 Host 集中了承载可用性和进程级影响。当前沙箱只限制受约束命令，不限制进程内渠道适配器或 MCP 网络效果。首个版本接受这种运维集中，并要求授权快速失败、有界队列、超时、连接健康和准确 OID 的 Linux 验证；多进程调度属于独立工作。
