# dsh-enterprise-identity

[English](README.md) | 中文

供可信 Web、企微、目录、会话和管理插件共享的企业身份值。内部 `employeeId` 是不透明 UUID；OIDC subject 或企微账号只表示为 `EnterpriseIdentitySubject` 绑定，绝不直接成为路径、Session id 或授权角色。

`EnterprisePrincipal` 是目录解析后的可信结果。渠道适配器从已认证的传输数据构造外部身份，交给目录解析，再把返回的 principal 传给企业服务。员工展示资料以及后续可能加入模型上下文的员工信息均为独立的非授权数据。

## 模型体验

无，因为身份与授权值保留在 Host 控制平面，不写入提示词。

#### KV Cache 影响

无。

## 已知限制与后续工作

- 第一版内部实体使用目录生成的 UUID，身份提供方、渠道和模型策略使用部署内符号 id。
- 组织属性和模型可见员工上下文暂缓，待其数据源、刷新行为和 Session 日志规则确定后实现。
