# resources/runtime/win-x64 — M1 运行时前置（HANDOFF §12.4 / §12.10）

> 二进制 **不入库**（`.gitignore` 忽略 `*.exe` / `*.dll` / `*.zip` / `ffmpeg/`）。
> 文本资产（`runtime-manifest.json`、`runtime-manifest.schema.json`、`SHA2-256SUMS`、
> `FFMPEG-LICENSE.txt`、本 README）入库。

## 来源（精确 URL / tag，逐项 SHA-256 见 runtime-manifest.json）

| 文件 | 来源 | tag / 版本 | 许可证 |
|---|---|---|---|
| `yt-dlp.exe` | `https://github.com/yt-dlp/yt-dlp/releases/download/<tag>/yt-dlp.exe` | 确切 tag 见 `resources/runtime-lock.json` 的 `components.ytdlp.tag`（打包时取上游最新并写入 lock，D-365） | Unlicense（standalone exe 含第三方组件，NOTICE 在 M5 补齐） |
| `SHA2-256SUMS` | `https://github.com/yt-dlp/yt-dlp/releases/download/<tag>/SHA2-256SUMS` | 同 `components.ytdlp.tag`（与 `yt-dlp.exe` 必须同一 tag，D-365） | — |
| `node.exe` | `https://nodejs.org/dist/v24.22.2/node-v24.22.2-win-x64.zip` 内 `node.exe` | `v24.22.2` | MIT |
| `ffmpeg/*` | `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-22-12-44/ffmpeg-n9.1-55-g7b14643730-win64-lgpl-shared-9.1.zip` 整个 `bin/` 原样 | 钉住的 dated tag `autobuild-2026-12-22-12-44`（n9.1 线；D-330 收口、D-368 bump，常量在 `fetch-runtime.mjs` 的 `FFMPEG_TAG` / `FFMPEG_PINNED_ASSET` / `FFMPEG_PINNED_SIZE`） | LGPL（zip 内 `LICENSE.txt` 为 LGPLv3 文本，见 `FFMPEG-LICENSE.txt` 与 DECISIONS D-08） |
| `FFMPEG-LICENSE.txt` | 同上 zip 内 `LICENSE.txt` | — | LGPLv3 全文 |
| `aria2c.exe` | **不捆绑**，用户自备 | `1.37.x` | GPL-2.0-or-later |

> **D-365 · yt-dlp 以 lock 为准**：打包（唯一入口，直接 `node scripts/pack-desktop.mjs --output=dist-<ver> --win=nsis`，不经 npm/pnpm script）用
> `fetch-runtime.mjs --only=all --latest --require-latest` 取上游最新版；
> 解析失败不会回退钉住版本（exit 3），`fallback:true` 的 lock 也不能通过正式打包。
> `--finalize` 只从 `resources/runtime-lock.json` 读取 `version / sourceUrl /
> releaseTag`，且要求 lock 的 `sha256 / sizeBytes` 与盘上 `yt-dlp.exe` 一致。
> 下载缓存按 tag 隔离（`yt-dlp-<tag>.exe` / `yt-dlp-<tag>.SHA2-256SUMS`），
> 保证二进制与官方校验文件同源。

ffmpeg 的滚动 `latest` 指针已按 D-330 收口：`fetch-runtime.mjs` 钉 **dated autobuild tag**
（`FFMPEG_TAG` / `FFMPEG_PINNED_ASSET` / `FFMPEG_PINNED_SIZE` 三常量，bump 四步写在脚本头），
manifest 的 `sourceUrl` / `releaseTag` 指向不可变地址，上游重发 `latest` 不再让 CI 变红；
上游按窗口清理旧 dated tag 时会 404——那是显式失败，按脚本头四步 bump 即可。
**D-368 就是这样一次 bump**：钉住的 `autobuild-2026-12-08-12-40` 在 2026-12-23 已被上游清理
（资产 404，CI 第 9 步红），已换成 `autobuild-2026-12-22-12-44` +
`ffmpeg-n9.1-55-g7b14643730-win64-lgpl-shared-9.1.zip`（82,925,679 B）。
`latest`（n9.0 那行）是收口前的旧写法，已随本表订正。

## 重建命令

```bash
node scripts/fetch-runtime.mjs --only=ytdlp
node scripts/fetch-runtime.mjs --only=node
node scripts/fetch-runtime.mjs --only=ffmpeg
node scripts/fetch-runtime.mjs --finalize
node scripts/fetch-runtime.mjs --only=ytdlp --verify-only
node scripts/fetch-runtime.mjs --only=node   --verify-only
node scripts/fetch-runtime.mjs --only=ffmpeg --verify-only
npm run check-runtime
```

## 路径约定（最容易踩坑）

- `items[].path` 是**相对 runtime 根**的 POSIX 路径，**不含 `win-x64` 这一层**。
- 开发态 runtime 根 = `<项目根>/resources/runtime/win-x64`；
  打包态 = `process.resourcesPath/runtime`（`extraResources from: win-x64 → to: runtime` 平铺）。
- 两态共用**同一份** `runtime-manifest.json`，路径零改写。
- DLL 与 `ffmpeg.exe` / `ffprobe.exe` **同目录**；`--ffmpeg-location` 已在 U3 实测支持（D-01/U8），
  另有 PATH 前置兜底。
- 运行时**绝不进 asar**；所有 spawn 用绝对路径 + `argv[]` + `shell:false` + `windowsHide:true`。
