# 内置 Ren’Py 8.6.1 验收记录

新版墨境应用位于 `release/renpy-bundled/win-unpacked`。Ren’Py SDK 随包放在 `resources/renpy-sdk`，保留原许可证、文档和字体。下载的官方 ZIP 大小为 163,957,166 字节，SHA-256 为 `596c31be88b351de64166276708278a70f24e833be7181e7c37b8c106a0f0fdb`。[官方发布页](https://www.renpy.org/release/8.6.1) · [校验值](https://www.renpy.org/dl/8.6.1/checksums.txt)

- 源码版和 Windows 打包版均用空白 SDK 设置自动找到 Ren’Py 8.6.1。在独立测试配置中，用原创双章节素材完成模板生成、正式 Lint、图文导出、原生窗口启动和退出。
- 打包版调用 SDK 的 Windows 发行命令生成了约 34 MiB 的实际游戏 ZIP。检查确认包含 Windows 游戏 EXE 和中文字体。
- Ren’Py 原生阅读测试走完主菜单、中文对白、推进到下一章、存档及读档返回对白。画面检查确认中文、方括号、花括号、百分号和反斜杠正常显示。
- 真实预览发现单独调用官方模板命令会缺少菜单控件图片。导出现在再调用官方 `gui_images` 补齐控件资源，然后运行 Lint。修复后原生窗口正常启动和退出。
- TypeScript 检查、658 项既有测试及新增测试共 661 项通过，打包版 15 项基础桌面回归与实际启动脚本通过。

验证只使用原创小说和合成图片。可在 `.task/renpy-bundled` 查看引擎运行日志、测试截图和发行包检查结果。
