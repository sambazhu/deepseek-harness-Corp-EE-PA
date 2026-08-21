# @deepseek-ai/dsh-sandbox-local

[English](README.md) | 中文

[`dsh-sandbox`](../sandbox/) seam 的本地实现。它选择并缓存一个平台 runner：Linux 优先选择可工作的 `bwrap`，否则选择 Landlock；macOS 使用 Seatbelt；Windows 使用 ACL 受限令牌 runner。多个候选项会按顺序探测，只有一个候选项时则直接选择。

包根目录导出默认及命名的 `LocalSandboxProvider` 插件和 `Config`；平台 profile builder 仍为内部实现。

不受支持的平台和不可用 runner 会以 `SANDBOX_UNAVAILABLE` 拒绝执行；执行绝不会静默回退为不受限制。每次包装都携带结构化 runner 失败规则，使消费方能够区分损坏的沙箱与命令失败。[沙箱 Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) 负责说明选择依据与 profile 差异。

策略逐调用传入；提供方只存储机制与缓存的 runner 结论。每次包装都会报告强制执行完整度，以及后端专用的拒绝签名和 runner 失败规则。Landlock 只有在退出码为 125，且仅排除完全匹配的部分强制执行通知后仍存在一行 `landlock-run:` 致命诊断时，才判定 runner 失败；携带该通知的子进程即使以 1、2 或 125 退出，也仍按子进程结果处理。Bubblewrap 和 Seatbelt 仍仅依据签名，因为两者的公开约定均未保留 launcher 失败状态。消费方会直接 spawn 返回的 argv，因此 runner 缺失或不可执行属于带外 spawn 失败，而成功启动的子进程以 126 或 127 退出时仍按普通结果处理。`runnerCommand` 会跳过探测，并要求为自定义 runner 自身的致命方言提供一个或多个非空、单行、不区分大小写的 `runnerFailureSignatures` 条目。由于其机制未知，它会同时携带两种 Linux 拒绝方言。`probeTimeoutMs` 限定功能探测的时长。[沙箱 Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) 负责说明选择与失败语义。

Seatbelt profile 默认允许，但带 `(deny file-write*)` 和写入 allow-list，因此恰好约束相应模式承诺的文件操作：`read-only` 只授予 `/dev/null` 字面路径；`workspace-write` 另加工作区根目录、`/tmp` 和逐用户 darwin 临时目录（`os.tmpdir()`，即平台供 mkstemp 家族工具使用的真实临时区域）。每个根目录都经过规范化，因为 Seatbelt 匹配解析后的路径（`/tmp` 就是 `/private/tmp`）。Apple 将 `sandbox-exec` CLI（命令行界面）标为 deprecated，但所有 macOS 系统仍会提供它；若情况发生变化，功能探测会使执行被拒绝。

部署加固（Linux，通过 `hardening.tenantRoot` 显式开启）为多租户宿主扩展 bwrap 档。开启后，每次包装都会创建严格的 user 与 PID namespace、丢弃所有 capability、只为沙箱的 PID namespace 挂载 procfs，并共享网络命名空间，除非配置 `unshareNet: false`——没有回环、DNS 或抽象 unix socket，沙箱因此无法访问宿主自身的服务；环境被清理为从提供方进程复制的 `envWhitelist` 名称、`envValues` 固定键值，以及提供方自有的 `HOME`（工作区根目录）、`USER`（租户 id）和 `TMPDIR`（`/tmp`）；租户根目录与每个 `maskPaths` 条目都被空只读 tmpfs 掩码——即使通过 `/proc/<pid>/root`，兄弟租户也不可见。租户 id 是租户根目录与策略工作区根目录之间的第一个路径段，必须匹配 `tenantIdPattern`；工作区不在租户根目录之下时，该调用作为路由缺陷失败。

