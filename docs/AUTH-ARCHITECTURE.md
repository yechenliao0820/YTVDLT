# YTVDLT 认证系统架构（A0 架构冻结版）

> 本文件是 **A0 阶段**的产物：只做架构设计、现有代码核查与设计文档，**不含任何功能实现**。
> 阶段边界与后续开发计划见 §11；正式决策记录见 `docs/DECISIONS.md` 的 **D-341**。
>
> 阅读顺序建议：§1 现状核查（证据）→ §2 架构图 → §7 十个架构问题的结论 → §11 开发计划。
> 本文件写的是**结构知识**（模块、数据模型、契约、边界、判据）；会随实现变化的数字一律写「跑某命令看输出」，
> 不写具体值。实现落地后，路径与规则要回写进 `docs/AI-MAINTENANCE.md`（A4 阶段）。

---

## 0. 范围与红线

**本系统要做的事**：让用户能在 YTVDLT 内管理自己的网站账号凭据（手动导入 Cookie 文件；A3 起在经过验证的网站上应用内登录），
并让现有 yt-dlp 下载链路安全、准确地取到对应凭据。

**本系统不做的事（永久红线，A0 不取消任何一条）**：

| 红线 | 现状守卫（勿删） |
|---|---|
| 不自动读取 Chrome / Edge 等外部浏览器配置，不自动抓取浏览器凭据 | `--cookies-from-browser` 永久禁用：`packages/engine-ytdlp/src/argv-compliance.ts`（`M3_FORBIDDEN_OPTIONS`）、`packages/core/src/command-template/validate.ts`（`DENIED_CUSTOM_OPTIONS`）、`packages/core/src/logger/redactor.ts`（`COMPLIANCE_BLOCKED_TOKENS`）三处拦截名单 |
| 不实现 DRM / 付费墙 / 会员 / 地区 / 年龄限制绕过；不生成或注入 PO Token | 同上拦截名单 + `--geo-bypass*` / `po_token` |
| 不降低 TLS 安全要求 | `--no-check-certificates` / `--prefer-insecure` 在拦截名单内 |
| 不宣称所有 yt-dlp 支持的网站都支持应用内登录 | A3 的 Auth Provider Registry 与 Extractor 列表**完全分离**（§4.5） |
| OAuth 不做嵌入式登录 | 需要外部 User-Agent 的 IdP 一律走手动导入（§5.3） |
| 不把 Cookie 原文 / 密码 / Token / 授权信息 / Cookie 工作文件路径送进 Renderer、日志、崩溃报告、错误报告、普通配置导出、任务快照 | §8 安全边界 |

**历史记录处理原则**：A0 只在 `docs/DECISIONS.md` 追加 D-341 声明 supersede，**不修改** `docs/PRD-M1.md`、`docs/PRD-M3.md`、
`docs/ARCHITECTURE-M1.md`、`docs/ARCHITECTURE-M3.md`、`docs/PROJECT-HANDOFF.md` 及任何 `*-REPORT.md` / `*-QA-VERIFICATION.md`。
那些是**历史里程碑记录**，其验收结论按原样保留；D-341 明确「自本决策起对后续开发有效」，不改写历史判定。

---

## 1. 现状核查结论（代码事实，2026-12-10 核查）

> 本节是 A0 的证据基础。每条都可在代码中复核；引用行号可能随实现漂移，复核时以 `grep` 为准。

### 1.1 现有 `network.cookiesFile` 的完整生命周期

| 环节 | 现状 | 证据 |
|---|---|---|
| 默认配置 | `network` 域默认**只有** `maxRate` / `concurrentFragments` / `ipv4Only` 三键，**`cookiesFile` 不在默认值里，也没有 migration 补它** | `packages/core/src/config-store/defaults.ts` |
| 写入 | **没有任何写入点**。`CONFIG_SET` 白名单只有 6 键、不含 `cookiesFile`；设置页无入口 | `apps/desktop/src/main/ipc-gateway.ts`（`WRITABLE_CONFIG`） |
| 读取 | 三处：`download-plan.ts`（进下载计划）、`site-support-network.ts`（进预检网络上下文）、`m4-defaults.ts`（进请求） | `packages/core/src/decision/download-plan.ts`、`apps/desktop/src/main/site-support-network.ts`、`apps/desktop/src/main/m4-defaults.ts` |
| 校验 | **零校验**：无路径展开、无绝对/相对检查、无存在性检查。`withExpandedPaths` 只展开 `videoDir/audioDir/commandDir/tempDir`；`proxy` / `userAgent` 过 `sanitizeToken()`，**`cookiesFile` 不过** | `apps/desktop/src/main/m4-paths.ts`、`packages/core/src/decision/download-plan.ts` |
| 读取权限 | `CONFIG_GET` 的 `READABLE_CONFIG_DOMAINS` 只放行 `general` / `format` / `subtitle`，**`network` 一律抛错拒绝** | `apps/desktop/src/main/ipc-gateway.ts` |
| 契约形状 | `NetworkDomain` 七键**全部必填**，`cookiesFile: string \| null`；`ProbeOptions.cookiesFile?: string` 可选 | `packages/shared/src/request.ts`（**冻结契约，只读**） |

**结论**：今天的 `cookiesFile` 是一条「用户手改 `config.json`」的暗道——没有 UI、没有校验、没有加密托管。

### 1.2 `--cookies` 在 argv 里的现状

| builder | 是否注入 `--cookies` | 备注 |
|---|---|---|
| probe | 是 | `packages/engine-ytdlp/src/argv-builder.ts` |
| download | 是 | `packages/engine-ytdlp/src/argv-builder-download.ts` |
| custom 模板 | **不注入** | 只能由用户模板自带，受 `command-template/validate.ts` 的绝对路径语法约束 |

- `--cookies-from-browser`：**全仓无实现**，只出现在三处拦截名单与文档/测试里。
- `assertNoForbiddenOptions()` 只在 download 与 custom builder 调用，**probe builder 不调用**。
- `version()` 与 `listExtractors()` 只带 `CONFIG_ISOLATION_FLAGS`，**永远不带 cookies**。

### 1.3 任务链路上的三个关键缺口（A2 必须补）

1. **任务自身的元数据探测完全不带网络上下文**。`task-queue` 的 `probe()` 调用只传 `jsRuntimePath`，
   **不传 proxy / cookiesFile / userAgent**。也就是说今天「预检」与「下载」的一致性只覆盖 `checkUrlSupport`（站点支持预检），
   **任务自己的 `probe()` 与 `download()` 之间并不一致**。
2. **`cookiesFile` 明文落进 `tasks.json`**。`buildPersistProjection()` 只把 `network.proxy` 置 `null`，
   `network.cookiesFile`（以及 `paths.tempDir`）随 `request` 原样写盘。恢复后沿用快照值，**不会重新向主进程取凭据**。
3. **恢复钩子只回填 proxy**。`repairRestoredRequest` 的唯一生产实现在 `apps/desktop/src/main/task-host.ts`，
   只写 `network.proxy`，不碰 `cookiesFile`。

### 1.4 D-135「同一网络上下文」的真实机制

