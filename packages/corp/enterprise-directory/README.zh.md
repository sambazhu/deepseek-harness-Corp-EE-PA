# dsh-enterprise-directory

[English](README.md) | 中文

`ctx.enterpriseDirectory` 的服务定义。它负责员工生命周期、非权威员工资料、外部身份绑定、管理员助理配置、员工助理分配、不可变扩展 revision、员工拥有的外部渠道账号、规范工作区、权威 Session 所有权、渠道会话绑定和入站投递回执。

`syncEmployeeProfile()` 会先确认已认证 subject 属于目标员工，再替换展示资料；它不会改变状态、角色、分配、工作区或 Session 所有权。`getEmployeeProfile()` 返回持久化的显示姓名、邮箱、叶部门、根到叶部门路径、来源提供方和同步时间。

`createEmployeeExtensionRevision()` 通过与助理分配当前 revision 的 compare-and-swap，原子发布完整不可变安装快照。Session 预留会把该 revision ID 复制到权威所有权，因此后续安装不会改变已有 Session 的组合。`getEmployeeExtensionRevision()` 返回冷恢复所需的完整运行时快照。

Agent 创建会在未发布 setup 之前预留所有权。返回的 capability 在 Agent 发布点同步提交，或在回滚时删除完全相同的预留。恢复、提示、列举、取消、检查、导出以及后续附件操作都必须先解析有效所有权，才能接触 Session 数据。

## 模型体验

无，因为目录记录属于 Host 授权与组合数据，不是提示词内容。

#### KV Cache 影响

无。

## 已知限制与后续工作

- 每名员工在每个渠道最多拥有一个账号。已激活的渠道账号 id 在解除绑定后仍保留永久首位所有者，避免转移历史会话；删除 pending 账号不会留下永久占用。
- 管理员审计事件将在对应交付阶段加入此能力。
