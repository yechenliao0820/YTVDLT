<!-- 标题与 commit message 同格式：<type>(<scope>): <摘要>（<D-xxx>）；一次 PR 只做一件事 -->
<!-- 重构批次（P9 D-309）三项必填：状态 owner、预算变化、e2e 基线零变化——对应下面三节，缺一不合并 -->

## 行为是否变化
<!-- 有 / 无。有：必须附 D-xxx 决策编号与验证口径；无：说明为什么（move-only / 纯文档 / 纯工具链 / 基线登记） -->

## 状态 owner
<!-- 本 PR 触碰了哪些状态归属（对照 docs/ARCHITECTURE.md §2 状态归属表）；没触碰状态写「无」。新增状态必须先在该表登记。重构批次必须写明本项 -->

## 修改文件清单
| 文件 | 改动 | 影响 |
|---|---|---|

## 测试
<!-- 原样贴命令与结果：pnpm typecheck / npm test / node scripts/run-e2e.mjs / 本轮新增的门禁脚本输出。红了就停，不许为变绿改断言 -->

## e2e 基线
<!-- 是否零变化（零像素差 / 未触碰）。动过静态 UI 必须按手册 §7 逐 case 重建并在 DECISIONS 写明范围；禁止 --update-baselines 全量覆盖；重构批次不允许用 --update-baselines 迁就拆分——拆分是 move-only，基线必须零变化（P9 D-309） -->

## 文件预算（node scripts/check-file-size.mjs）
<!-- 结果：预算下降（好）/ 持平 / 上升（violations 会拦）。豁免文件增长需附理由。重构批次必须写明预算变化 -->

## 循环依赖（node scripts/check-import-cycles.mjs）
<!-- 结果：无新增环。新增环一律拒绝；消掉既有环请同步收缩 baseline -->

## 决策记录
<!-- D-xxx 编号与标题；无行为变化写「无」 -->
