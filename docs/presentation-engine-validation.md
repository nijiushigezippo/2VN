# 墨境 V0.2.2 验收报告

验证环境为 Windows x64、Electron 42.0.1 和项目内置的 Ren’Py 8.6.1。使用自行编写的小说与纯色 PNG 素材区分背景、人物、表情、全屏 CG 和近景，便于在真实渲染中逐层检查。测试使用隔离的项目和存档目录。

## 复现与回归

V0.2.1 打包版中，书房背景的同一个采样点在快速推进时从 `26,80,92` 变为 `0,0,0`，原文位置仍处于书房。V0.2.2 打包版在同类的连续推进中保留书房背景。独立导出的回归测试同时检查了原生显示对象和截图像素，覆盖看得到画面、CG 结束、保存后读取及回滚恢复等行为。[复现日志](../.task/presentation-v022/baseline.log)

| 检查 | 验证结果 |
| --- | --- |
| TypeScript | 两份 TypeScript 配置通过，44 个测试文件、754 项测试通过。覆盖同一场景 30 段对白、原文覆盖、未知说话人、旧项目检查点迁移、图片版本、预检和 Windows 启动器。 |
| 内置 SDK | 原生测试用例通过，分别覆盖实时原文读档、回滚、已读跳过、历史记录、隐藏对白和自动推进，以及独立导出的姓名框、长对白、全屏 CG、占位背景和视觉状态恢复。生成的实时和独立项目通过实际 SDK Lint。 |
| 实时打包版 | 三章、超过 100 段、三名角色和三个地点的测试项目在原生窗口显示，同一进程内更新背景版本及表情。验证快速推进、全屏 CG、局部特写、缺图、损坏图、回到书房及应用重新连接。 |
| 独立导出 | 从打包版导出原工程，原文逐字节一致。通过内置 SDK Lint，启动原生预览，生成 Windows ZIP，并解压启动其中的独立 EXE。 |
| 旧项目 | V0.2.1 项目夹具可恢复。在新版切分改变单元序号的情况下，旧检查点按原文偏移映射到正确段落。 |
| 经典阅读器 | 打包版桌面回归通过，覆盖原文导入、项目保存和重开、阅读进度恢复、双文本协议和图片审核入口。 |
| 双击启动 | 真实 `启动墨境.cmd` 在隔离环境中选中 V0.2.2，创建启动日志并打开桌面窗口。 |

## 原生截图

- [对白、独立姓名框和立绘](presentation-screenshots/standalone-dialogue.png)
- [全屏剧情 CG](presentation-screenshots/standalone-cg.png)
- [实时阅读中的局部特写](presentation-screenshots/live-closeup.png)
- [新地点缺图时的中性占位](presentation-screenshots/standalone-pending.png)
- [长中文姓名、长对白和缩小窗口](presentation-screenshots/standalone-small.png)
- [读档后的背景、立绘和对白](presentation-screenshots/standalone-load.png)

截图由原生 Ren’Py 引擎输出。缩小窗口用例将实际窗口调整为 1024×576，截图仍使用游戏的 1280×720 虚拟画布。

## 验证日志

- [TypeScript 检查](../.task/presentation-v022/typecheck.log) · [全量测试](../.task/presentation-v022/unit-verified.log)
- [Ren’Py 原生测试](../.task/presentation-v022/native-engine-pixel.log) · [实时项目 Lint](../.task/presentation-v022/live-lint.log) · [独立项目 Lint](../.task/presentation-v022/native-visual-7AAYxI/lint.log)
- [实时阅读](../.task/presentation-v022/live-packaged-verified.log) · [独立导出](../.task/presentation-v022/standalone-desktop-final.log) · [独立 EXE](../.task/presentation-v022/distribution.log) · [启动器](../.task/presentation-v022/launcher.log)
- [经典阅读器与桌面回归](../.task/presentation-v022/classic-desktop.log)

## 使用边界

实时阅读使用源文本确定的稳定切分点。标注无法匹配这些位置时，当前单元保留原文并按旁白显示。旧版原生存档槽位使用旧版程序或原独立游戏读取，新版实时续读通过原文检查点恢复。模型与生图输入由测试夹具覆盖，实机验收范围为 Windows 桌面、Ren’Py 渲染和发行流程。
