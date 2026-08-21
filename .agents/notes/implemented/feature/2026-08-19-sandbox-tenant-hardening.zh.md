# Agent Note: 沙箱部署加固——共享宿主上的按租户 bwrap 隔离单元

Status: implemented

[English](2026-08-19-sandbox-tenant-hardening.md) | 中文

## Problem

一台 Linux 宿主上的单个 harness 进程可以服务多个租户——每个租户一个 workspace、会话按 cwd 归属——但[沙箱决策](2026-07-06-sandbox.md)刻意把 `SandboxMode` 限定在文件效果。该词汇表之外的一切都保持环境原状，而在多租户场景下，每个环境原状维度都是跨租户通道：`read-only` 授予整个宿主文件系统的读权限，租户 A 的受约束命令可以按路径读取租户 B 的 workspace；沙箱与宿主共享网络命名空间，受约束命令可以打开 harness 自身 web API 的回环端口；子进程继承提供方进程的环境，包括宿主上的凭据；也没有任何东西按租户限制内存、CPU 或进程数。该决策留下了网络限制的开放问题（"单独的 `network_mode`，还是并入 `sandbox_mode`"）；用一个进程服务租户迫使这个问题必须有答案，却不足以成为改动模式词汇的理由——agent 自己的 web 工具仍然需要网络，因此网络姿态是部署事实，不是逐调用的策略杠杆。

## Decision

把部署加固作为 [`dsh-sandbox-local`](../../../../packages/sandbox/sandbox-local/README.md) 上可选的 `hardening` 配置落地，以 `tenantRoot` 为键。seam、`SandboxPolicy`、`ConfinedArgv` 和所有消费方都保持不动：租户身份搭策略中已有 `workspaceRoot` 的便车（租户根目录与 workspace 根目录之间的第一个路径段必须匹配 `tenantIdPattern`），提供方通过它本来就要返回的 argv 表达其余一切。

### 部署如何使用

```yaml
- id: sandbox
  name: '@deepseek-ai/dsh-sandbox-local'
  config:
    hardening:
      tenantRoot: /data/dsh/tenants            # the on/off switch; mask + routing anchor
      tenantIdPattern: '^[A-Za-z0-9_-]+$'      # tenant ids are single path segments
      maskPaths: [/var/lib/dsh]                # e.g. the harness home (settings, credentials, sessions)
      unshareNet: true                         # default under hardening
      envWhitelist: [PATH, LANG, LC_ALL, TZ, TERM]
      envValues: {}
      systemdRun: { user: true, memoryMax: 2G, memorySwapMax: '0', cpuQuota: '200%', tasksMax: '512' }
```

不配置 `hardening`——或配置段的每个字段都是默认值——提供方行为与之前逐字节一致。`tenantRoot` 是锚点字段：出现即加固生效，缺席而其他字段非默认则构造失败（"hardening requires tenantRoot"）。锚点是关键，因为 vendored 的 schemastery 会对缺失的嵌套 `z.object` 应用内部默认值后物化它，可选对象开关因此无法区分"未配置"与"配置为空"；唯一没有默认值的字段可以。

### 加固 profile 保证什么

bwrap 基础（`--ro-bind / /`、`--dev`、`--proc`、`--die-with-parent`）保留，受约束 shell 仍能看到可用的系统。每次加固执行还会使用严格的 `--unshare-user` 和 `--unshare-pid`、丢弃所有 capability，并为新的 PID namespace 挂载 procfs。无法提供这些 namespace 的宿主会被完整生产探针拒绝。在此之上，每次约束：