不是共享对象快照，也**不是 `operationId`**（`operationId` 只做取消/进度作用域）。
真实机制是：**同一个懒读函数 + 同一个 config 域**——`readSiteSupportNetwork()` 每次检查现读 config，
`site-support-service.ts` 把同一份快照既算缓存 key 又 spread 进 engine opts；verdict 缓存 key 含网络签名
（`packages/shared/src/site-support.ts`，FNV-1a，注释明说非保密）。
三个预检入口（单 URL / TXT 批量 / 播放列表批量）共用**同一个 `deps.siteSupport` 单例**，统一门在 `site-precheck-gate.ts`。

**A2 的推论**：新认证系统必须让「预检解析出的账号」以**稳定 ID** 固化到任务上，而不是让下载期再解析一次（§7.4）。

### 1.5 可复用的既有机制

| 机制 | 位置 | 可复用点 |
|---|---|---|
| 每任务临时目录 | `<dataDir>/work/<taskId>`（`startup/host.ts`）、`resolveTempDirFor`（`m4-paths.ts`）、`resolveDownloadTempDir`（`path-resolver/volume.ts`） | 形状与守卫范式 |
| 临时目录守卫 | `apps/desktop/src/main/task-temp-cleanup.ts`（形状 → 末段=净化 id → `lstat` 真目录非链接 → `realpath` 仍为同父直接子 → 才删） | Cookie 工作副本守卫直接对标 |
| 启动清扫 | `sweepEmptyTempDirs()`（`startup/host.ts`，fire-and-forget，位于任务恢复之后） | 残留凭据清扫的挂点 |
| **内部临时文件不走回收站** | `apps/desktop/src/main/adapters/temp-dir-io.ts` 的 `rm` 走 `fs.rm` | **已有先例**，D-341 的受控例外据此成立 |
| 原子写 | `task-store` 使用的 `writeTextAtomic` / `writeBytesAtomic` | Vault 写入 |
| 日志脱敏 | `packages/core/src/logger/redactor.ts`：`SENSITIVE_KEYS` 含 `cookie/cookies/token/session/credential`；`REDACT_VALUE_OPTIONS['--cookies'] = 1` 掩码其后的值 | 新模块不得绕过 |
| 错误码契约 | `packages/shared/src/errors.ts`：17 码，注释明写「later milestones may append, never renumber」 | 认证错误码 append-only |

### 1.6 与历史文档的两处出入（记录，不改历史文档）

- `docs/ARCHITECTURE-M1.md` 称「用户可控 token（URL、`--cookies` 路径、`--proxy`、`--add-header`）一律在 `--` 之后」，
  但 `argv-builder.ts` 实际把它们放在 `--` **之前**。
- `docs/ARCHITECTURE-M3.md` 称「空 cookie 文件由 UI 报错」，但仓库内**不存在**任何 cookie 文件存在性/大小/格式校验代码。

这两条属历史文档与实现的偏差，**A0 不改历史文档**；A1/A2 落地时以代码为准。

### 1.7 随包 yt-dlp 的 `--cookies` 语义（实测）

随包 yt-dlp（`resources/runtime/win-x64/yt-dlp.exe`）的 `--help` 原文：

```
--cookies FILE    Netscape formatted file to read cookies from and dump cookie jar in
```

即 **`--cookies` 指向的文件是读写的**：yt-dlp 结束时会回写 cookie jar。
**这就是「多个并发任务不能共用同一个 Cookie 文件」的直接依据**（§7.3）。
> 未验证项：本仓库尚未做过「两个进程同时写同一 cookies 文件」的实际复现实验；A2 需补一条确定性用例。

---

## 2. 整体架构图

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ Renderer（零依赖静态页）                                                       │
│   packages/ui/src/pages/settings/panels/auth-panel.js  「账号与认证」          │
│   只拿到非敏感 DTO：profileId / displayName / domains / status / 时间戳         │
└───────────────┬───────────────────────────────────────────────────────────────┘
                │  ctx.call(channel, payload)   ← 面板直发线缆字符串
                ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│ Preload：apps/desktop/src/preload/bridge.ts                                    │
│   BRIDGE_CHANNELS = Object.values(IPC_CHANNELS)  ← 加进 ipc.ts 即自动放行       │
└───────────────┬───────────────────────────────────────────────────────────────┘
                ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│ 主进程 IPC 组合根                                                              │
│   shared/src/ipc.ts            通道常量（append-only）                          │
│   m5-contracts.ts              PAYLOAD_KEYS 白名单 + DTO 投影                  │
│   m5-channels.ts               第七域合并：createAuthHandlers(ctx)             │
│   m5-auth-handlers.ts  ← 新增  只做「校验 → 调端口 → 投影 DTO」                 │
└───────────────┬───────────────────────────────────────────────────────────────┘
                ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│ 认证核心（apps/desktop/src/main/auth/，全部新增）                              │
│                                                                               │
│  ┌─────────────────────┐   ┌──────────────────────┐   ┌────────────────────┐  │
│  │ Profile Manager     │──▶│ Cookie Vault         │   │ Auth Provider      │  │
│  │ profile-manager.ts  │   │ cookie-vault.ts      │   │ Registry（A3）      │  │
│  │ 元数据 CRUD / 状态   │   │ safeStorage 加解密    │   │ auth-provider-     │  │
│  │ 导入票据             │   │ 原子写 / fail-closed │   │ registry.ts        │  │
│  └─────────┬───────────┘   └──────────────────────┘   └─────────┬──────────┘  │
│            │                                                   │             │
│  ┌─────────▼───────────┐   ┌──────────────────────┐   ┌─────────▼──────────┐  │
│  │ Cookie Resolver     │──▶│ Cookie Task Lease    │   │ Electron Auth      │  │
│  │ cookie-resolver.ts  │   │ cookie-task-lease.ts │   │ Session（A3）       │  │
│  │ URL → profileId     │   │ 每任务一份工作副本    │   │ 独立 partition 登录 │  │
│  │ 域边界授权           │   │ 签发 / 回收 / 清扫    │   │ → Cookie 导出       │  │
│  └─────────┬───────────┘   └──────────┬───────────┘   └────────────────────┘  │
│            │                          │                                        │
│  ┌─────────▼──────────────────────────▼───────────┐                            │
│  │ Authentication Validation（validation.ts）      │                            │
│  │ imported / verified / expired / failed …        │                            │
│  └─────────────────────────────────────────────────┘                            │
└───────────────┬───────────────────────────────────────────────────────────────┘
                │  端口注入（不 import electron）
                ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│ 既有下载链路（不重写，只加注入点）                                             │
