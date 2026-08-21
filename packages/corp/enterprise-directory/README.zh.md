# dsh-enterprise-directory

[English](README.md) | 中文

`ctx.enterpriseDirectory` 的服务定义。它负责员工生命周期、外部身份绑定、管理员助理配置、员工助理分配、规范工作区，以及每个企业 Session 的权威所有权记录。

Agent 创建会在未发布 setup 之前预留所有权。返回的 capability 在 Agent 发布点同步提交，或在回滚时删除完全相同的预留。恢复、提示、列举、取消、检查、导出以及后续附件操作都必须先解析有效所有权，才能接触 Session 数据。

## 模型体验

无，因为目录记录属于 Host 授权与组合数据，不是提示词内容。

#### KV Cache 影响

无。

## 已知限制与后续工作

- Bot 绑定、渠道会话绑定、入站回执、扩展清单和管理员审计事件将在对应交付阶段加入此能力。
- 当前已保存配置的模型策略 id；把该策略应用到 LLM 解析属于后续企业模型控制 provider。