- **租户掩码**——租户根目录变成空 tmpfs，再 `--remount-ro`，只回绑调用者自己的 workspace：兄弟租户不只是不可写，而是在 mount namespace 中不存在。私有 PID namespace 阻止宿主进程通过 `/proc/<pid>/root` 重新引入宿主 mount namespace，user namespace 与显式 capability 丢弃则移除特权调用方的绕过路径。每个 `maskPaths` 条目获得同样的空只读 tmpfs 对（settings、credentials 和 sessions 位于任何租户之外的 harness home，掩码是受约束命令失去它们的唯一途径）。
- **网络移除**——`--unshare-net` 消除整个命名空间：没有回环、没有 DNS、没有抽象 unix socket。受约束命令无法触达宿主自身的服务；agent 自己的 web 工具在提供方进程内运行，不受影响。
- **环境底线**——`--clearenv`，然后显式 `--setenv` 对：构造时从提供方进程复制的 `envWhitelist` 名称、固定的 `envValues` 对、以及提供方持有的三元组 `HOME` = workspace 根目录、`USER` = 租户 id、`TMPDIR` = `/tmp`。`HOME`、`USER` 和 `TMPDIR` 在可配置字段中被拒绝——它们就是租户身份。`--clearenv` 必须先于每个 `--setenv`；bwrap 还会在清除后重新注入 `PWD` = cwd，即 workspace，无害。
- **资源上限**——任一有限的 `systemdRun` 配额设置后，bwrap 运行在瞬时 `systemd-run --quiet --scope --collect` 单元 `dsh-bwrap-<tenant>-<pid>-<counter>` 内，携带独立配置的 `MemoryMax`/`MemorySwapMax`/`CPUQuota`/`TasksMax` 属性。bwrap 启动前，scope 内的守卫会读取对应的 cgroup v2 controller 文件；已配置的 controller 缺失、不可读或仍为无限时拒绝执行。`MemoryMax` 不包含 swap；严格部署设置 `memorySwapMax: '0'`。不加超时属性：期限属于 executor 的超时阶梯，双重所有权会互相竞争。

### 挂载顺序是契约的一部分

workspace 回绑位于 `--tmpfs <tenantRoot>` 之后、`--remount-ro <tenantRoot>` 之前。bwrap 会在仍可写的 tmpfs 内创建每个绑定目标；先 remount 会让每次约束在命令启动前就死于 "Can't mkdir parents … Read-only file system"。Phase A 自检最初正是在这个顺序错误下产生了六个级联失败和六个空洞通过——这种失败模式是全量的，不是部分的，因此 profile 构建器在代码中钉住顺序，精确数组的单元测试钉住构建器。

### Fail-closed 与路由错误

加固之下 Linux 链收敛为 `['bwrap']`：Landlock 表达不了网络命名空间移除、环境替换或路径掩码，回退会静默丢掉加固赖以存在的保证。选择探针在合成租户上运行完整生产前缀——包括 systemd scope 与 cgroup 回读——因此无法启动加固 profile 的宿主在选择阶段 fail-closed。后续每个 scope 都会在 runner 启动前重复回读。scope 启动失败（`systemd-run: `、`failed to start transient`、`failed to create scope`、`failed to connect to bus`）和 `dsh-systemd-scope-check: ` 失败仅在配额激活时加入包装结果的 `runnerFailureRules`。workspace 位于租户根目录之外，或租户 id 不匹配模式，在 `confine()` 处抛普通 `Error`：这是运维必须修复的配置或策略路由缺陷，区别于 `SandboxUnavailableError` 的"此宿主无可用后端"。非 Linux 平台在构造时拒绝加固。

## Alternatives considered

- **网络作为 `network_mode` 或并入沙箱模式**——拒绝：模式词汇是消费方推理的逐调用策略杠杆，而一个部署希望所有调用共享一个网络姿态；agent 的进程内 web 工具还会忽略它，使声明分裂。提供方层面的加固陈述部署事实，不触碰消费方契约。
- **独立的加固提供方包**——拒绝：它会把自己的 Service Definition 槽位从 `sandbox-local` 手里顶掉（一个 seam 两个提供方），并让每个部署重新裁决 runner 链；扩展现有档位让探测、缓存和 fail-closed 所有权留在同一处。
- **加固下保留 Landlock 回退**——拒绝：除文件效果外的每项加固保证都无法表达，回退会返回一个看起来受约束的 argv，租户边界却静默缺席；fail-closed 才是诚实的降级。
- **最小 `/usr`-only 挂载表**——拒绝：破坏需要完整系统视图的交互式 PTY shell（`terminal-bash`）；`--ro-bind / /` 加定向掩码对关键路径给出同样的保护，对其余一切给出可用的系统。
- **包装器内 `setpriv --reuid` 切换 uid**——推迟：逐租户宿主 uid 如何与 `workspace-write` 所需的所有权和 ACL 语义组合仍未解决。严格的 user/PID namespace 无需改变 workspace 所有权即可关闭宿主 proc 遍历；生产环境仍使用一个专用非 root 账号运行 harness 本身。
- **把非 root 加 Yama 作为租户边界写进文档**——拒绝：部署会同时使用两者，但依赖配置的 ptrace 规则无法实现该包承诺的 namespace 缺席保证。bwrap profile 自身阻断宿主进程遍历，所需 namespace 不可用时由生产探针拒绝执行。
- **把 systemd 接受属性当作配额证明**——拒绝：逐用户 manager 可能接受 `CPUQuota`，但其父级没有委派 CPU controller，因而不存在 `cpu.max`，也没有强制执行信号。瞬时 scope 会在启动租户代码前读取内核文件。
- **租户身份作为新的 `SandboxPolicy` 字段**——拒绝：workspace 根目录已经编码了它（`tenantRoot/<tenant>/workspace` 是部署自己的布局）；平行字段可能与文件效果策略已强制的根目录不一致。
- **在 `confine()` 处从 spawn 环境组合按租户环境**——拒绝：`confine()` 看不到 spawn 环境（bash/subprocess 层稍后才组合它）；提供方自己的 `process.env` 是白名单副本的忠实来源，`DSH_*` 事实变量被有意排除——它们指向 workspace 之外。