│   预检：site-precheck-gate.ts / site-support-service.ts  ← 同一 Resolver       │
│   入队：m4-defaults.ts → m4-intake-{single,playlist,txt}.ts                    │
│   执行：core/src/task-queue/task-queue.ts  run()：acquire → probe → download    │
│   argv：engine-ytdlp/src/argv-builder{,-download}.ts  --cookies <租约路径>      │
└───────────────────────────────────────────────────────────────────────────────┘
```

**分层约束**：`packages/shared`、`packages/core`、`packages/engine-ytdlp` **不引入** Electron / Node 文件系统依赖。
认证核心全部落在 `apps/desktop/src/main/auth/`（主进程），跨层只经**纯类型端口**交互（§4.8）。

---

## 3. 数据模型

### 3.1 Cookie Profile（非敏感元数据）

首版**每个站点一个默认账号**；数据模型保留稳定 `profileId`，为将来多账号留口，但**首版不做账号切换 UI**。

```ts
interface CookieProfileMeta {
  schemaVersion: 1;                 // 迁移用，append-only
  profileId: string;                // 稳定 ID（不可复用、删除后不重排）
  providerId: string;               // 站点标识；A1 阶段为 'manual:<registrableDomain>'，A3 起可为 registry 的 providerId
  displayName: string;              // 用户可读名，默认取域名
  cookieDomains: string[];          // 归一化后的域名集合（无前导点、小写、punycode）
  source: 'manual-import';          // A3 追加 'embedded-login'
  createdAt: string;                // ISO
  updatedAt: string;                // ISO
  validationStatus: AuthValidationStatus;
  lastValidatedAt: string | null;
  // 统计信息（导入时写入，便于 UI 展示与排查），不含任何 Cookie 值
  stats: { cookieCount: number; sessionCount: number; expiredDropped: number; httpOnlyCount: number };
}
```

**禁止字段**：Cookie 原文、密码、Token、授权信息、Vault 文件路径、工作副本路径、导入源文件路径。

### 3.2 Cookie 载荷（加密，独立存储）

- 存储形态：`safeStorage` 加密后的 **Netscape `cookies.txt` 文本**（含 `#HttpOnly_` 前缀约定），**每 Profile 一个文件**。
- 与元数据**物理分离**：元数据可读可导出，载荷永不出 Vault。
- 载荷内**只保留**与该 Profile 的 `cookieDomains` 匹配的 Cookie 行；导入时丢弃过期 Cookie 并计数。

### 3.3 状态机（Authentication Validation）

| 状态 | 含义 | 进入条件 |
|---|---|---|
| `unconfigured` | 未配置 | 该站点没有 Profile（UI 侧状态，不落盘） |
| `imported` | 已配置，未验证 | 导入成功但**从未**做过验证 |
| `verified` | 已验证 | 验证策略明确返回「凭据有效」 |
| `expired` | 凭据失效 | 验证发现 Cookie 全部过期 / 会话被服务端拒绝 |
| `validation-failed` | 验证失败 | 验证过程本身失败（网络、引擎、解析） |
| （A3）`login-failed` / `site-unavailable` | 登录失败 / 网站暂时无法验证 | 见 §5.3 |

**硬规则**：**Cookie 文件存在 ≠ 已验证**。导入成功一律落 `imported`，只有验证策略给出肯定结论才升 `verified`。
无法可靠验证的站点，诚实停留在 `imported` 并在 UI 标注「已保存，未验证」。
**禁止**通过访问付费内容、年龄限制内容、DRM 内容来验证账号。

### 3.4 任务侧关联（append-only）

`TaskRecord`（`packages/shared/src/task.ts`）**追加可选字段**，不改动任何既有字段：

```ts
auth?: {
  profileId: string;      // 稳定 ID，非敏感
  providerId: string;
  boundAt: string;        // 绑定时刻 ISO
};
```

- **不写**临时 Cookie 路径、**不写** Cookie 原文、**不写** Vault 路径。
- 旧快照无该字段 → 视为「无认证绑定」，按既有语义运行（向后兼容）。
- `request.ts` **不动**（冻结契约）：`network.cookiesFile` 仍是唯一的 argv 通道，但它在**运行时**由租约填充、在**落盘时**被置 `null`。

### 3.5 导入票据（Import Ticket）

```ts
interface ImportTicket {
  importId: string;        // 主进程颁发，单次消费
  expiresAt: number;       // TTL
  summary: {                // 返回给 Renderer 的全部内容（不含任何 Cookie 值）
    detectedDomains: string[];
    totalCount: number;
    expiredCount: number;
    sessionCount: number;
    httpOnlyCount: number;
    fileBytes: number;
  };
}
```

约束：**Renderer 不得提交文件路径**；票据绑定主进程已解析的内容，TTL + 单次消费 + 数量上限（建议值见 §11 A1）。

---

## 4. 模块职责

> 落点一律在 `apps/desktop/src/main/auth/`。新增文件按 `scripts/file-size-budgets.json` 的规则（<400 行不登记预算，>600 直接违规）控制规模；
> **不许回填**进 `m5-channels.ts` / `m4-host.ts` / `startup/host.ts` 等既有大文件（手册 §0 铁律 15）。

### 4.1 Cookie Profile Manager（`profile-manager.ts`）

- Profile 元数据 CRUD、状态机写入、导入票据颁发与消费。
- 票据仓库：内存 Map（TTL + 单次消费 + 数量上限），**不落盘**。
- 决定「同网站重复导入」语义：**明确替换**（同 `providerId` 的默认 Profile 被新导入覆盖，旧密文删除），并在 UI 明确提示「将替换现有凭据」。

### 4.2 Cookie Vault（`cookie-vault.ts`）

- 加密保存 / 解密读取 / 删除 Profile 载荷；获取非敏感元数据；原子写入；损坏 fail-closed；schema 版本与迁移。
- **加密实现以当前 Electron 45.2.2 的类型定义为准**（`node_modules/electron/electron.d.ts` 的 `SafeStorage`）：
  - 三个同步 API（`isEncryptionAvailable` / `encryptString` / `decryptString`）在 Electron 45 **已全部标记 `@deprecated`**；
    首选异步三件套：`isAsyncEncryptionAvailable(): Promise<boolean>`、`encryptStringAsync(plainText): Promise<Buffer>`、
    `decryptStringAsync(encrypted): Promise<{ shouldReEncrypt: boolean; result: string }>`。
  - `getSelectedStorageBackend()` 标注 `@platform linux`，**Windows 不可调用**——不得用它做可用性判定。
  - `setUsePlainTextEncryption()` 在 Windows / macOS 上是 no-op；**本项目禁止调用**（它就是「静默降级到明文」的入口）。
  - `decryptStringAsync` 的 `shouldReEncrypt` 必须处理：为 `true` 时重新加密并原子写回。
- **加密不可用 → fail-closed**：拒绝导入、拒绝读取，给出稳定错误码；**绝不静默降级到明文存储**。
- 存储位置：`<dataDir>/auth/`（应用私有数据目录）。
  - `profiles.json`（非敏感元数据）
  - `vault/<profileId>.cookie.enc`（密文）
  - **不得**放在安装目录、下载目录、项目源码目录、README / 测试报告目录、普通 `config.json`。
- 原子写：写临时文件 → `rename`（沿用 `task-store` 的原子写助手）；失败不留下半成品。
- 损坏处理：密文解密失败 / 元数据 JSON 损坏 → 该 Profile 标记为不可用并如实报错，
  **不静默丢弃、不回落明文、不覆盖写**（对标 D-159 / D-241 的「读错误阻断写入」）。

### 4.3 Cookie Resolver（`cookie-resolver.ts`）

输入：下载 URL（+ 可选的显式 profileId）。输出：`{ source: 'profile' | 'legacy-config' | 'none'; profileId?; providerId?; authorizedDomains: string[] }`。

- 站点识别 + Profile 查找 + **域边界筛选**（§8.3）。
- 兼容原有 `network.cookiesFile`（§7.1）。
- **没有对应 Profile 时，公开下载照常进行**（返回 `none`）。
- **有明确绑定但凭据不存在 / 失效 → 明确错误**，**绝不悄悄换成另一个账号**。

### 4.4 Cookie Task Lease（`cookie-task-lease.ts`）

