# `@deepseek-ai/dsh-corporate-employee`

[English](README.md) | 中文

集中式企业员工组合包叠加在 [`dsh-base`](../base/README.md) 与 [`dsh-web-app`](../web-app/README.md) 之后。[`cordis.patch.yml`](cordis.patch.yml) 插入 UMS 认证 provider、SQLite 企业目录、管理员模型策略、已批准的员工 MCP/Skill 市场、授权会话服务、员工自有企微私聊渠道、Web 认证与工作台门面、员工 Web 控件和 console logger。组合包把这些包声明为依赖，使每个 Node 入口和 `dsh.client` 浏览器入口都能从 profile 目录经安装后备目录解析。

随发行版交付的 `corporate` profile 在两个标准 Web 层之后应用本组合包。启动前设置 `DSH_CORP_TENANT_ROOT`、`DSH_CORP_ASSISTANT_PROFILE_ID`、`DSH_CORP_MODEL_POLICY_ID`、`DSH_CORP_MODEL_PROVIDER`、`DSH_CORP_MODEL`、`DSH_CORP_EXTENSION_MARKET_BASE_URL`、`DSH_UMS_CLIENT_ID`，并配置 `DSH_UMS_BASE_URL` 或完整的两个认证端点环境变量。网关基础 URL 能派生资料端点时，完整 UMS 资料端点环境变量保持可选。Client secret 存放在 provider 默认的 `UMS_CLIENT_SECRET` 凭据引用下。`DSH_CORP_REASONING_EFFORT` 可选。市场 API 凭据引用、非标准 UMS 凭据引用或私有企微 WebSocket 端点可通过 profile patch 选择。企业数据库默认位于 Harness home 下的 `enterprise-directory.sqlite`，租户根仍是明确的部署决策。

管理员必须在员工首次发起会话前创建被引用的助理 profile、分配其模型策略并为员工完成助理分配。profile 或 home patch 层可以替换完整行配置，以设置部署专属的超时、Web cookie 策略、强化沙箱限额或 UMS 直连节点端点。运行时降级警告和企微连接失败经已挂载的 console exporter 输出到 stdout。

## 模型体验

通过插入的企业会话、扩展市场与渠道行间接产生影响：Web 和企微使用管理员选定的模型策略、已分配 agent preset 和 Session 固定的员工扩展 revision。本组合包自身不贡献提示词文本或工具 schema。

#### KV Cache 影响

无直接影响；缓存行为由已分配 preset、模型适配器和会话历史负责。

## 已知限制与暂缓事项

- **助理 profile 与员工分配由管理员预配**——后续管理平面负责其生命周期；本组合包不会从环境值推断策略或分配关系。
- **patch 会替换完整的行配置**——覆盖企业行时，必须重述部署需要保留的每个字段。
