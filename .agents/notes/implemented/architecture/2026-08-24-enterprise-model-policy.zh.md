# Agent Note：管理员拥有的企业模型策略

Status: implemented

[English](2026-08-24-enterprise-model-policy.md) | 中文

## 问题

企业 Session 所有权已经记录 `ModelPolicyId`，但首次企业微信活体部署仍需要入口专属 waterfall 选择 provider 和 model。这会使 Web 与企业微信的行为依赖组合顺序，并使员工 settings 可能影响管理员拥有的选择。

## 决策

增加 `corp/enterprise-model-policy`，作为 `ctx.enterpriseModelPolicies` 的静态 provider。部署配置把每个经过校验的策略 id 映射到 provider、model 和可选 reasoning effort。重复或格式错误的策略会在插件构造时失败；所有权中记录的未知 id 会在 Agent 创建前失败。

`ctx.enterpriseConversations` 是唯一 Consumer。它解析 `SessionOwnershipRecord` 中快照的策略，把选择传入 Agent 创建，并在未发布 setup 中安装现有逐请求模型选择监听器。因此 Web 与企业微信使用同一路由，无需修改 `agent-loop`，也不会读取进程级员工 settings。

策略 id 在运维上不可变。如果路由变化不能影响现有 Session 的冷恢复，部署应引入新 id 并把它分配给后续助理 profile。Provider 凭据保留在管理员拥有的凭据配置中，不进入目录记录或模型可见消息。

## 考虑过的方案

**保留入口默认模型 bridge。** 不采用，因为每个渠道都必须重复同一个隐式监听器及其顺序要求。

**读取个人 Models setting。** 不采用，因为员工不能控制企业 provider 端点、凭据或路由选择。

**把 provider 和 model 直接存入 Session 所有权。** 不采用，因为 `ModelPolicyId` 已经提供稳定的管理员抽象，并能避免在目录中重复 provider 专属配置。

## 结果

分配的策略缺失时，企业 Agent 创建和冷恢复会 fail-closed。首个 provider 使用静态部署配置；带审计的管理员修改界面和策略发布流程仍属于后续控制面工作。

## 测试

Provider 测试覆盖精确解析、结果副本、重复项、格式错误和未知 id。会话测试验证 create 与 resume 在发布前把配置的 provider/model 选择传给 Agent factory。

## 相关记录

[集中式企业员工助理提案](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md)负责管理员模型权限以及持久 profile 和 Session 所有权模型。