- 为每个任务签发**独立**的 Cookie 工作副本：`${authWorkRoot}/<leaseId>/cookies.txt`。
- 同一任务的 probe 与 download **共用同一份**；不同任务**必须不同文件**。
- 来源：Cookie Vault 解密结果（按授权域名过滤后的行）或 A3 认证 Session 的当前 Cookie。
- 目录：`<dataDir>/auth-work/`（应用私有、可写、受路径边界保护）。**不进用户下载目录、不进 `tasks.json`、不进日志、不可被 Renderer 指定路径**。
- 生命周期：签发 → 使用 → **完成 / 取消 / 失败 / 异常** 均回收；启动阶段清扫残留（§10）。
- **删除临时凭据文件不进回收站**（受控例外，见 §8.5 与 D-341）。
- 清理失败：记录**不含路径与内容**的稳定错误信息，并在后续启动继续处理。

### 4.5 Auth Provider Registry（`auth-provider-registry.ts`，A3）

与 yt-dlp Extractor 列表**完全分离**：Extractor Catalog 回答「yt-dlp 能否识别该站」，
Registry 回答「该站是否有**已实现并验证过**的认证方式」。

```ts
interface AuthProvider {
  providerId: string;
  displayName: string;
  loginMode: 'embedded-session' | 'manual-only';
  loginUrl: string;                    // 经人工核对的登录入口
  allowedNavigationOrigins: string[];  // 登录过程中允许访问的来源（含 IdP）
  cookieOrigins: string[];             // 最终允许导出 Cookie 的来源（**与上一项刻意不同**）
  validationStrategy: 'cookie-presence-plus-probe' | 'none' | ...;
  supportsEmbeddedLogin: boolean;
}
```

**关键区分**：`allowedNavigationOrigins`（登录过程可以跳转去的地方）≠ `cookieOrigins`（最终可以导出 Cookie 的地方）。
**绝不能因为第三方登录页需要跳转，就把该第三方域名的全部 Cookie 自动导出。**

**跨域回跳必须登记（D-351）**：扫码登录的最后一跳常常是站点自己的 SSO 中转域（Bilibili：`passport.bilibili.com` → `passport.biligame.com/x/passport-login/web/crossDomain?…&gourl=…` → `www.bilibili.com`）。名单逐 origin 列举，漏一个来源 `will-navigate` 就 `preventDefault`，页面停在「已登录，跳转中…」——而 Cookie 可能已经由轮询响应的 Set-Cookie 落进分区（所以「关掉窗口再点一次」看起来会成功）。登记回跳域**只影响导航**，`cookieOrigins` 不动；被拒的导航会写 `auth.session` / `navigation refused`（只记 origin+pathname，query 永不入日志）。

### 4.6 Electron Auth Session（`electron-auth-session.ts`，A3）

见 §5.3 与 §8.6。**不使用默认 Session**，不与主窗口共享，不加载主应用 Preload Bridge。

### 4.7 Authentication Validation（`validation.ts`）

状态机实现（§3.3）。**「Cookie 数量 > 0」不是登录成功**；策略按 Provider 声明。

### 4.8 端口与注入

| 层 | 放什么 | 依据 |
|---|---|---|
| 跨层纯类型端口（若 core 需要） | `packages/shared/src/ports.ts`（零实现、零 `node:*` / `electron` import） | 文件头铁律 |
| 仅 M5 通道层消费的窄端口 | `apps/desktop/src/main/m5-channels.ts` 的 `*PortLike` 区 + `M5ChannelDeps` 可选字段 | 既有惯例 |
| 会 `import 'electron'` 的实现（safeStorage / session） | `apps/desktop/src/main/adapters/<name>.ts` | `adapters/` 现有 22 个文件都是这一类 |
| 装配点 | `m5-host.ts`（`M5HostOptions` + 条件展开）→ `startup/host.ts::createHostFactory`（从 `HostElectronSurface` 结构切片注入） | `startup/host.ts` **禁止运行时 `import 'electron'`**（B1/D-39 离线可测） |

**新增依赖不得由各模块随意 `import 'electron'`**，一律经组合根注入。

---

## 5. 认证来源

### 5.1 手动 Cookie 导入（A1）

用户点击「导入 Cookie 文件」→ **主进程**调 Electron 原生文件选择对话框 → 解析 → 返回**不含 Cookie 值**的域名摘要 + 一次性票据
→ 用户选择目标网站 / 域名范围 → 主进程消费票据 → 过滤 → 加密 → 保存。

- **不得通过 Renderer 直接读取本地文件**；Renderer 不得提交任意路径。
- 只接受 Netscape / Mozilla `cookies.txt` 格式。
- 必须校验：文件大小上限、文本编码、Cookie 格式、字段数量。
- 正确处理 HttpOnly（`#HttpOnly_` 前缀约定）、Secure、Session Cookie（`expirationDate` 缺省 / 过期字段为 0）。
- 畸形或无法安全解析的数据**拒绝导入**（整批拒绝，不做「尽力解析」）。

### 5.2 应用内登录（A3）

仅对 Registry 中 `supportsEmbeddedLogin: true` **且已实测验证**的 Provider 开放；其余一律 `manual-only`。

### 5.3 OAuth 与不兼容站点

- 需要外部 User-Agent 的 OAuth 站点：**不做嵌入式 WebView 强解**，走正规 OAuth 流程或退回手动导入。
- 站点禁止嵌入式登录、或实测发现不兼容：**退回手动 Cookie 导入**，**不寻找技术绕过方法**。

### 5.4 统一接口

无论来源如何，最终都落到 **yt-dlp 的 Netscape Cookie 文件**这一统一下载接口——下载引擎不感知来源差异。

---

## 6. IPC 设计

### 6.1 通道（append-only 加进 `packages/shared/src/ipc.ts`）

| 通道 | 线缆字符串（建议） | payload 键白名单 | 阶段 |
|---|---|---|---|
| `AUTH_PROFILE_LIST` | `ytvdlt:auth:profile:list` | `[]`（零参数） | A1 |
| `AUTH_PROFILE_IMPORT` | `ytvdlt:auth:profile:import` | `[]`（零参数，主进程弹原生对话框） | A1 |
| `AUTH_PROFILE_IMPORT_CONFIRM` | `ytvdlt:auth:profile:importConfirm` | `importId`（必填）、`providerId?`、`displayName?`、`domains?` | A1 |
| `AUTH_PROFILE_DELETE` | `ytvdlt:auth:profile:delete` | `profileId`（必填，正则约束） | A1 |
| `AUTH_PROFILE_VALIDATE` | `ytvdlt:auth:profile:validate` | `profileId` | A2/A3 |
| `AUTH_LOGIN_START` / `AUTH_LOGIN_COMPLETE` / `AUTH_LOGOUT` | `ytvdlt:auth:login:*` | `providerId` / `providerId` / `profileId` | A3 |

**硬约束**：
- 通道名本体只能改 `shared/src/ipc.ts`（append-only）。
- **绝不接受路径**：与 `PATH_ACTION`（D-98）、`THUMBNAIL_CACHE`（D-103）同款原则——
  把路径或删除原语带进认证通道等于给渲染层开「任意读 / 任意删文件」的口子。
- DTO 只含非敏感字段（§3.1）；**不允许读取原始 Cookie**。
- Handler 落在**新增的 `m5-auth-handlers.ts`**（第七域），不堆进 `m5-channels.ts`。

### 6.2 接线清单（漏一处 = 静默失败）

