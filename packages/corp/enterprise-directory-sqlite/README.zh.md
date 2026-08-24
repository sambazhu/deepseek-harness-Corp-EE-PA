# dsh-enterprise-directory-sqlite

[English](README.md) | 中文

`ctx.enterpriseDirectory` 的 SQLite provider。Schema 版本 4 维护独立的单调版本数据库，使用前校验 application id，启用外键和持久化日志，把已认证员工资料快照与授权角色分开持久化，记录每名员工在每个渠道的唯一账号以及激活后的永久所有权，并把每个员工助理工作区固定派生为 `<tenantRoot>/<employeeId>/workspace`。渠道绑定与 Session 所有权会原子发布，入站消息处理通过持久回执状态转换记录。

启动协调只删除没有物化 Session 的未发布预留。如果待提交预留已经存在持久化 Session，启动会失败并要求运维协调，不猜测所有权是否已经提交。

## 模型体验

无，因为该 provider 只负责 Host 持久化。

#### KV Cache 影响

无。

## 已知限制与后续工作

- 预发布阶段不提供 schema 迁移；任何非当前版本都会被拒绝。
- 第一版只支持单进程。标识符和比较并设置记录为后续多进程租约保留了演进空间。
