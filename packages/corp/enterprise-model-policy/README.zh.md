# dsh-enterprise-model-policy

[English](README.md) | 中文

`ctx.enterpriseModelPolicies` 把管理员拥有的模型策略 id 解析为不可变的 provider、model 和可选 reasoning-effort 选择。`ctx.enterpriseConversations` 在创建或恢复 Agent 之前解析 Session 所有权快照中的策略，因此 Web 与企业微信使用同一管理员路由，不依赖员工 settings 或入口 waterfall。

```yaml
- id: enterprise-model-policy
  name: '@deepseek-ai/dsh-enterprise-model-policy'
  config:
    policies:
      - id: corporate-default
        provider: bailian-compatible
        model: deepseek-v4-flash-0731
        reasoningEffort: max
```

策略 id 是部署身份。重复、格式错误或未知的 id 会在 Agent 创建前失败。员工不能修改该服务，也不能提交 provider 凭据。

## 模型体验

间接影响：管理员拥有的 provider 和模型选择在请求组装前生效。

#### 对 KV Cache 的影响

该服务不增加 token 或稳定前缀；缓存行为由选中的模型适配器决定。

## 已知限制与后续工作

- 策略当前是静态部署配置。管理员 Web 修改和带审计的策略发布属于后续控制面工作。
- 现有 Session 保留创建时记录的策略 id。如果路由变化不能影响冷恢复，应引入新的 id。