1. `packages/shared/src/ipc.ts` — 通道常量（**必须**）。
2. `apps/desktop/src/main/m5-contracts.ts` — `PAYLOAD_KEYS` 加 `[IPC_CHANNELS.AUTH_X]: [...]`；`M5_CHANNELS` 加通道引用。
3. `apps/desktop/src/main/m5-auth-handlers.ts` — 新增域工厂 `createAuthHandlers(ctx)`。
4. `apps/desktop/src/main/m5-channels.ts` — import + 合并循环加一行；`M5ChannelDeps` 加可选端口。
5. `apps/desktop/src/main/m5-host.ts` — `M5HostOptions` 加选项 + 条件展开（不要把 `undefined` 塞进 deps）。
6. `apps/desktop/src/main/startup/host.ts` — `createM5Host({...})` 调用点注入实现。
7. `apps/desktop/src/preload/bridge.ts` — 取 `Object.values(IPC_CHANNELS)` 全量放行，**通常无需改**。
8. `packages/ui/src/ipc-bridge.js` — 设置面板走 `ctx.call` 直发线缆字符串，可不改；
   但按手册坑 29「三张表必须一致」的精神**建议登记** `ALLOWED_COMMANDS` + `CHANNEL_STRINGS`。
9. `tests/unit/m5-channels.test.ts` — 通道数量断言需同步更新（这是「漏注册」的兜底网）。

> 现存缺口（记录，A1 顺带核验）：`ALLOWED_COMMANDS` 与 `CHANNEL_STRINGS` 当前条目数不一致；
> `m5-channels.ts` 的注释声称的通道数与实测不符。

### 6.3 设置面板

- 新增 `packages/ui/src/pages/settings/panels/auth-panel.js`，页面名「账号与认证」。
- 按 `YTVDLTSettingsPanels` 工厂契约：IIFE、**加载期零 DOM / 零 bridge**、挂 `global.YTVDLTSettingsPanels.auth`、返回 `{ install }`。
- `settings.js`：更新 `PANEL_KEYS` + `assertPanelsRegistered()` + 安装顺序；**不得把新业务逻辑塞回 `settings.js`**。
- 面板 ctx 固定为 `{ doc, t, call, notify }`，**不得触碰 `THEME_STATE`**。
- **动态 DOM 面板必须在 `installSectionNav()` 之前完成 mount**（导航锚点是一次性静态 `querySelectorAll`）。
- `index.html`：`<script>` 必须排在 `settings.js` **之前**；nav 锚点与 section 一并补。
- 同步四处装载链：① `index.html` 的 `<script>`；② `tests/unit/ui-module-load-smoke.test.ts` 的 `MODULES` + `SETTINGS_PANEL_MODULES`；
  ③ VM harness（**设置页当前不在任何 harness 里**，无需改）；④ `tests/e2e/baselines/*.dom.html`
  （装载链变更按 D-58 / D-297 / D-298 判例**手工加确定性 script 行，PNG 必须 0px，不跑 `--update-baselines`**）。
- 预留「应用内登录」入口但 A1 **不启用**（禁用态，不误导）。

---

## 7. 十个必须解决的架构问题

### 7.1 `network.cookiesFile` 与 Cookie Vault 的兼容关系

- **legacy 通道保留**：`network.cookiesFile` 继续按现状生效（用户自管文件，不加密托管），行为不变。
- Resolver 返回三态来源：`profile` / `legacy-config` / `none`，**来源必须可见**（UI + 任务详情），不静默。
- **优先级**：URL 命中某个 Profile 时 **Profile 优先**；未命中才回落 legacy；两者都没有 → `none`（公开下载照常）。
- **legacy 路径同样受快照脱敏约束**（§7.6）——今天它明文落盘，A2 一并修复。

### 7.2 Cookie 文件如何加密存储

见 §4.2。要点：Electron 45 的同步 `safeStorage` API 已 deprecated → 用异步三件套；`getSelectedStorageBackend` 不可在 Windows 调用；
`setUsePlainTextEncryption` 禁用；不可用即 fail-closed；密文与元数据物理分离；原子写；损坏 fail-closed；位置 `<dataDir>/auth/`。

### 7.3 `--cookies` 的读写行为与并发冲突

- 随包 yt-dlp 的 `--help` 原文证明 `--cookies FILE` 是**读写**文件（read + dump cookie jar）。
- 因此：**每个任务一份独立工作副本**（§4.4）；**禁止多任务共用同一可写文件**。
- 同一任务 probe 与 download 用同一份（由租约绑定 `taskId` 保证）。

### 7.4 预检与下载使用同一账号配置（P0）

- **解析只发生一次**：入队前由 Resolver 解析 → `profileId` 随入队请求下传 → 写入 `TaskRecord.auth`（§3.4）。
- 下载期**不再重新解析**，直接按 `profileId` 签发租约 → 杜绝「预检用 A 账号、下载用 B 账号」。
- **预检链路接入同一 Resolver**：`site-support-network.ts` / `site-support-service.ts` 取网络上下文时一并取认证绑定；
  三个入口共用同一个 `deps.siteSupport` 单例，统一门仍在 `site-precheck-gate.ts`。
- **预检缓存 key 必须纳入 `profileId`**：现有 verdict key 已含网络签名（FNV-1a，注释明说非保密），
  不加 `profileId` 会导致「换账号后命中旧结论」。**这是 A2 的必改点。**
- 预检用**短命租约**（scope = 预检 operationId），与下载租约**文件分离**但**同源**（同一 profileId、同一解密结果）。
  理由：预检是 3 worker 并发，不能共用可写文件。
- 预检 **fail-open 原则不变**（只有 `UNSUPPORTED` 拦截）。

### 7.5 元数据预检与实际下载使用同一账号

- 今天任务自身的 `probe()` **不带任何网络上下文**（§1.3）——A2 必须让它带上。
- 实现：`task-queue.run()` 在 probe **之前** acquire 租约，把路径写进**运行时 request 副本**，
  probe 与 download 都消费这份副本 → 同一任务、同一文件。
- **不改动 `record.request` 本身**（避免污染快照与后续投影逻辑）。

### 7.6 `tasks.json` 不保存明文 Cookie 与临时路径

- `buildPersistProjection()` 增加一条与 proxy 同款的脱敏：**`network.cookiesFile` 一律置 `null`**（append-only 改动，不动既有 proxy 逻辑）。
- 任务只保存 `TaskRecord.auth.profileId`（稳定、非敏感）。
- **Cookie 原文永不进快照**（与 D-163 的 `stripCredentialUrls` 同层级约束）。
- 旧快照仍可读：缺 `auth` 字段 = 无绑定；`cookiesFile` 为 `null` = 恢复期重新签发。

### 7.7 任务恢复后如何重新获得凭据

- 恢复后**不信任快照里的任何路径**；执行期由租约按 `record.auth.profileId` **重新签发**工作副本。
- `repairRestoredRequest` 现有实现只回填 proxy，**保持不动**；新增能力走**新的可选端口**（append-only），
  不改既有 hook 的调用语义。
- **Profile 已被用户删除 → 明确错误**（新增认证错误码），**绝不错误地使用另一个账号**。

### 7.8 用户删除账号时，正在执行的任务如何处理

