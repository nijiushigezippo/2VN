# 墨境 V0.1.0 的 Ren’Py 工作区

1. 新版启动后默认使用随软件发布的 Ren’Py 8.6.1 SDK。「设置 → 游戏引擎设置」显示内置版本，可在此选择默认导出目录。需要其他版本时，选择含 `renpy.py` 的本机 SDK 根目录并保存。点击「使用内置 SDK」并保存可以切回。
2. 打开已有 `.inkscene.json`，进入侧栏「Ren’Py 工作区」。查看素材预检。如果报告缺少审核或原文依据，先在墨境核对素材，也可以选择纯文本模式保留全文并继续。
3. 点击「导出 Ren’Py 工程」。墨境使用 SDK 官方命令生成模板和菜单控件图片，再运行 Lint。校验通过后创建一个新目录。点击「原生预览」可从当前项目快照生成并在 Ren’Py 独立窗口运行。「快速预览」打开墨境原有阅读器。
4. 点击「构建 Windows 版本」。支持构建的 SDK 会调用官方 Launcher 生成发行 ZIP，位于输出项目的 `distributions/`。日志显示 SDK 命令、退出码和诊断。运行失败后可调整墨境项目或 SDK 设置，再点击「重新 Lint」检查最近的生成快照。

游戏使用 SDK 的标准菜单、对话框、历史、回滚、自动推进、跳过、设置和存读档。Ren’Py 存档按项目、原文指纹和导出模式区分。重新导出会建立新的项目目录，已生成的目录可独立打开。正式发行项目时请随包保留附带的许可证。中文字体来自 SDK 的 Source Han Sans，并随项目复制许可证。[Ren’Py 许可证](https://www.renpy.org/doc/html/license.html)

内置 SDK 位于发布目录的 `resources/renpy-sdk`，与墨境程序一起搬移。源码运行和打包使用 `.runtime/renpy-sdk`。本次使用官方 8.6.1 ZIP，已按发布方的 SHA-256 校验。SDK 随附的许可证与源代码获取指引保存在包内。[Ren’Py 8.6.1 发布页](https://www.renpy.org/release/8.6.1) · [官方校验值](https://www.renpy.org/dl/8.6.1/checksums.txt)

`source.txt` 保存解码后的完整原文 UTF-8 副本，包括空行、缩进和原始行尾。`source_manifest.json` 记录 UTF-16 起止偏移、段落和文件的 SHA-256、脚本标签、素材来源和事件顺序。画面演出与对话使用不同事件，角色归属或名字缺少原文依据时使用旁白。长段落分屏显示，空行和行尾由原文副本保留。

图片来自当前项目的已审核素材，角色优先使用对应透明副本。导出按原文依据限制素材出现时机，现有画面的视觉细节仍由用户审核。适配器支持本地 BGM 和音效引用，旧项目没有音轨数据时以无音轨运行。

| 文件 | 用途 |
| --- | --- |
| `src/main/renpy/story.ts` | 项目校验、素材预检、原文事件与来源映射 |
| `src/main/renpy/script.ts` | 转义、正文覆盖检查、编译章节和素材映射 |
| `src/main/renpy/sdk.ts` | SDK 验证、命令帮助探测、模板、Lint、运行和构建日志 |
| `src/main/renpy/jobs.ts` | 任务状态、暂存与提交流程、模板和字体配置 |
| `src/main/ipc-handlers.ts`、`src/main/preload.ts`、`src/shared/{bridge,renpy-api,schema}.ts` | 固定 IPC、请求校验、设置兼容 |
| `src/renderer/App.tsx`、`src/renderer/pages/{SettingsPage,RenpyPage}.tsx` | 设置、项目操作入口、预检与状态界面 |
| `tests/main/renpy-{story,sdk}.test.ts`、`.task/renpy/desktop.cjs` | 脚本与 SDK 合同回归、桌面工作流夹具 |
| `启动墨境.cmd` 与启动测试 | 新版墨境打包目录选择 |

后续可基于同一事件层增加按原文定位的 CG 审核、音轨编辑与配音同步，再扩展游戏主题和多平台发行。

[迁移审查](renpy-integration-audit.md) · [官方命令行说明](https://www.renpy.org/doc/html/cli.html)
