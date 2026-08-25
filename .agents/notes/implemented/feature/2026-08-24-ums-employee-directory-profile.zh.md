# Agent Note：UMS 员工与部门资料同步

Status: implemented

[English](2026-08-24-ums-employee-directory-profile.md) | 中文

## 问题

企业 Web 工作台可以通过 UMS 认证员工，但最初只保留登录姓名。员工欢迎语需要可靠的一级与二级部门名称，后续管理界面还需要完整组织路径。UMS 登录响应包含稳定用户 id 和一个叶子部门名称，人员与部门树端点则提供更完整的展示资料。

部门元数据不能成为授权依据。过期或格式错误的资料响应不能改变 `employeeId`、角色、身份绑定、助理归属或工作区路由。若成功认证必须同时依赖两个可选资料端点，目录故障还会使登录服务本身正常的员工无法使用系统。

## 决策

在 UMS provider grant 中增加可选的标准化 `EnterpriseEmployeeProfile`。Password grant 成功后，provider 在内部使用 access token 按账号查询人员分页，再只选择 `id` 精确等于登录 `data.id` 的记录。该记录存在部门时，provider 查询根部门树，并生成包含 branded 部门 id、名称和正整数 provider 层级的根到叶路径。Token 只保留在 provider 及其退出闭包中，不进入 grant 资料、目录、浏览器、诊断或模型输入。

网关 `baseURL` 派生标准 token、logout、人员和根部门树路径。直连节点部署可以配置完整的认证与资料端点对。每组端点在插件装载时验证为单行 HTTP 或 HTTPS 绝对 URL，完整端点优先于派生路径。

为 `ctx.enterpriseDirectory` 增加 `getEmployeeProfile()` 和 `syncEmployeeProfile()`。SQLite provider 在独立的 `employee_profiles` 表中保存最近一次完整快照。写入要求员工为 active，且精确的已认证 `(providerId, subjectId)` 已绑定该员工。资料写入不会修改员工角色、生命周期、身份绑定、助理分配、Session 归属或工作区。预发布数据库 schema 提升到版本 4，并拒绝旧数据库，不进行静默迁移。

Web 认证 Consumer 在解析 principal 之后、发布浏览器登录之前同步 grant 中的快照。如果人员查询、部门树查询、provider 响应校验或传输失败，UMS provider 记录不含凭据的警告并省略快照；认证继续，上一次持久快照保持不变。一个经过验证、存在但不含可选值的快照仍是完整快照，会替换旧资料。

浏览器认证状态响应包含展示姓名与完整部门路径，但不包含邮箱、provider id、access token 或凭据。员工身份条在可用时显示一级与二级层级，否则回退到员工姓名或不透明 id。组织元数据不写入 Session 历史，也不进入模型上下文。

## 考虑过的方案

**只使用登录响应的叶子部门字段。** 不采用，因为它不能可靠提供一级、二级部门名称，也不能形成后续管理界面所需的完整路径。

**每次浏览器请求都查询 UMS。** 不采用，因为它会让请求守卫增加外部延迟与 token 依赖，并在 UMS 短暂故障时丢失上次已知资料。

**把部门值写入 principal 或角色。** 不采用，因为这些值是展示元数据，而 principal 是企业目录负责的授权结果。

**资料补全失败时拒绝登录。** 不采用，因为可选组织资料不应使认证可用性依赖人员和部门树端点。

## 结果

每次成功登录都可以刷新员工展示资料，而不改变授权。工作台可以显示要求的前两级部门，未来管理界面可以从企业目录读取完整路径和同步时间。资料临时失败时，展示数据可能保持旧值直到下次成功登录；因此缺少新快照通过 provider 警告体现，而不是用破坏性的空数据表示。

首个实现随登录同步，不运行后台目录任务。它不刷新 UMS token，不向员工暴露邮箱，不把部门成员关系映射为角色，也不把组织资料加入模型可见提示词。

## 测试

Provider 测试固定网关与直连端点选择、Bearer 使用、精确稳定 id 匹配、递归层级解析、可选字段标准化、全部资料失败分类以及 token 不暴露。SQLite 测试固定 schema 版本 4、持久重载、subject 归属、停用与缺失员工、完整替换、校验上限和授权不变性。Web 测试固定同步顺序、最近成功快照保留、员工响应字段和目录记录缺失拒绝。浏览器测试固定一级/二级欢迎语、回退、格式错误响应拒绝和账号操作不变。

精确 OID 的 Linux 验证必须使用真实 UAT UMS 和真实浏览器，在不记录字段值的情况下验证四条 wire 路径，检查持久资料与不变的授权记录，对已有快照注入资料端点失败，并把真实登录到工作台欢迎语录制为规定的 GUI GIF。

## 相关记录

[集中式企业员工助理提案](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md)负责更广泛的渠道、扩展市场、管理和部署设计。[企业 fork 集成决策](../process/2026-08-20-corporate-fork-upstream-integration.md)负责功能分支与精确 OID 验证策略。