- **已签发的租约让任务跑完**：租约是任务开始时的一次性副本，中途失效会造成半成品与用户数据损失。
- 删除 Profile 立即生效于**后续签发**：新任务 / 重试 / 恢复一律 `AUTH_PROFILE_MISSING`。
- 删除时立即清理**未被任何在跑任务引用**的租约文件；在跑任务的租约在其结束时按正常路径回收。
- UI 必须明确告知「已删除；进行中的任务将继续使用其已获取的凭据副本直到结束」。

### 7.9 临时 Cookie 文件的异常退出清理

- 启动清扫挂点：`startup/host.ts` 现有「任务恢复之后、createHost 返回之前」的清扫区（与 `sweepEmptyTempDirs` 同处，fire-and-forget）。
- 清扫范围：`<dataDir>/auth-work/**` 全部残留（**不判断归属**——该目录下的东西一律是本应用签发的临时凭据）。
- **不进回收站**（§8.5）；失败记稳定错误码（不含路径与内容），下次启动继续。
- 正常退出：随任务终态回收 + 退出管线兜底清扫。

### 7.10 防止一个网站的 Cookie 被带到其他域名

- 工作副本**只包含与该任务 URL 域名匹配的行**，而不是整个 Profile 全量。
- 匹配用**域边界**语义（§8.3），不是字符串包含：`example.com` 不匹配 `notexample.com`。
- A3 起再叠加 Provider 的 `cookieOrigins` 白名单。
- 授权域名集合来自「导入时识别 + 用户确认」，不是运行时猜测。

---

## 8. 安全边界

### 8.1 数据不得出现的位置（逐项）

| 位置 | 约束 | 现有/新增守卫 |
|---|---|---|
| Renderer | 只拿非敏感 DTO | IPC payload 白名单 + DTO 投影 |
| 日志 | Cookie 值与工作副本路径均不得出现 | `logger/redactor.ts` 已掩码 `--cookies` 后的值、`SENSITIVE_KEYS` 含 cookie/token/session/credential；新模块不得绕过 redactor |
| 崩溃报告 / 错误报告 | 同上 | `AppError.report` 经 redactor；新增认证错误码的 `report` 不得带路径与值 |
| 普通配置导出 | 不含 Cookie | `ConfigStore.export()` 的 schema 不含 auth 域（A1 需加断言） |
| 任务快照 | 无原文、无临时路径 | §7.6 |
| 安装目录 / 下载目录 / 源码目录 / README / 测试报告 | 一律不放 | Vault 在 `<dataDir>/auth/`，租约在 `<dataDir>/auth-work/` |

### 8.2 凭据暴露面最小化

- 导入时丢弃过期 Cookie；只保存与 `cookieDomains` 匹配的行。
- 租约文件按任务隔离、按 URL 域过滤、任务结束即删。
- 预检租约短命且与下载租约分离。

### 8.3 域名匹配（必须安全）

- 归一化：小写、去前导点、IDN → punycode（用 WHATWG `URL` 解析 hostname，不手写）。
- 匹配规则：目标 host `===` cookieDomain，或 host 以 `'.' + cookieDomain` 结尾（域边界）。
  **`example.com` 不得匹配 `notexample.com`。**
- Netscape 语义：domain 字段**以 `.` 开头 = domain cookie（含子域）**；**不以 `.` 开头 = host-only**。两者不可混为一谈。
- Electron 侧（A3）：`Cookie.domain` 文档写明「会归一化为前置点」，因此**必须用 `hostOnly` 字段**区分，
  不能靠 domain 字符串猜。

### 8.4 导入安全

- 文件选择与读取只发生在主进程 adapter；Renderer 不传路径、不传 URL 列表。
- 票据：TTL + 单次消费 + 数量上限；不得允许 Renderer 提交任意文件路径。
- 校验：大小上限、编码、格式、字段数量；畸形整批拒绝。

### 8.5 临时明文凭据的受控清理例外（与铁律 7 的关系）

**冲突**：手册铁律 7 与 §0.1 要求「删除文件只能进回收站」。
**例外**：回收站会**延长凭据暴露时间**（文件在回收站内仍可被恢复、被同步、被取证）。

**例外范围（严格限定）**：仅限 `<dataDir>/auth-work/**` 下、由 Cookie Task Lease 签发的临时明文 Cookie 工作副本。

**必须同时满足的守卫**（对标 `task-temp-cleanup.ts`）：

1. 路径在 `auth-work` 根内（`realpath` 后仍在其内）；
2. 末段等于净化后的 `leaseId` / `taskId`；
3. `lstat` 是普通文件且**非符号链接 / junction**；
4. 父目录是 `auth-work` 根的直接子项；
5. 单次删除数量上限；超出留待下次启动。

**明确不适用**：用户导入的**原始 Cookie 文件**（那是用户文件，删除 Profile 时**不删**）、任何用户产物、任何下载文件。

**既有先例**：`adapters/temp-dir-io.ts` 的 `rm` 走 `fs.rm`，内部临时目录本来就不走回收站——本例外是把它**显式化并加边界**，不是新发明。

### 8.6 登录窗口边界（A3）

- 每个 Provider **独立 Session Partition**（`persist:` 前缀）；**不使用默认 Session**，不与主窗口共享。
- **不加载主应用 Preload Bridge**；`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`（Electron 45 默认即 true）。
- 默认拒绝网站权限（`setPermissionRequestHandler` + `setPermissionCheckHandler` 双门 deny-all）。
- `setWindowOpenHandler` 控制弹窗；`will-navigate` 限制导航白名单。
  **注意**：Electron 45 的 `will-navigate` 监听器**第一个参数是 `Event<WebContentsWillNavigateEventParams>`**，
  位置参数已 `@deprecated`——新代码必须读 `details.url`（仓库现有主窗口代码仍是旧写法并做了强转，A3 不要照抄）。
- `session.fromPartition(partition, options?)`：`FromPartitionOptions.cache` 在类型上**必填**，传 options 时要注意。
- Cookie 读写用 `CookiesGetFilter`（**不是** `CookiesGetOptions`，Electron 45 无此类型）；`Cookie` 的 `name` / `value` / `sameSite` 必填，
  `domain` / `expirationDate` / `hostOnly` / `httpOnly` / `path` / `secure` / `session` 可选；
  `CookiesSetDetails` **没有** `hostOnly` / `session` 字段（session 由 `expirationDate` 缺省推导）。
- `flushStore()`：Cookie 每 30 秒或 512 次操作才落盘——读取用 `get()` 不受影响，但**跨重启保留**要显式 flush。
- **关闭窗口 ≠ 取消登录（D-351）**：`complete()` 只要求 `active` 指向该 provider，不要求窗口仍开着——扫码确认后关窗是正常动作，读分区导出不需要窗口。真正的放弃只有 `cancel()`（关窗 + 清分区 + `flushStore`，D-349）；`logout` 同样清站点会话。

---

## 9. 任务生命周期

```
入队前
  ├─ Resolver(url) → { source, profileId, authorizedDomains }        （主进程唯一实现）
  ├─ 预检：site-precheck-gate → site-support-service
  │     ├─ 签发【预检短命租约】（scope = operationId）
  │     ├─ checkUrlSupport(--simulate, --cookies <预检租约>)
  │     └─ 回收预检租约；verdict 缓存 key 纳入 profileId
  └─ 入队：profileId 写入 TaskRecord.auth；request.network.cookiesFile 不写路径

执行期（task-queue.run()）
  ├─ acquire(taskId, binding) → 工作副本 <auth-work>/<taskId>/cookies.txt
  ├─ 运行时 request 副本 = { ...request, network: { ...network, cookiesFile: <租约路径> } }
  ├─ probe(运行时副本)      ← 与 download 同一份文件
  ├─ download(运行时副本)   ← argv --cookies <租约路径>
  └─ 终态（完成 / 取消 / 失败 / 异常）→ release(taskId)

落盘
  └─ buildPersistProjection：network.cookiesFile → null；TaskRecord.auth 只留稳定 ID

恢复
  └─ restore → record.auth.profileId → 执行期重新 acquire；Profile 不存在 → AUTH_PROFILE_MISSING
```