## Consequences

换来：一个单进程多租户宿主，受约束命令读不到兄弟 workspace、触达不了任何网络端点（包括 harness 自身的 API）、看到的环境缩减为显式白名单加租户身份、并在按租户的资源上限下运行——seam、模式词汇、消费方和未加固的默认组合零改动。

代价与接受的限制：加固仅限 Linux 加 bwrap，收敛后的链没有回退——可用性集中在唯一 runner 上（有意为之；保证就是原因）。禁用严格 user 或 PID namespace 的宿主无法使用加固 bwrap。世界仍以只读方式绑定挂载，受约束命令仍然可以读取掩码路径之外的宿主——加固掩蔽通道，不给文件系统致盲。harness 进程本身不受约束，并使用专用非 root 账号运行；settings、storages 和 credentials 保持进程级，租户边界只约束受约束命令能触达的范围。配额需要 cgroup v2 和可用的 systemd manager；`systemdRun.user: true` 还要求逐用户 manager 委派每个已配置的 controller，使用系统 manager 则需要显式授权。每个 scope 会在 runner 前增加一次 shell 守卫。未配置配额时，加固不带资源上限运行，systemd 方言规则保持休眠。bwrap 重新注入的 `PWD` 和提供方持有的环境三元组是配置白名单之外仅有的环境事实。

## Testing

单元测试钉住精确的加固 argv（含严格 user/PID namespace、capability 丢弃和掩码/回绑/remount 顺序）、校验矩阵（不可编译模式、相对或缺失路径、提供方持有的环境名、重叠环境集、多行或无限配额）、锚点字段开关、租户路由错误、非 Linux 拒绝、收敛链的 fail-closed 判定、带唯一单元计数器的 systemd 前缀组合，以及 controller 文件缺失时在 runner 执行前拒绝。真实 bwrap e2e 证明兄弟租户无法通过直接路径和 `/proc/1/root` 访问、对活跃监听者的回环不可达（带未约束对照组）、环境 canary（宿主秘密缺席、白名单名称保留、`HOME`/`USER` 租户身份）、掩码路径为空、workspace-write 内外行为、以及 cgroup 的 `MemoryMax`/`MemorySwapMax`/`CPUQuota`/`TasksMax` 值。[`examples/acp-agent`](../../../../examples/acp-agent/README.md) 的 `hardened-sandbox-runner-failure` 快照以真实加固提供方启动组装后的应用，配额 scope 的 PATH 遮蔽 fixture runner 拒绝启动，钉住模型可见的前台 `SANDBOX_UNAVAILABLE` 详情与后台沙箱标记。仅对子进程生效的平台预加载提供 bwrap 加固要求的 Linux 身份，使同一夹具可在 macOS 和 Linux 上重放。Phase A 的部署自检（`/data/dsh/scripts`）在目标宿主上通过独立包装器运行同一 profile。

## Related

[沙箱决策](2026-07-06-sandbox.md)拥有本加固所扩展的 seam、模式和文件效果词汇；其推迟的网络问题在此得到回答。