`systemdRun` 资源上限把 bwrap 包进名为 `dsh-bwrap-<tenant>-…` 的临时 `systemd-run --scope`，并在包装规则中追加该 scope 的失败方言；`memoryMax` 映射到不限制 swap 的 `MemoryMax`，`memorySwapMax` 则独立映射到 `MemorySwapMax`（`'0'` 会禁用该 scope 的 swap）。每个配置值必须是有限值。runner 启动前，scope 内的守卫会读取对应的 cgroup v2 `memory.max`、`memory.swap.max`、`cpu.max` 或 `pids.max` 文件；controller 缺失、文件不可读或值仍为无限时拒绝执行。期限仍由各 executor 负责。多租户部署使用专用的非 root OS 账号运行 harness；`systemdRun.user: true` 还要求可用的逐用户 manager，并委派每个已配置的 controller；使用系统 manager 则必须获得显式授权。加固态下链条只剩 bwrap——Landlock 无法表达这些保证——且 bwrap 探针运行完整的生产前缀，因此无法启动加固 profile 的宿主会在选择阶段被拒绝执行。配置任何其他加固字段而不提供 `tenantRoot` 会在构造期失败。

Windows 档为每个工作区保留一个确定性写入 SID 和常驻 ACE，但为每个活跃的会话/工作区对分配一个随机私有临时目录，以及不同的 SID 和可撤销 ACE。因此，共享工作区的会话会共享预期的写权限，却不会继承彼此的临时目录权限。新的提供方总会选择新的临时路径和 SID，因此崩溃残留既无法阻止恢复的会话，也无法向其授权；runner 会为无 agent（智能体）的调用提供同样的逐调用隔离。如果工作区等于或包含平台临时根目录，调用会在任何 ACL 改动发生前失败，因为否则其可继承的工作区 ACE 会延伸到每个私有临时子目录。

[`@deepseek-ai/node-addon-landlock-run`](https://www.npmjs.com/package/@deepseek-ai/node-addon-landlock-run) 提供平台 launcher、功能探测和 CLI 参数词汇。该提供方只负责模式到授权的映射与 runner 选择。把路径解析和探测解析保留在带版本的 binary 中，可防止约定漂移。

```yaml
- id: sandbox
  name: '@deepseek-ai/dsh-sandbox-local'
```

消费方：[`@deepseek-ai/dsh-bash-sandbox`](../../shell/bash-sandbox/)；可运行的默认组合见 [acp-agent 示例](../../../examples/acp-agent/)。

## 模型体验

通过 [`dsh-bash-sandbox`](../../shell/bash-sandbox/README.md) 和 [`dsh-tool-bash`](../../shell/tool-bash/README.md) 间接影响；它们渲染该提供方的强制执行与拒绝事实，而 [`dsh-sandbox`](../sandbox/README.md) seam 负责定义 `SANDBOX_UNAVAILABLE` 文本，runner 选择与 profile 则不进入上下文。

#### KV Cache 影响

不会直接使 KV Cache 失效；请求前缀变更由上述消费方负责。

## 已知限制与暂缓事项

- **Windows ACL 只能实现部分强制执行**：受限令牌必须保留 Everyone 以完成进程初始化，因此授予 Everyone 写访问的外部对象仍可写；NTFS 硬链接也会使工作区路径与外部路径指向同一个文件对象。提供方报告 `enforcement: 'partial'`，而不会把该边界夸大为完整强制执行。
- **Landlock 可能只实现部分强制执行**：较旧且受支持的内核 ABI 只能限制自身公开的访问类别，因此报告 `enforcement: 'partial'`，不会夸大为完整强制执行。
- **Seatbelt 依赖已弃用的 `sandbox-exec`**：macOS 仍会提供它，但若 Apple 移除该私有策略引擎，该提供方无法替换或探测。
- **runner 选择在提供方生命周期内缓存**：安装、移除或修复 runner 后，必须重载插件才能改变选择。
- **`runnerCommand` 是操作方断言**：配置的自定义 runner 会跳过功能探测，并假定它诚实实现与 bwrap 兼容的 profile；如果它本身是 Bash 脚本，其解释器启动发生在该脚本施加约束之前。
- **加固只约束被包装的命令**：settings、storages 与凭据仍是进程级的，harness 自身运行在沙箱之外；租户边界约束的是被包装命令可触达的范围，而技能由工具消费方在宿主侧读取，无需挂进沙箱。