**并发**：不同 taskId → 不同文件；预检 3 worker → 预检租约按 operationId 隔离。
**取消 / 重试**：取消即回收；重试重新签发（新副本，不复用旧文件）。
**队列满载退出再启动**：等待中的任务需用户点「重试」（既有 M4-3 口径），凭据在重试时重新签发。

---

## 10. 异常与恢复机制

| 场景 | 行为 |
|---|---|
| 加密不可用（`isAsyncEncryptionAvailable() === false`） | 拒绝导入 / 拒绝读取，稳定错误码，**不降级明文** |
| Vault 密文损坏 / 解密失败 | 该 Profile 标记不可用并如实报错；不覆盖写；不静默丢弃 |
| 元数据 JSON 损坏 | 整体拒绝加载（对标 D-159 / D-241：读错误阻断写入） |
| 原子写失败 | 零内存变更、零残留（对标 D-242 / D-256 / D-265 的 persist-first commit-after） |
| 租约签发失败（磁盘满 / 无权限） | 任务不启动，明确错误；不留半成品 |
| 租约清理失败 | 记**不含路径与内容**的稳定错误码；下次启动继续清扫 |
| 应用崩溃 / 强制退出 | 启动清扫 `<dataDir>/auth-work/**` 全部残留 |
| Profile 已删除但任务要恢复 | `AUTH_PROFILE_MISSING`，明确错误，**不换账号** |
| 凭据失效 | 状态置 `expired`；任务侧按明确错误 / 验证提示处理，不静默切换 |
| 预检解析失败 | fail-open（放行），不拦用户 |

**新增错误码**：现有 17 码契约（`packages/shared/src/errors.ts`）注释明写「later milestones may append, never renumber」。
认证错误码必须 **append-only**，并补齐 i18n（中英双字典键集合必须一致）、错误映射、契约测试与验收登记。

---

## 11. A1～A4 开发计划

### A1 · Cookie Vault 与手动导入（不实现登录窗口）

- `auth/cookie-vault.ts`、`auth/profile-manager.ts`、导入解析器（`auth/cookie-import.ts`）、原生文件选择 adapter。
- IPC：`AUTH_PROFILE_LIST` / `AUTH_PROFILE_IMPORT` / `AUTH_PROFILE_IMPORT_CONFIRM` / `AUTH_PROFILE_DELETE`（§6.1）。
- UI：`panels/auth-panel.js`「账号与认证」+ `settings.js` 注册 + `index.html` 装载链 + 四处同步。
- **禁止**：登录窗口、`--cookies-from-browser`、改 yt-dlp 参数构造、改 `request.ts`、把 Cookie 原文写进任务快照。
- 建议常量（A1 落地时确认）：导入票据 TTL 5 分钟、单次消费、同时最多 1 张票据；单文件大小上限与最大行数按「能拒绝病态输入」设定并写进决策。

### A2 · Cookie Resolver 与下载链路集成（最关键工程阶段）

- `auth/cookie-resolver.ts`、`auth/cookie-task-lease.ts`、`auth/validation.ts`。
- 注入点（**先完整追踪实际调用流程再动手**）：
  - 预检：`site-support-network.ts` / `site-support-service.ts`（+ verdict key 纳入 `profileId`）
  - 入队：`m4-defaults.ts` → `m4-intake-{single,playlist,txt}.ts`（三条链路**都要**覆盖）
  - 执行：`core/src/task-queue/task-queue.ts`（新可选端口；probe 与 download 共用租约）
  - 落盘：`core/src/task-queue/snapshot-projection.ts`（`cookiesFile` 置 null）
  - 记录：`packages/shared/src/task.ts`（`TaskRecord.auth` append-only）
- 启动清扫挂点：`startup/host.ts` 现有清扫区。
- **禁止**：改 `request.ts`；为了本功能改变现有 `--cookies` 参数的安全边界；只让单视频链路支持 Cookie。

### A3 · Electron 应用内登录与 Auth Provider Registry

- `auth/auth-provider-registry.ts`、`auth/electron-auth-session.ts`、Cookie 导出（Netscape 转换）。
- UI：`auth-panel.js` 补登录 / 完成登录 / 登录中 / 成功 / 失败 / 重新登录 / 退出登录 / 删除账号 / 过期提示 / 来源展示。
- **若没有确认兼容且允许嵌入式登录的 Provider**：只完成通用框架 + Mock 测试，并**明确报告尚未接入真实网站**，不得虚报完成。

### A4 · 网站兼容性、回归与最终验收

- 兼容矩阵候选：Vimeo / YouTube / Bilibili——**都是测试候选，不得默认认定已兼容**；
  涉及登录策略与官方要求时**优先查官方文档与条款**，不凭经验推测。
- 完整回归（单视频 / Shorts / 播放列表 / TXT 批量 / 字幕 / 音频 / 并发 / 重试 / 恢复 / 取消 / 代理 / UA / URL 预检 / 支持网站列表 / 组件更新 / 任务日志 / 配置迁移）。
- 安全回归（§12 的安全行）。
- 文档：`README.md` + `README.zh-CN.md`（**必须同时改**）、`AI-MAINTENANCE.md`（功能 → 文件映射与 IPC 说明）、`DECISIONS.md`。
- 新增测试纳入现有 CI；**不得**删旧测试、降覆盖率标准、改旧截图结论；UI 截图只重建实际受影响的用例；
  **禁止**把需要真实账号凭据的测试设计成公开 CI 测试。

---

## 12. 完整测试矩阵

> 全部使用**虚构 Cookie fixture / Mock**，**不得**把真实账号凭据提交进仓库。
> 每项标注层级：L0 纯单测 / L1 契约 / L2 集成（离线）/ L3 真机。

### 12.1 A1 · 导入与 Vault

| # | 用例 | 层 |
|---|---|---|
| 1 | 合法 Netscape cookie 文件导入成功，元数据正确 | L0 |
| 2 | 空文件拒绝 | L0 |
| 3 | 格式错误（非 Netscape / 字段数不对）拒绝 | L0 |
| 4 | 超大文件拒绝 | L0 |
| 5 | 字段数量超限拒绝 | L0 |
| 6 | 非 UTF-8 / 编码异常拒绝 | L0 |
| 7 | 过期 Cookie 被丢弃并计数 | L0 |
| 8 | HttpOnly（`#HttpOnly_` 前缀）保留 | L0 |
| 9 | Secure 标记保留 | L0 |
| 10 | Session Cookie 保留（不被误当过期） | L0 |
| 11 | host-only 与 domain cookie 区分正确 | L0 |
| 12 | 畸形 / 无法安全解析 → 整批拒绝 | L0 |
| 13 | 同网站重复导入 → 明确替换语义 | L0/L1 |
| 14 | Profile 删除（密文与元数据一并清理；**不动用户原文件**） | L0 |
| 15 | Vault 密文损坏 → fail-closed | L0 |
| 16 | 元数据 JSON 损坏 → 拒绝加载、不覆盖写 | L0 |
| 17 | 加密不可用 → 拒绝，不降级明文 | L0 |
| 18 | 原子写失败 → 零内存变更零残留 | L0 |
| 19 | 票据 TTL 过期 / 重复消费 / 超数量上限 | L0 |
| 20 | 恶意 IPC payload（多余键 / 类型错 / 超长）拒绝 | L1 |
| 21 | **任意文件路径注入被拒**（Renderer 传路径） | L1 |
| 22 | Cookie 值不出现在日志 | L0 |
| 23 | Cookie 值不出现在错误报告 / 崩溃报告 | L0 |
| 24 | Renderer 无法获取 Cookie 原文（DTO 断言） | L1 |
| 25 | 普通配置导出不包含 Cookie 内容 | L0 |
| 26 | 面板注册契约（零 DOM / 零 bridge 加载） | L0 |
| 27 | E2E 基线：新增面板的装载链（PNG 0px） | L2 |

