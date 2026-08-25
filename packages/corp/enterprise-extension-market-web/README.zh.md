# dsh-enterprise-extension-market-web

[English](README.md) | 中文

`ctx.employeeExtensionMarketWeb` 在 `/corp/extensions` 提供经过认证的员工自助页面。页面列出已批准的企业 MCP 与 Skill 市场、显示当前不可变安装快照，并允许员工为管理员指定的助理 Profile 安装、升级和卸载扩展。页面只提交市场条目 ID 和安装 ID；市场服务会从内部市场重新读取所有运行字段，并重新检查助理分配所有权。

页面采用服务端渲染，无需浏览器 JavaScript。它不会呈现 MCP 端点、请求头、凭据值、Skill 正文或可执行数据。已停用和暂不支持的条目仍会展示原因，但没有安装操作。变更成功后只影响新建会话；已有会话继续使用所有权记录中的扩展 revision。

## 配置

- `assistantProfileId` 选择接收扩展 revision 的管理员助理 Profile。通常与企业 Web 工作台和企微通道配置的 Profile 相同。

## 模型体验

没有直接影响，因为页面只改变后续会话选择的 revision，模型可见的 Skill 指令和 MCP 工具由员工扩展市场运行时提供。

#### 对 KV Cache 的影响

页面不向模型请求贡献内容。新选择的 revision 可能改变后续会话稳定的工具目录或 Skill 指令。

## 已知限制与后续工作

- 页面暂不支持搜索、分页、分类筛选或批量操作。
- 认证型 MCP、旧 SSE、结构化 stdio 命令、Skill 附件和 Skill 脚本在受管运行时可用前仍会展示，但不能安装。
