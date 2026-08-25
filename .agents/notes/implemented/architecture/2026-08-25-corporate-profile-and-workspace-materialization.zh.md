# Agent Note：企业 profile 组装与工作区创建

Status: implemented

[English](2026-08-25-corporate-profile-and-workspace-materialization.md) | 中文

## 问题

企业包此前只能通过部署专属 patch overlay 挂载。这使企业浏览器插件不在所选 profile 的安装依赖闭包中，因此即使 Host 插件已存在，Web client 仍可能缺少员工控件。部署还需要单独添加 logger exporter 才能看到运行时警告。目录只记录规范员工 workspace 路径而不创建目录，导致首次沙箱命令可能在沙箱 runner 启动前失败。

## 决策

交付 `@deepseek-ai/dsh-corporate-employee`，作为新的安装内置 `corporate` profile 的第三层，位于 `dsh-base` 与 `dsh-web-app` 之后。该组合包插入 UMS、目录、模型策略、授权会话、员工 Web 与企微条目，以及 console logger exporter。其 manifest 直接声明每个已挂载 Host 和浏览器包，使安装后备目录成为两侧权威的解析依赖闭包。会随部署变化的端点、凭据引用、租户根、助理 profile 与模型选择继续作为 Loader 配置值，由启动环境或更高 patch 层提供。

SQLite 目录 provider 会在发布新的助理分配记录前，于分配事务中创建 `<tenantRoot>/<employeeId>/workspace`。租户根、员工目录和 workspace 必须是真实目录，不能是符号链接或其他文件类型。员工目录与 workspace 的权限会规范为 `0700`。重复执行已有分配会重建缺失的规范 workspace；持久化路径位于当前租户根之外时则 fail-closed。文件系统失败会中止外围数据库事务，因此不可用分配不会变为可见。

## 考虑过的方案

**保留部署专属 overlay。** 不采用，因为 patch 条目不会安装它命名的包，而浏览器 roster 从所选 profile 的依赖闭包解析。

**把所有企业包加入通用 Web 组合包。** 不采用，因为个人 Web 部署不应安装或挂载企业身份、目录、渠道和凭据界面。

**在首次命令执行时延迟创建 workspace。** 不采用，因为分配发布仍会承诺一个不可用 workspace，失败发生在目录事务之外，而且 Web 与渠道入口可能观察到不同的首次使用行为。

**跟随符号链接并依赖路径规范化。** 不采用，因为管理员选择的租户根是员工分配的文件系统权限边界；链接遍历会使可变的 Host 路径在配置完成后重定向该权限。

## 结果

`dsh --profile corporate` 是受支持的完整企业组装根。全新安装无需验证专属 bridge 即可解析员工浏览器插件并输出企业运行时警告。管理员仍需在员工使用前创建助理 profile 与分配；后续管理平面将负责该生命周期。

工作区创建是幂等的，并能修复目录删除，但不会在 `tenantRoot` 变化时迁移分配。运维在切换根目录前必须协调持久化分配。某个后续数据库操作失败前，文件系统操作可能留下空的私有目录，但不会留下指向缺失或被重定向 workspace 的分配。

## 测试

目录测试覆盖首次创建、私有权限、删除修复、链接形态的租户根与员工根、非目录 workspace，以及位于配置租户根之外的持久化路径。组合包测试检查完整插入条目及其依赖闭包，然后创建真实 `corporate` profile，并从其配置锚点解析员工浏览器包。Linux 活体验证负责组装后的 UMS、Web、企微、沙箱、警告输出和浏览器 GIF 证据。

## 相关记录

[Profile 插件组合包](2026-08-05-profile-plugin-bundles.md)负责通用分层和解析机制。[集中式企业员工助理提案](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md)负责后续市场与管理阶段。
