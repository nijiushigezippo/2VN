# Ren’Py 集成迁移审查

## 现有架构

墨境 V0.1.0 使用 TypeScript。Electron 主进程负责文件和模型服务，沙箱 preload 通过固定 IPC 方法连接 React 界面。Vite 构建渲染器、主进程和 preload，electron-builder 生成 Windows 目录版。

`src/main/project-io.ts` 和 `src/shared/novel-parser.ts` 负责文本导入、编码识别和段落划分。`.inkscene.json` 采用 schema 1，包含解码后的 `novel.fullText`、段落文本与 UTF-16 偏移、章节范围、人物、场景、对白标注和阅读进度。`validateProject` 用全文重新推导段落和章节并检查引用。空行和行尾保存在全文中，空行没有独立阅读段落。

AI 分析由 `src/main/analysis.ts` 和 `providers.ts` 提供。`dialogueLines` 保存段落级说话人与情绪标注。`ReaderPage.tsx` 从原文段落读取文本，以一个 React 窗口呈现场景、立绘与历史。`visual-workflow.ts` 决定当前可读的图片，透明副本由 `portrait-cutout.ts` 验证。图片嵌入项目 JSON，角色、背景和旧插画已有结构。当前没有可持久化的 BGM、音效和演出轨道。

## 复用与调整

导出复用项目校验、原文、段落和章节以及现有素材。模型接口、当前阅读器和工程格式沿用原实现。设置增加 SDK 目录和默认导出目录，旧设置加载时填默认值。项目操作区保留快速预览，并增加 Ren’Py 工作区。固定 IPC 将当前项目快照交给主进程，SDK 路径与输出根目录来自设置或原生目录选择器。

新增模块将项目映射成有原文引用的事件流，再生成脚本与两个清单。正文以原文切片为依据，难以确认的说话人退回旁白。通过范围、现有素材审核记录和已出现的原文证据约束视觉调度，缺失或依据不足的素材在预检中列出。适配器覆盖 CG、音频和基础过渡指令，现有数据没有相应引用时保持空白。保留原文 UTF-8 副本和位置校验，便于区分引擎排版和源文本。

## 兼容性与选择

外部 SDK 在用户配置的本地路径运行。Windows 以 SDK 自带 Python 调用 `renpy.py`，用参数数组传递路径。检查当前 SDK 的命令帮助，使用官方生成模板、Lint、`run` 和发行构建命令。官方模板提供主菜单、历史、设置和存读档。生成项目先进入同盘暂存目录，校验后发布到独立目录。已有导出目录与用户自定义脚本应受到保护。Ren’Py 存档由引擎管理，与墨境阅读进度各自保存。

主要兼容风险包括 SDK 的 CLI 版本差异、中文字体覆盖、Ren’Py 文本转义、旧素材缺少依据、长段落排版，以及导出后再次生成时的存档兼容性。导出模块单独校验这些数据和运行结果。当前环境未在常见位置找到 SDK，按任务要求保持手动安装。

[Ren’Py 官方 CLI](https://www.renpy.org/doc/html/cli.html) · [文字转义](https://www.renpy.org/doc/html/text.html) · [发行构建](https://www.renpy.org/doc/html/build.html) · [SDK 下载](https://www.renpy.org/latest.html)