### 12.2 A2 · Resolver、租约与下载链路

| # | 用例 | 层 |
|---|---|---|
| 1 | 公开下载无 Cookie 时流程不变 | L0/L2 |
| 2 | 已配置 Profile 后解析正确 | L0 |
| 3 | 错误域名的 Cookie 被拒绝（`example.com` ≠ `notexample.com`） | L0 |
| 4 | 子域边界：授权子域通过、未授权子域拒绝 | L0 |
| 5 | 不同 Profile 不串号 | L0 |
| 6 | 并发任务各自独立 Cookie 文件 | L0/L2 |
| 7 | **同一任务 probe 与 download 使用同一份工作文件** | L0/L2 |
| 8 | 单视频链路 | L2 |
| 9 | 播放列表批量链路 | L2 |
| 10 | TXT 批量链路 | L2 |
| 11 | **预检与下载使用同一 profileId**（含 verdict 缓存 key 覆盖） | L0/L2 |
| 12 | 正常完成后清理 | L0 |
| 13 | 取消后清理 | L0 |
| 14 | 失败后清理 | L0 |
| 15 | 异常退出后启动清扫 | L0/L2 |
| 16 | 清理失败记稳定码（不含路径与内容），下次启动继续 | L0 |
| 17 | Profile 删除后的恢复行为（明确错误，不换账号） | L0 |
| 18 | 删除 Profile 时在跑任务继续、后续签发被拒 | L0 |
| 19 | 旧任务快照兼容（无 `auth` 字段 / 旧 schema） | L0 |
| 20 | Cookie 文件路径不进日志、不进快照 | L0 |
| 21 | legacy `network.cookiesFile` 兼容且同样脱敏 | L0 |
| 22 | 代理不回归 | L0/L2 |
| 23 | UA 不回归 | L0/L2 |
| 24 | URL 支持预检不回归 | L0/L2 |
| 25 | 视频 / 音频 / 字幕 / 播放列表 / TXT 流程不回归 | L0/L2 |
| 26 | 任务取消与重试不留凭据文件 | L0 |
| 27 | 产物封链根集合不受 auth-work 影响（`artifact-acceptance` 不把凭据目录当根） | L0 |
| 28 | 新增认证错误码：契约 / i18n 双字典 / 错误映射 / 验收登记 | L0/L1 |

### 12.3 A3 · 应用内登录

| # | 用例 | 层 |
|---|---|---|
| 1 | Registry 与 Extractor 列表完全分离（不互相推导） | L0 |
| 2 | `allowedNavigationOrigins` ≠ `cookieOrigins`（IdP 域名不导出 Cookie） | L0 |
| 3 | 独立 partition，不使用默认 Session | L0 |
| 4 | 登录窗口无 preload / 无 nodeIntegration / contextIsolation / sandbox | L0 |
| 5 | 权限 deny-all 双门生效 | L0 |
| 6 | 弹窗受控（`setWindowOpenHandler`） | L0 |
| 7 | 导航白名单（用 `details.url` 新签名） | L0 |
| 8 | Netscape 导出：HttpOnly / Secure / host-only / domain / session / 过期过滤 / 去重 | L0 |
| 9 | 导出域名只来自 `cookieOrigins` | L0 |
| 10 | 「Cookie 数量 > 0」不算登录成功 | L0 |
| 11 | 状态区分：已登录未验证 / 已验证 / 登录失败 / 过期 / 网站暂时无法验证 | L0 |
| 12 | 跨 Profile Session 不污染 | L0 |
| 13 | 登出后 Session Cookie 清理 | L0 |
| 14 | 恶意登录页无法访问本机资源 | L0 |
| 15 | UI 只显示非敏感状态 | L1 |
| 16 | 登录窗口拿不到主应用 IPC | L1 |
| 17 | 未接入真实网站时如实报告（不虚报） | — |

### 12.4 A4 · 安全与回归

| # | 用例 | 层 |
|---|---|---|
| 1 | Cookie 原文不进日志 / crash report / 错误报告 | L0 |
| 2 | Cookie 不进普通配置导出 | L0 |
| 3 | 工作副本不进用户下载目录 | L0 |
| 4 | Cookie 路径不进任务快照 | L0 |
| 5 | 不跨网站发送 Cookie | L0/L2 |
| 6 | 删除 Profile 清理相应认证数据 | L0 |
| 7 | 删除 / 过期的账号不被静默替换 | L0 |
| 8 | 退出应用清理临时敏感文件 | L0/L3 |
| 9 | 崩溃重启后发现并处理残留 | L0/L3 |
| 10 | Renderer 无法直接访问 Vault | L1 |
| 11 | 登录窗口无主应用 IPC 权限 | L1 |
| 12 | 全量功能回归（§11 A4 列表） | L0/L2 |
| 13 | CI 门禁（typecheck / tests / layering / frozen-gate / coverage ratchet / file-size） | CI |

---

## 13. 未决问题与需业主确认项

1. **登录站点范围**：A3 首批接入哪些 Provider，必须逐站实测并核对官方条款后由业主确认；**不得默认认定兼容**。
2. **legacy 与 Profile 的优先级**（§7.1）：本文件提议「Profile 优先、来源可见」。若业主希望 legacy 优先或互斥，需在 A2 前确认。
3. **删除 Profile 时在跑任务**（§7.8）：本文件提议「已签发租约跑完、后续签发被拒」。
4. **导入常量**（票据 TTL / 文件大小上限 / 最大行数）：A1 落地时确认具体值并写进决策。
5. **`<dataDir>/auth-work` 是否与 `<dataDir>/work` 同级**：本文件提议独立目录（凭据与续传文件生命周期不同）。
6. **真机验证**：A1–A3 全部为离线单测 + headless；打包版真机验证按铁律 9 由业主点名后才做。

---

## 14. 本文件的维护规则

- 本文件是**设计文档**，不是维护手册：实现落地后，路径 / 规则 / 契约 / 分诊顺序要回写进 `docs/AI-MAINTENANCE.md`（A4）。
- 每个阶段（A1–A4）完成后在 `docs/DECISIONS.md` 追加对应决策记录，**不改写本文件的已冻结结论**，改动另立新决策。
- 与历史里程碑文档（PRD / ARCHITECTURE / REPORT）冲突时：**以 D-341 及后续决策为准**，历史文档保持原样。
