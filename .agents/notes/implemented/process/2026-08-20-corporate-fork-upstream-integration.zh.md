# Agent Note: 企业 fork 的 upstream 集成

Status: implemented

[English](2026-08-20-corporate-fork-upstream-integration.md) | 中文

## 问题

企业 fork 在官方仓库处于技术预览且快速变化时增加部署和提供方行为。如果把这些改动放在官方镜像上，每次 upstream 刷新都会成为双向集成。把无关定制依次堆叠，会让一项功能的冲突、测试和历史传播到后续每项功能。部署持续移动的集成分支，也无法把 Linux 结果关联到一个可复现的源码版本。

## 决策

本 fork 分离官方跟踪、定制、集成和活体验证。

- `upstream/master` 是官方真源。`origin/master` 不包含企业提交，只通过 fast-forward 随其前进。
- 每个 `feat/*` 分支只负责一项独立定制。只有代码确有依赖时，功能分支之间才建立依赖，并使用仓库的官方堆叠 PR 工作流。
- `corp/integration` 合并选定的功能分支 head，并负责 fork 专用的流程记录。不直接在该分支开发产品代码。
- upstream 变更必须先经过分析。每项功能分别刷新和验证，然后从这些已评审的 head 重建或 merge-forward `corp/integration`。
- Linux 活体验证部署集成分支的精确 commit OID。只有记录的活体检查通过后，`corp-verified-*` 标签才能标识该 OID。

可重复执行的命令、停止条件、证据记录和默认节奏由 [`dsh-sync-corporate-fork` skill（技能）](../../../skills/dsh-sync-corporate-fork/SKILL.md)负责。默认节奏是每天获取并报告 upstream 变化，每个候选发布版或至少每周刷新一次镜像，只在人工语义评审后集成，并且只部署固定的候选 OID。

已发布的功能分支可以按照[仓库历史决策](2026-08-02-native-github-stacks-and-optional-rebases.md)使用 merge-forward 或 rebase。改写远端功能分支时使用精确 lease；绝不通过改写 `origin/master` 修复分叉。

## 验证

每次刷新镜像都证明旧 `origin/master` 是选定 `upstream/master` 的祖先，并核对推送后的 OID。每次刷新功能分支都记录新旧 base、冲突、语义兼容性结论和相关本地检查。`corp/integration` 通过[推送前工作流](../../../skills/dsh-pre-push-checks/SKILL.md)执行覆盖组合差异的检查。

Linux 验证记录精确 OID 和脱敏后的环境信息，覆盖启动、升级、真实提供方路径、持久化、并发使用、租户隔离、资源上限、失败行为和回滚；验证失败的候选不打标签。

## 曾考虑的替代方案

**把企业改动合入 `origin/master`。** 不予采用，因为官方镜像会产生分叉，每次 upstream 刷新都会混合源码跟踪与产品集成。

**在最新的功能分支上累积无关改动。** 不予采用，因为提供方变更和部署加固在没有代码依赖的情况下会共用冲突解决、评审范围和发布历史。

**把每次 upstream 更新自动合入 `corp/integration`。** 不予采用，因为文本无冲突不能证明改名的包、变化的扩展点、持久化变更或部署假设仍然兼容。

**部署集成分支当前的 head。** 不予采用，因为持续移动的 ref 无法证明哪一版源码产生了 Linux 结果，也不能提供稳定的回滚目标。

## 后果

本 fork 需要维护更多 ref，并在组装候选版本前逐项评审功能。作为回报，官方镜像始终可以 fast-forward，无关冲突保持隔离，每项定制都有可评审的差异，所有活体结果和回滚目标都指向不可变的源码内容。
