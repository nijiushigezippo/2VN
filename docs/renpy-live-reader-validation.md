# 墨境 V0.2.0 实时阅读验收

环境为 Windows x64，使用随包的 Ren’Py 8.6.1.26111705。使用独立测试配置、自编小说与合成素材。自动化测试和打包版验证均已执行。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 渲染进程和 Electron 主进程均通过 |
| `npm test -- --reporter=dot` | 40 个测试文件，692 项通过 |
| `npx vitest run --config .task/renpy-live/m1-vitest.config.ts` | 真实 SDK Lint 通过，原生测试 5 项断言通过。由第 7 片段启动，存档 10，推进到 12，读档回到 10，回滚到 9 |
| `node scripts/test-renpy-live.cjs` | 源码版通过。三章、108 段、超过 24,000 字的原文在零 AI 配置时进入 Ren’Py |
| `node scripts/test-renpy-live.cjs "release/renpy-live/win-unpacked/墨境 InkScene.exe"` | 打包版通过。同一 PID 下逐步应用两版背景、基准立绘和表情，像素采样验证实际显示。图像发布时当前对白保持原画面，下一次推进采用新图 |
| `node .task/renpy-live/queue-e2e.cjs` | 墨境最小化时，真实调度通过本地 ComfyUI 接口夹具完成 3 项素材。Ren’Py 实际读到段落索引 51，触发从索引 50 开始的新窗口分析；新窗口保持待审核，期间生图请求数保持 3 |
| `node scripts/smoke.cjs "release/renpy-live/win-unpacked/墨境 InkScene.exe"` | 15 项经典阅读、保存、角色、场景、抠像接口与两种文本 API 格式回归通过 |
| `node .task/renpy-bundled/real-desktop.cjs "release/renpy-live/win-unpacked/墨境 InkScene.exe"` | 画面工程导出、原文比对、Lint、原生预览和 Windows ZIP 构建通过，实际 ZIP 为 35,612,233 字节 |
| `node .task/renpy-live/text-export.cjs` | 实时阅读测试项目的纯文本工程导出，全文逐字相等 |
| `node .task/startup-diagnosis/launcher-smoke.cjs "release/renpy-live/win-unpacked/墨境 InkScene.exe"` | 启动脚本返回 0，并观测到新版墨境窗口 |

源码版与打包版都验证了关闭墨境后 Ren’Py 继续运行、重开墨境后连接到同一进程，以及受控退出。Windows 游戏 ZIP 已解压并直接启动其中的 EXE，观测到独立游戏窗口。

测试中发现并修复了两处真实引擎行为。Ren’Py 的脚本命名空间会遮蔽 Python 内置 `dict`，会话文件因此需要显式兼容标准 JSON 对象。Windows 引擎返回的工程路径含正斜杠，动态资源路径在校验前需要统一路径格式。测试夹具也补齐了表情差分所需的基准图引用。

模型和 ComfyUI 接口使用本地夹具，实际驱动了请求、排队、下载、审批与出图后采用。本轮没有启动真实视觉模型推理或收费接口。原生历史、跳过、自动播放和音量继续沿用 SDK 控件，未逐项完成长时间操作测试。异常断电、跨版本载入旧 Ren’Py 存档和接近 10 MB 输入上限的性能未单独测量。

证据位于 `.task/renpy-live` 下的 `unit-tests.log`、`packaged-e2e.log`、`queue-e2e-r2.log`、`standalone.log`、`standalone-exe.log`、`text-export.log`、`launcher.log` 与 `m1-native-2026-11-19T02-18-37-814Z/native-test.log`。
