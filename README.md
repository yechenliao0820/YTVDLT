# YTVDLT

**English** · [简体中文](README.zh-CN.md)

[![Latest release](https://img.shields.io/github/v/release/yechenliao0820/YTVDLT?style=flat-square&color=1d63b8)](https://github.com/yechenliao0820/YTVDLT/releases)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)
![Renderer](https://img.shields.io/badge/renderer-zero--dependency-eef2f6?style=flat-square)
![License](https://img.shields.io/badge/license-Non--Commercial-orange?style=flat-square)

A focused Windows desktop downloader for video and audio. **Install it and it
works**: `yt-dlp`, FFmpeg, Node.js and aria2c ship inside the installer, so there
is no Python / Node / FFmpeg setup, no `PATH` editing and no "engine not found"
dialog on first launch.

- Platform: Windows 10 (1809+) / Windows 11, x64
- Shell: Electron 45, TypeScript; the renderer is plain HTML/CSS/JS with **zero
  runtime dependencies**
- Download engine: bundled `yt-dlp`, verified and replaceable at runtime
- Maintainability: a one-way layering rule keeps all queue logic offline-testable

## Latest release — 0.3.9

| | |
|---|---|
| Released | 2027-01-01 |
| Artifact | `YTVDLT.Setup.0.3.9.exe` — NSIS installer, Windows x64, 229,562,133 B |
| SHA-256 | `3574f2882f160684c5f49a10e852906ff21bc2acb4ebc8795e6773dcbb54f427` |
| Tag / release baseline | `v0.3.9` |
| Downloads | [Release 0.3.9](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.9) · [all releases](https://github.com/yechenliao0820/YTVDLT/releases) |

**What changed in 0.3.9** — pause/resume comes to both video downloads and the
app update, transient failures now retry automatically, and three audit rounds
are closed (D-381…D-386).

**Queue pause and resume.** Queue cards and the task detail page gain
"Pause / Resume": pausing is allowed during the transfer stage only — merge /
postprocess / verify stages explain why it is refused. Partial files are kept
and resuming continues the same task from real progress; paused tasks survive a
restart without auto-starting; an explicit cancel always wins; a second
concurrent pause is refused instead of overwriting the first.

**Installer pause and resume.** Installer downloads can be paused; after a
restart a valid partial is discovered as "paused" without any network access and
resumes from the real byte offset over HTTP Range. Cancelling removes the
partial files; unfinished / unverified bytes never reach install.

**Smart automatic retry.** Network timeout / DNS / HTTP 429 / site-unavailable /
engine-script failures retry automatically up to 3 times (3 / 9 / 27 s
deterministic backoff; 15 / 45 / 120 s for 429) without holding a concurrency
slot; cards show the countdown in both languages. 403 / auth / disk / missing
engine / unknown errors never auto-retry, and the manual retry stays available.

**Earlier: 0.3.8** — bundled `yt-dlp` refreshed via a committed runtime lock,
update-chain and in-app account fixes, the advanced format picker in
production, and progress-truncation fixes (D-365…D-376).

**Earlier: 0.3.7** — update reliability, a stable data directory, and two
trust fixes (D-354…D-364).

**Updates and installation.** The in-app updater now copies the installer outside
the install directory and launches it only through the ACK/GO waiter; processes are
matched by full executable path, so only this installation is touched. The waiter
ACK budget is raised to 8 s for cold PowerShell starts, and the one-time upgrade
guard for 0.3.5 / 0.3.6 stops first when an instance in another directory is still
running, asking you to close every YTVDLT instance (including portable).

**Data directory and migration.** Installed builds keep user data in
`%APPDATA%\YTVDLT` regardless of whether the install directory is writable; only
portable builds use their own folder. Upgrading from 0.3.5 / 0.3.6 copies config,
encrypted credentials, history, tasks, covers and logs out of the old install
directory before it is uninstalled — staged, per-file SHA-256 verified, and aborted
with both copies preserved on conflict. A manual install that changes the directory
migrates from the previously registered location; interrupted auth vault/temp files
are logged and ignored instead of blocking with error 14.

**Queue, UI, security.** Queue cards show "Audio stream · not started yet" while the
video stream downloads; switching languages no longer flashes white (the cover is
gone, the reload uses the 220 ms page-enter animation); and the public-suffix
snapshot now stores punycode (`xn--`) variants alongside Unicode so IDN public
suffixes can no longer authorize unrelated sibling sites. D-354 also brings
electron-builder 26.18.1 / electron-updater 6.8.12.

The installer is **not code-signed**; SmartScreen will warn once on first run.

## Screenshots

All images below were regenerated from the **actual UI pages** in headless
Chromium at 1280×800 (the task-detail shot is 1280×480). Task rows are
representative sample data injected into the real renderer — the same mechanism
the E2E suite uses — so the cards show several states at once: downloading,
parsing, completed, cancelled, failed, plus two local file-state hints, and one
merged download reporting its product size (`Total 308 MB`) rather than a single
stream's bytes. The accounts shot is the state of a fresh install (all three
sites "not signed in"); once a site is signed in, its row reads
"Signed in: <site>" and the button becomes "Sign in again".

| Download queue — light theme (Chinese), with file-state hints | Download queue — dark theme (English) |
|---|---|
| ![Queue](docs/assets/queue.png) | ![Queue, dark](docs/assets/queue-dark.png) |

| Settings — section list follows the scroll | Settings → About — licence table and full English text |
|---|---|
| ![Settings](docs/assets/settings.png) | ![Licences](docs/assets/settings-licence.png) |

| Settings → Accounts & authentication — per-site sign-in state and manual cookie import |
|---|
| ![Accounts](docs/assets/settings-auth.png) |

| Delete confirmation — files option is an explicit tick | Update dialog — release notes from GitHub |
|---|---|
| ![Delete dialog](docs/assets/delete-dialog.png) | ![Update dialog](docs/assets/update-dialog.png) |

| Task detail — artifacts, state and seven actions |
|---|
| ![Task detail](docs/assets/task-detail.png) |

The repository's social preview image is regenerated too, at 1280×640
(`docs/assets/social-preview.png`).

To regenerate them: `node scripts/capture-readme-shots.mjs` (writes only
`docs/assets/*.png`, never touches git or the E2E baselines).

## What it is

An Electron shell that does three things and nothing else: it orchestrates a
queue, it renders a static UI, and it supervises `yt-dlp` as a child process.
The interesting part is the boundary:

- `packages/core` is pure TypeScript — it may **not** import `node:fs`,
  `node:child_process` or `electron`; every external capability arrives through
  an injected port.
- `packages/engine-ytdlp` builds argv, parses progress lines and validates
  artifacts; network and disk still come from ports.
- `packages/ui` is a dependency-free static page set; it talks to the main
  process through one whitelisted `contextBridge` surface. The renderer never
  touches the filesystem.
- `apps/desktop/src/main/adapters/` is where real `node:*` and Electron
  capabilities are wired in.

That is what makes the queue logic, progress parser, update decision path,
error mapper and local-file state probe testable offline against an in-memory
filesystem. `scripts/check-layering.mjs` enforces the boundary.

## Features

### Downloading

- Paste a link, choose **video** or **audio**, pick a resolution preset
  (best / 2160p / 1440p / 1080p / 720p / 480p / 360p / lowest) or an audio
  bitrate (192 / 128 / 64 / 32 kbps, with optional MP3 or M4A transcode).
  *Lowest* is a real choice again: it asks the engine for the smallest stream by
  relative ordering rather than pinning a number, so a 480p-only source gives
  480p and an audio-only source is not given an invented video stream. (D-133)
- Batch import: paste a TXT list (one URL per line) or a playlist link. A
  playlist is probed live, previewed and selected by default, then confirmed
  once into N independent tasks — each with its own cancel / retry.
  (D-129, D-130)
- **Optional folder classification.** Turn on *subfolder by extractor* /
  *subfolder by playlist* and downloads land under
  `<output>/<Extractor>/<Playlist>/` instead of one flat folder — the layers
  are part of the engine's output template, so the on-disk tree matches what
  was configured. (D-275)
- **Supported sites, read from your own engine.** The panel lists what the
  bundled `yt-dlp` actually reports (`--list-extractors`) — site count,
  sub-extractors, engine version — with search, sort, refresh and paging. There
  is no fallback list, by design: if the engine cannot be read, the panel says
  so instead of inventing names. `GenericIE` is called out separately, because
  it claims any http(s) URL. (D-134)
- **Support pre-check before a URL joins the queue.** A submission is classified
  as `SUPPORTED` / `UNSUPPORTED` / `NO_MEDIA` / `INDETERMINATE` / `TIMEOUT` /
  `CANCELLED` by the same engine, and **only an unambiguous "unsupported" is
  blocked** — everything else is let through and fails with the engine's own,
  more accurate error if it really fails. A page that simply has no video is
  *not* reported as an unsupported site. The single-link box asks the engine
  **before** creating a task: a clear refusal is shown in the UI language, and
  an unconfirmed verdict (no media / indeterminate / timeout) asks whether to
  queue it anyway instead of enqueueing silently. **An in-flight pre-check can
  now be cancelled** — the single-link box offers a stop button, and TXT /
  playlist imports show "checked / total" alongside a cancel action. Cancelling
  terminates the engine child process and **queues nothing**; the batch reply is
  explicitly marked "cancelled". (D-134, D-139, D-156)
- Real filenames: `--restrict-filenames` is no longer silently enabled, so CJK
  titles, spaces and punctuation survive. Existing configs are migrated
  (schema v1 → v2). A repeated download is saved as a separate ` (1)` / ` (2)`
  copy instead of being reported as `ALREADY_DOWNLOADED`. (D-110, D-101)
- Live progress that says something: percentage, downloaded / total size,
  transfer speed and remaining time — each shown only when the engine can
  report it. Unknown percent stays an honest indeterminate animation; a real
  `0` is still `0.0%`. (D-107, D-111, D-112)
- **A finished task reports the size of the file you got.** A merged
  `video+audio` download runs two transfers and then combines them, so the
  transfer numbers are not the product: a 245 MB video used to end on its 50 MB
  audio stream. Every stream is tracked separately, the task percentage is
  byte-weighted (never an average of percentages), and once all streams have
  finished the card shows the measured size of the file on disk. (D-345, D-353)
- yt-dlp's native downloader is the default. The optional external aria2c
  downloader suppresses yt-dlp's progress template entirely — in an A/B test a
  17.6 MB clip produced **0** progress lines under aria2c vs **6** natively,
  and a 14:56 1080p HLS stream took 89 s vs 24 s (3.7×). Those numbers are
  specific to that clip and environment, not a universal benchmark.
- While a task is active the queue polls every 400 ms and patches only the
  numbers in place, so cover thumbnails do not flicker. Idle polling stays at
  1.2 s. (D-112)
- **Command templates.** Save a named, reusable set of yt-dlp arguments (one
  argument per line) from *Settings → Templates*, and delete them again. Every
  argument is validated against a positive allowlist on the main side —
  `--exec`, `--config-locations`, `--cookies-from-browser` and friends are
  rejected rather than trusted. Editing an existing template is not exposed
  yet; the store already supports it. (D-139)
- **Smart automatic retry.** Recoverable transient failures (`NETWORK_TIMEOUT` /
  `DNS_FAILURE` / `HTTP_429` / `SITE_UNAVAILABLE` / `EJS_FAILED`, and only when the
  error itself is marked retryable) wait and re-enter the queue automatically:
  3 / 9 / 27 s for ordinary failures, 15 / 45 / 120 s for `HTTP_429`, up to three
  automatic retries per task. Waiting releases the concurrency slot and a due retry
  joins the FIFO tail. Auth failures, 403, membership, disk full, permission,
  missing runtime, `UNKNOWN` and `ARTIFACT_INCOMPLETE` are never auto-retried. Cards
  and the detail page show "Auto-retry 1/3 · in 3s" / "Re-queuing" / "Auto-retries
  exhausted — retry manually" while keeping the real error and manual retry; manual
  retry or removal cancels a pending wait immediately, and a restart never resumes
  an unstarted retry. (D-381)
- **Pause and resume downloads (D-383).** A running transfer can be paused in the
  queue card or the detail page; the process tree is killed with `taskkill /T /F`
  (no orphaned ffmpeg), the `.part` data in the per-task temp dir is kept, the
  slot is released and the FIFO starts the next task. Resuming uses the same
  task id / request / temp dir, re-enters the FIFO and lets yt-dlp continue
  natively. Paused is a real state (`Running→Paused→ReadyWithInfo`, never
  Completed / Canceled / Error, never auto-retried, never auto-started on boot,
  never written to history). Pausing is refused once merging / post-processing
  / verification has started. A task left Paused survives a restart.
- **Pause and resume the app-update download (D-384).** The installer download
  is pausable too: a stable `.part` file plus atomic resume metadata (version,
  asset, size, published SHA-256, original asset URL, strong ETag or
  Last-Modified) live beside the staging file. Resume sends `Range` + `If-Range`
  and validates `206 Content-Range`, `416` and validator conflicts strictly;
  `200` falls back to a full re-download and never appends. A restarted app
  detects a valid partial as `paused` and never resumes the network on its own;
  `cancel` deletes the partial; only bytes that pass size + SHA-256 + PE checks
  and the existing publish-aside flow ever become `ready` / installable.
- Cancel, retry, open file, open folder, multi-select, sort, bulk delete and
  clear history.

### Output you can trust

- Subtitle language filters, automatic captions, embedding and separate
  subtitle files are resolved by the download plan into yt-dlp arguments.
- After every download the artifact is verified: byte-level checks, `ffprobe`,
  full decode, duration tolerance and stream integrity. A truncated file is
  reported as a **failure**, not as "completed".
- Downloading does not end at 100%: merging, post-processing and verification
  are shown as real stages (*Merging video* / *Finalizing*); the green full bar
  appears only after verification passed. (D-115)
- Per-task detail and log pages, plus a copyable error report with the media URL
  redacted. Failed cards also carry a one-line plain-language reason such as
  *Network connection failed*. (D-109)

### Local files and the task lifecycle

This is the area 0.2.8 concentrated on. A task's history record and the file on
disk are two different things:

- **Deletion is idempotent.** `ENOENT` / `ENOTDIR` mean the local cleanup is
  already complete, so the record is still removed. File-in-use, permission and
  drive errors are *not* swallowed: the record is kept and the real OS reason
  is shown. (D-120)
- **No cross-task damage.** If another live task still references the same
  physical file, that file is skipped rather than recycled. No deletion is
  widened beyond the paths the engine recorded for this task.
- **On-demand file state.** Only completed tasks are probed, against the
  recorded artifact path — there is no directory scan. Results are cached for
  1.5 s and force-refreshed on load, on page re-entry and on every open action.
  Buckets are `present / missing / inaccessible / unavailable / invalid`.
- **Honest feedback.** A missing file never blocks opening its original
  folder; a transient drive error is never reported as "the user deleted it".
  Cards get a quiet hint, keep their *Completed* badge, and are never hidden or
  auto-removed. (D-120)
- Files always go to the **Recycle Bin** via `shell.trashItem` — never `rm -rf`.

### Comfort

- Cover thumbnails cached locally with a persistent index, configurable caps
  (128 MiB / 500 files / 30 days), automatic pruning and an "in use" guard.
  Pruned covers also go to the Recycle Bin. (D-103)
- Global navigation bar, a single fullscreen authority (menu F11 and the UI
  button share it), light / dark / follow-system theme, accent colours,
  reduced-motion support and responsive main-window layouts. Frozen screenshot
  pages keep their fixed 1280×800 canvas. (D-106)
- Chinese and English UI, switchable at runtime, with a shared key catalogue.
- Private mode: clears the task history when the window closes, and never
  touches your files.
- Download location picker: video and audio can live in different folders; the
  chosen folder is checked for write access **before** it is saved.
- Settings organised in panes, with a section list that follows the scroll and
  jumps on click. Settings → About now states the licences layer by layer.
- The version label comes from the main process (`APP_INFO`); navigation and
  language switches no longer lose it, and an unknown version shows `v—`
  instead of a stale number. (D-114)
- **First launch follows the OS language**: Simplified, Traditional or any
  Chinese system starts in Chinese, everything else in English. The result is
  persisted immediately — every later start reads the saved value, and only a
  manual switch in Settings changes it. (D-147) The UI ships two languages,
  Simplified Chinese and English, so Traditional-Chinese systems see
  Simplified text.
- **A gentle "How is this version treating you?"**: asked once on the third
  launch of a version while no task is running — if you like YTVDLT, a Star
  on GitHub helps. At most twice per version, with *Maybe later* and *Don't
  ask again*; a new version may ask again. (D-148)

### Staying current

Two independent update paths, on purpose — a stale engine breaks every download
while the app itself is fine.

| | App | yt-dlp engine |
|---|---|---|
| Source | GitHub Releases of this repository | official yt-dlp release feed |
| Check | on startup (toggle), 6 h throttle, or manually | on startup (toggle), 24 h throttle, or manually |
| Verify | SHA-256 recomputed **both** before reusing a cached installer and immediately before launching it; baseline is the published `digest` or a `.sha256` sidecar; with neither, the cache is refused and the file is downloaded again | `SHA2-256SUMS` |
| Apply | download the installer, then **you** confirm the NSIS wizard | atomic `.new` → rename, rollback to `.bak` on mismatch |
| Skip | "don't remind me about this version" | — |

A suspicious file is quarantined (renamed), never permanently deleted; the app
never installs silently. When the installer is ready the button switches to
*Install now* and actually sends `install` — it no longer loops back through
`download`. (D-104, D-119)

The release-notes dialog explains the **whole interval you skipped**: read the
release list, keep every version between your build and the one on offer, and
print one block per version, oldest first. A machine on 0.3.0 upgrading to
0.3.1 therefore reads what 0.3.1 changed — aggregated from the live release
list — instead of one body that refers to a version it never ran. (D-140)

### Accounts and authentication

YTVDLT can use **your own** site credentials for downloads that need a signed-in
session. Everything lives in *Settings → Accounts & authentication*, and the
download engine is still yt-dlp — the app never re-implements a site's downloader.

**Manual cookie import — always available.** Import a Netscape
`cookies.txt` you exported yourself. The main process owns the native dialog and a
bounded read (10 MiB, 100,000 lines, 50,000 cookies, 16 KiB per line — counted in
bytes); the renderer never sees a path, a file name or a cookie value. You choose
which domains of the file become the account, and importing the same site again
explicitly replaces the previous credentials.

**In-app sign-in — Vimeo, Bilibili and YouTube are registered and usable.** Each site
gets its own isolated Electron session and a hardened window with no preload bridge;
once you sign in, only the cookies of **that site's declared origins** are exported —
identity providers such as `accounts.google.com` and the third-party tracking cookies a
login page sets are never exported. The navigation allow-list is filled from **measurement**,
not from documentation, and it includes each site's own captcha / risk-control frames
(Vimeo's hCaptcha, Bilibili's risk-control iframe) — block those and sign-in cannot finish.
All three use the "saved, unverified" strategy: the app never guesses from a status code
whether a sign-in took effect; what you can download, and at what quality, is decided by
the engine and the site itself.

**Each site states where you stand.** The site rows read "Not signed in" or
"Signed in: <site>" — before, they always offered the same "Sign in" button, so an
account that had been stored looked exactly like one that had not. A signed-in
site offers "Sign in again" instead; signing out (in the account list) deletes the
credentials *and* clears that site's session.

**The limits, stated plainly.** The full real-account sign-in path has **not** been exercised on
a packaged build yet (that needs your own account, and this project does not test with
someone else's credentials); if Google refuses embedded sign-in, use manual import for
YouTube — the capability is not closed because of it. **Closing the sign-in window does not
abandon the sign-in** (D-351): the window is only where the site asks you to authenticate, so
after scanning a QR code you can close it and press "Finish sign-in" — the site's cookies stay
in that site's isolated session partition. **"Cancel" is the one that abandons** it: it clears
that partition too, so the next attempt starts from the password prompt (a profile already
saved in the vault is untouched and keeps working). If the window refuses a navigation the
site needs, the app writes one log line with the origin and path — never the query string —
so a stuck sign-in can be diagnosed from `logs/app-*.jsonl` instead of guessed at.
Per-site evidence, origin lists and what remains unverified are in `docs/DECISIONS.md` D-348.

**How an account is used.** One profile per site. A download URL is resolved to a
profile once, before it is queued, and the pre-check and the download then use that
same account. So do the format-list, subtitle and playlist previews — a file list probed
under one account is never reused by a download bound to another (a changed account means
a fresh probe); **playlists are strictest: confirming a preview after switching accounts is
refused as a whole batch and asks you to preview again**, rather than downloading the list
you saw with somebody else's credentials. Every task gets its **own** short-lived working copy
of the cookies
under `<dataDir>/auth-work/`, carrying the cookies of the **site** being downloaded
(parent and child hosts count as one site, so a `player.vimeo.com` link still gets the
`vimeo.com` login cookie) and deleted when the task ends (direct unlink, never the
recycle bin). A profile that was deleted,
has expired or cannot be decrypted is an **explicit error** — the app never quietly
falls back to another account, to a legacy `network.cookiesFile`, or to an anonymous
download.

**Where credentials live.** Cookies are encrypted with the OS key store (Electron
`safeStorage`) under `<dataDir>/auth/vault/`; only non-sensitive metadata (id,
display name, domains, status, counts) is kept in plain text. If OS encryption is
unavailable the app **refuses** to store anything — it never downgrades to
plaintext. Cookie values, passwords, tokens and working-copy paths never reach the
renderer, the logs, crash or error reports, the ordinary config export, or the task
snapshot.

**Not supported, on purpose.** Reading Chrome/Edge profiles or any other browser
credential store (`--cookies-from-browser` is blocked in three places); working around
Google's embedded-OAuth policy (when the policy disallows embedded user agents, the app
offers manual import and **no** workaround); and anything that would circumvent DRM,
paywalls, memberships, captchas, anti-bot defences, geo- or age restrictions, or generate
something like a PO Token. When a site refuses a request, the app stops and reports it —
no retry under another account, no silent fall back to anonymous, no technical workaround.

**Cookies only ever apply to one site.** The rule is the registrable-domain boundary, not a
substring test: `example.com` never reaches `notexample.com`, and **public suffixes** —
`co.uk`, `com.cn`, `github.io`, names under which unrelated parties register — can never act
as an account's authorized domain. A cookie file that carries one covers nothing at all,
even if it is imported (D-349).

**Failures are told apart.** Expired sign-in, an account without access to that resource,
an unavailable video, no downloadable format, and a temporarily broken site are five
different sentences, each taken from the engine's own `ERROR:` line; a login hint the
engine prints on a `WARNING` line never becomes the reason a download is reported failed.

**Known limits.** A cookie file that exists is *not* proof that the credentials
work: an imported account shows as "configured, not verified" until a validation
strategy says otherwise, and sites without a reliable check stay honestly
unverified. Expiry is decided by the site, never guessed by the app.

### Known limitations

Stated plainly rather than glossed over:

- The live playlist batch flow (probe → preview → select all by default → one
  confirmation → N independent tasks) is wired to the real engine. The queue's
  live format selector (video-only / audio-only / merged streams, structured
  selection → `DownloadRequest.format.formatId` → `-f`) is wired too; the legacy
  M3 playlist picker and M3 format dialog remain fixture-driven previews kept
  as frozen baselines and are not part of the production path. The format
  selector is covered by automated tests (the real handler → request → argv
  chain) and by offline `--simulate` runs of the bundled yt-dlp; it has **not**
  yet been clicked through in a packaged window against a real site. Picking a
  video-only stream with no audio is allowed and produces a file without sound
  (the panel states this in its summary). The acceptance evidence (source /
  automated / GitHub CI kept separate) and the 15-item Windows installer
  manual checklist are in
  [`docs/FORMAT-PICKER-ACCEPTANCE.md`](docs/FORMAT-PICKER-ACCEPTANCE.md): every
  checklist item is currently Pending until the owner packs the current `main`
  into an installer and fills in actual results.
- The installer is unsigned; `Engine: unknown` can still appear in an error
  report; post-processing stages have no speed / ETA because the engine does
  not report one.
- The supported-sites panel and the URL pre-check have been run against the
  real engine **both offline and online**: a two-round live audit (2026-11-12)
  covered a dedicated extractor, two GenericIE pages, a media-less page, an
  age-gated video and an unavailable one, with **0 misclassifications**, and
  confirmed that *lowest* selects the minimum available video height (144p on
  the 144/240/360/480/720/1080 source). The DNS-rebinding gap is closed
  (D-143): every outbound connection is pinned to a policy-verified resolved
  address, re-resolved and re-checked on every redirect hop; residual limits
  (such as a fully controlled resolver) are recorded under D-143. The
  hardening history lives in `DECISIONS.md` D-137 / D-138 / D-143.
- 0.3.1 was verified on a real machine (2026-11-15): eight core chains passed
  on the packaged installer — startup & version truth, the app update check
  (with live release-notes aggregation), component status, a real download
  into the Videos library, open-folder, delete-with-files (recycle bin),
  mid-download cancel, and the second-instance deep-link prefill. 0.3.2 through
  0.3.5 were validated by the automated gates (typecheck, the full suite with
  coverage, the screenshot E2E with its negative controls) plus packaging
  inspection (version resources, asar contents, icon payloads, SHA-256) — they
  were not installed and clicked through. The close-to-tray fix (D-220 / D-224,
  shipped since 0.3.2) is therefore fixed-in-code, pending field confirmation.
  YouTube and similar sites require reachable network access (direct or via
  your own proxy).
- App updates download the whole installer (no delta), and the portable build
  does not participate in self-update — it also cannot update the bundled
  yt-dlp in place, because it runs from a temp folder that is wiped on exit
  (D-333); use the installed build for engine updates.
- No real-device, all-sites coverage is claimed; the verification numbers in
  *Engineering and verification* are automated test results, not a field trial.
- The authentication stack (cookie vault, per-task credential working copies, in-app
  sign-in for three sites) is covered by automated tests plus one isolated-session
  probe; **a real-account sign-in has not been completed on a packaged build**. What
  is registered are the measured login entry points and origins — not a proof that
  signing in succeeds (D-348).

Full list: [`docs/AI-MAINTENANCE.md`](docs/AI-MAINTENANCE.md) §10.

## Release history — 0.2.2 → 0.3.7

Fourteen releases in thirty-one days. The trajectory moved from UI polish, through
download-core correctness, to edge cases that only appear after a file has been
moved or deleted outside the app — and then into a broad security, privacy and
real-machine-verification pass, followed by audit rounds that made private
mode and queue persistence mean exactly what they claim.

| Version | Date | Focus | Decisions | Release |
|---|---|---|---|---|
| 0.2.2 | 2026-11-08 | Settings panes with a scrolling section list; indeterminate wait animation; duplicate downloads saved as `(1)` copies; README split into EN/ZH | D-99…D-102 | [v0.2.2](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.2) |
| 0.2.3 | 2026-11-09 | Thumbnail cache pruning; updater SHA-256 re-verification; E2E browser auto-discovery | D-103…D-105 | [v0.2.3](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.3) |
| 0.2.4 | 2026-11-09 | Global navigation / fullscreen / theme / responsive layout; honest progress; one-line failure briefs; startup-phase audit | D-106…D-109 | [v0.2.4](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.4) |
| 0.2.5 | 2026-11-09 | Real (CJK) filenames; progress restored by dropping default aria2c; 400 ms polling and in-place progress patches | D-110…D-112 | [v0.2.5](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.5) |
| 0.2.6 | 2026-11-09 | `APP_INFO` version truth; post-download stages; safer delete dialog; default Videos folder; per-task temp-file isolation | D-114…D-118 | [v0.2.6](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.6) |
| 0.2.7 | 2026-11-09 | Updater install state machine; card button height adapts to large windows | D-119 | [v0.2.7](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.7) |
| 0.2.8 | 2026-11-10 | Idempotent deletion; on-demand local file state detection; layered licence pane with the full English licence | D-120 / D-121 | [v0.2.8](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.8) |
| 0.2.9 | 2026-11-10 | Native right-click edit menu in editable fields; settings placeholder shows `—` instead of a made-up path | D-122 / D-123 | [v0.2.9](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.9) |
| 0.3.0 | 2026-11-12 | Subtitle pipeline; TXT / playlist batch import; bounded engine output; dynamic supported-sites list and the six-state URL pre-check; HTTP / IPC / process-termination hardening; command templates | D-124…D-139 | [v0.3.0](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.0) |
| **0.3.1** | **2026-11-15** | Everything after 0.3.0, machine-verified: DNS-pinned outbound connections; CSP + deny-all session permission gate on every page; atomic config writes with corrupt-snapshot backup; config-domain whitelist; cancellable URL pre-checks; first-launch OS language; deep-link prefill fix; download-location root rejection; verifier-timeout honesty | D-140…D-213 | [v0.3.1](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.1) |
| **0.3.2** | **2026-11-17** | Private mode confirmed by the host before the UI claims it, and never persisted — a crash cannot resurrect the record; enqueue / retry / removal report a failed snapshot write instead of swallowing it; history reads no longer trust an existence probe; the updater refuses to install an installer it could not publish; plus the D-234…D-238 audit fixes | D-234…D-243 | [v0.3.2](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.2) |
| **0.3.3** | **2026-11-26** | Close-out of two online-audit rounds, no new feature surface: categorized downloads land in real `<Extractor>/<Playlist>` folders; the queue status line, delete-with-files checkbox, release-page button, log body and batch row list are visible again; a damaged `tasks.json` no longer bricks startup; unresolved `%VARIABLE%` in a configured download folder is refused up front; persist-first config / template / history writes; https-only covers; a second quit can no longer cut the shutdown cleanup short | D-244…D-282 | [v0.3.3](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.3) |
| **0.3.4** | **2026-12-03** | Update-chain fixes and audit close-out: in-app install quits first and installs after; cancelling an update download no longer reports a cleanup failure; a new "delete the installer after updating" switch; playlist titles containing `%(` no longer break batch downloads; a failed quarantine reports the real path; over-long `-o` templates are truncated on token boundaries | D-284…D-318 | [v0.3.4](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.4) |
| **0.3.5** | **2026-12-09** | Settings and update experience plus two online-audit rounds: a Download-control panel (speed limit, simultaneous downloads, fragment concurrency, IPv4-only); the engine update became a real surface — visible check, one-click download, progress, cancel; the portable build no longer offers in-app engine updates and says why; command templates edit in place; "shut down when this queue finishes"; an upgrade, a repair install or a portable restart no longer reports "runtime incomplete" on every launch; in-app install no longer kills its own installer; a probe killed by the 30 s limit reports a network timeout instead of "unknown error"; switching fullscreen no longer blanks the page | D-319…D-336 | [v0.3.5](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.5) |

| **0.3.6** | **2026-12-13** | The account system, plus a batch of correctness fixes (D-338…D-353, 78 files): a new Accounts & authentication surface (manual `cookies.txt` import with encrypted storage, in-app sign-in for Vimeo / Bilibili / YouTube in isolated sessions that export only the site's declared origins, one account bound through pre-check, previews and download, a per-task working cookie copy, public suffixes never authorized); byte-weighted multi-stream progress instead of a bar that jumps back to 0%, and a finished merged download reporting the measured product size; page switches that no longer flash white and outcome-coloured bars; the engine panel fixed so it reaches a terminal state; shutdown ownership decided by the system exit code; ownership errors separated from membership. Three real-machine fixes close it: Bilibili QR sign-in no longer freezes (the cross-domain hop was missing from the navigation allow-list), closing the sign-in window no longer abandons the sign-in, and each site row states its real sign-in status. README screenshots regenerated with a new accounts shot. | D-338…D-353 | [v0.3.6](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.6) |
| **0.3.7** | **2026-12-19** | Update reliability and data safety (D-354…D-364, 58 files changed since 0.3.6): in-app installers are staged outside the install directory, armed by the ACK/GO waiter and handled by exact executable path (electron-builder 26.18.1 / electron-updater 6.8.12); a one-time guard stops 0.3.5/0.3.6 upgrades when another install directory runs YTVDLT, and the waiter ACK budget is 8 s; installed builds keep user data under `%APPDATA%\YTVDLT` and the installer migrates old install-directory config/credentials/history/tasks/covers/logs with staging, per-file SHA-256 and conflict abort — manual installs that change directory migrate from the registered old location, orphan auth vault files are logged and ignored; restored tasks relocate old work paths; queue cards announce a pending audio stream; language switching no longer flashes white; IDN public-suffix punycode variants close the D-349 cookie bypass. | D-354…D-364 | [v0.3.7](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.7) |

0.3.7 is published, and everything landed through D-364 is in it. Details live in
[`docs/CHANGELOG.md`](docs/CHANGELOG.md) and [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Engineering and verification

Every change lands through the same gates; the table below is the standing
state of the repository (per-release numbers live in
[`docs/CHANGELOG.md`](docs/CHANGELOG.md), per-decision evidence in
[`docs/DECISIONS.md`](docs/DECISIONS.md)):

| Gate | Result |
|---|---|
| `pnpm typecheck` | 5/5 workspace packages successful (per-package `tsc --noEmit`) |
| Unit / contract / integration tests | **4,328 passed, 6 skipped (capability-gated), 0 failed across 248 files** (unit / contract: 235 files, 4,285 passed; integration: 13 files, 43 passed) |
| Coverage | statements 93.37% / branches 86.89% / functions 94.29% / lines 93.37% (floor 70, not raised; the zero-dependency UI itself is covered too) |
| Screenshot E2E | 31/31 cases + 5/5 deliberate negative checks; screenshot baselines untouched by the recent audit-repair rounds |
| `check-layering` / `frozen-gate` / `request.ts` freeze | 0 violations / passed / byte-identical |
| CI | GitHub Actions (`ci.yml`, `windows-latest`) runs typecheck, the full suite with coverage, layering and the frozen-file gate on every push to `main` and every PR; branch protection requires it to pass before merge, and all actions are pinned to commit SHAs |

The first CI runs failed on a clean runner for environment-only reasons
(missing fixtures, the intentionally uncommitted bundled runtime, CRLF
checkout) — the fixes committed fixtures, fetched the runtime before tests and
normalized line endings, without relaxing a single assertion (D-157 / D-158).
The suite also gained a UI-coverage harness that loads the zero-dependency
renderer scripts under fake browser globals so the coverage provider can see
them (D-187).

Design invariants worth knowing if you plan to modify the code:

- File deletion has exactly one primitive — `shell.trashItem`. Nothing in the
  adapter permanently unlinks a file.
- The renderer never sees a media URL in `TASK_LIST`, and never receives a
  remote thumbnail URL — only a local cached path. The task snapshot never
  carries a proxy password or signed CDN URLs.
- `packages/core` imports no `node:*`; `check-layering.mjs` fails the build if
  it ever does.
- Every IPC payload is validated against an explicit key whitelist before a
  handler runs.
- The supported-sites list and the URL verdicts come from the running engine.
  There is deliberately no hard-coded fallback, and the enqueue gate fails
  **open**: only a clear "unsupported" blocks a URL.

These are automated results, not a claim that every Windows device, DPI setting
or video site has been exercised.

## Requirements

- Windows 10 1809+ or Windows 11, x64
- No Python, Node.js, FFmpeg or `PATH` setup — the runtime is bundled

## Install

1. Open [Releases](https://github.com/yechenliao0820/YTVDLT/releases) and
   download `YTVDLT.Setup.<version>.exe`.
2. The installer is **not code-signed**, so SmartScreen warns once:
   *More info → Run anyway*.
3. Launch, paste a link, press **Paste & parse**. New installs save into the
   Windows **Videos** library under `YTVDLT` (`app.getPath('videos')`,
   following OneDrive / library redirection); audio goes to its `Audio`
   subfolder. Existing configs are not migrated. (D-117)

## Where things go

| What | Path |
|---|---|
| Default downloads (new install) | `%USERVIDEOS%/YTVDLT` and `…/YTVDLT/Audio` — resolved at runtime by the main process |
| Config / logs (writable install dir) | `<exe folder>\config\config.json`, `<exe folder>\logs\app-YYYYMMDD.jsonl` |
| Config / logs (read-only install, e.g. `C:\Program Files`) | `%APPDATA%\YTVDLT\config\…` |
| Cover cache / downloaded updater | `<dataDir>\thumbs\…`, `<dataDir>\updates\…` |
| Per-task working files | `<dataDir>/work/<taskId>/` (same volume as the output) — `.part`, `.ytdl`, fragment indexes and the artifact manifest. Leftovers are resume evidence, not garbage |

## Build from source

Requires Node.js 22 and pnpm 9.

```bash
pnpm install
pnpm typecheck                 # 5 workspace packages
npm test                       # vitest + v8 coverage (gate 70%)
node scripts/run-e2e.mjs       # screenshot/DOM baselines + deliberate negative checks
node scripts/handoff-check.mjs # reconciles doc numbers with the repo

node scripts/build-desktop.mjs # bundle main + preload, copy the renderer
node scripts/capture-readme-shots.mjs  # optional: regenerate docs/assets/*.png

CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --config apps/desktop/electron-builder.yml \
  --config.directories.buildResources=apps/desktop/build \
  --config.directories.output=dist-<version> \
  -c.extraMetadata.main=apps/desktop/dist/main/main.cjs \
  -c.electronDist=node_modules/electron/dist \
  --win nsis
```

Four of those flags are not decoration:

| Flag | Why it is required |
|---|---|
| `--config apps/desktop/electron-builder.yml` | the config is not at the repo root |
| `--config.directories.buildResources=apps/desktop/build` | otherwise electron-builder falls back to the stock Electron icon |
| `-c.extraMetadata.main=apps/desktop/dist/main/main.cjs` | the root `package.json` has no `main` (it is also the workspace root) |
| `-c.electronDist=node_modules/electron/dist` | reuses the unpacked Electron, so a flaky CDN cannot break the build |

**Build order matters**: `build-desktop.mjs` must run before `electron-builder`,
otherwise the asar contains the previous frontend. `electron-builder` may also
rewrite the root `package.json` in place — check and restore it afterwards.

## Project layout

```
apps/desktop/          Electron shell: main process, preload, packaging config
packages/shared/       pure types + IPC contract (no node:*, no electron)
packages/core/         pure logic: queue, verification, config, error mapping
packages/engine-ytdlp/ yt-dlp adapter: argv, progress parsing, artifacts
packages/ui/           zero-dependency static renderer (pages/styles/i18n)
scripts/               build, test, acceptance, screenshot and smoke-test drivers
docs/                  decisions, maintenance manual, per-milestone reports
```

The dependency direction is one-way and enforced by `scripts/check-layering.mjs`:

```
ui  ←  preload  ←  apps/desktop
        ↑
   shared  ←  core  ←  engine-ytdlp
```

## Documentation

| Want to know | Read |
|---|---|
| How to change something, where, and how to verify it | [`docs/AI-MAINTENANCE.md`](docs/AI-MAINTENANCE.md) |
| What each release changed | [`docs/CHANGELOG.md`](docs/CHANGELOG.md) |
| Why a decision was made (numbered D-xx records) | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| Delivery scope and known boundaries per version | [`docs/DELIVERY-REPORT.md`](docs/DELIVERY-REPORT.md) |
| Build environment and packaging pitfalls | [`docs/BUILD.md`](docs/BUILD.md) |
| Acceptance criteria and evidence | [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md) |
| Artifact history and retired builds | [`docs/BUILD-HISTORY.md`](docs/BUILD-HISTORY.md) |
| Bundled binaries, versions and licence texts | [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md) |

## Third-party components

Each component keeps its **own** licence; this project's licence does not alter
those terms.

| Component | License | How it is used |
|---|---|---|
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | separate process, replaceable |
| FFmpeg / ffprobe | LGPL-3.0 | dynamically linked shared build, replaceable DLLs |
| aria2c | GPL-2.0-or-later | separate process, optional segment downloader |
| Electron | MIT | application shell |
| Node.js | MIT | bundled runtime |

Full texts and compliance notes: [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md).

## License

**YTVDLT Non-Commercial License 1.0** — see [`LICENSE`](LICENSE). The complete
English text is also embedded in Settings → About.

- Free for **non-commercial** use: personal study, research, teaching, charity.
- You may read, modify and redistribute the code, provided the license and
  attribution stay intact and modified versions are clearly marked.
- Commercial use requires prior written permission from the author.
- This is **source-available**, not OSI open source; it is **not** MIT.

## Disclaimer

YTVDLT is a front-end for `yt-dlp`. You are responsible for what you download,
for complying with the terms of service of the sites you use, and with applicable
copyright law. The project does not circumvent DRM and does not host or
distribute any media.

<details>
<summary>Repository history</summary>

The original `.git` (development history from 2026-11-05 to 11-07) was lost in a
directory-migration accident on 2026-11-07, with no remote copy to restore from.
This repository is a rebuild: the code and documentation are complete, but the
commit hashes do not match the original history. Recovered commit references are
documented in [`docs/GIT-HISTORY-RECOVERED.md`](docs/GIT-HISTORY-RECOVERED.md).

</details>
