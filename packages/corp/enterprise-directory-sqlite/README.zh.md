# dsh-enterprise-directory-sqlite

[English](README.md) | 中文

`ctx.enterpriseDirectory` 的 SQLite provider。Schema 版本 5 维护独立的单调版本数据库，使用前校验 application id，启用外键和持久化日志，把已认证员工资料快照与授权角色分开持久化，原子发布不可变员工扩展 revision，记录每名员工在每个渠道的唯一账号以及激活后的永久所有权。渠道绑定与 Session 所有权会原子发布，入站消息处理通过持久回执状态转换记录。

分配助理时，provider 会在分配记录可见之前创建 `<tenantRoot>/<employeeId>/workspace`。租户根、员工目录和 workspace 都必须是真实目录，不能是符号链接或其他文件类型；员工目录与 workspace 的权限会规范为 `0700`。重复执行分配会修复缺失的规范 workspace；如果持久化分配指向配置租户根之外，则拒绝使用。

启动协调只删除没有物化 Session 的未发布预留。如果待提交预留已经存在持久化 Session，启动会失败并要求运维协调，不猜测所有权是否已经提交。

## 模型体验

无，因为该 provider 只负责 Host 持久化。

#### KV Cache 影响

无。

## 已知限制与后续工作

- 预发布阶段不提供 schema 迁移；任何非当前版本都会被拒绝。
- 第一版只支持单进程。标识符和比较并设置记录为后续多进程租约保留了演进空间。
