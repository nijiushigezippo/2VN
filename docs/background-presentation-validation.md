# 墨境 V0.2.4 验收报告

验证环境为 Windows x64、Electron 42.0.1 和实际运行的 Ren’Py 8.6.1.26111705。原生用例使用合成小说和可辨认颜色的已审核测试图。截图由 Ren’Py 的渲染窗口生成。

| 检查 | 最终结果 |
| --- | --- |
| TypeScript 与构建 | 两份 TypeScript 配置通过。Vite 构建及 V0.2.4 Windows 打包成功。 |
| 全量自动化 | 46 个文件、819 项测试全部通过。覆盖原文天气、跨窗口连续性、未知地点、证据延迟、回滚、审核绑定、复用继承、旧项目格式、AI 标注清洗与 Windows 启动选择。 |
| Ren’Py Lint | 真实 SDK 对实时工程和视觉导出工程分别返回成功。 |
| Ren’Py 实时原生用例 | 1 项用例、14 项断言通过。开场飘雪、书房延续、未知地下室降级、同一句原地补图、回滚移除后文画面、读档恢复、自动推进、已读跳过和暗场均已执行。 |
| Ren’Py 独立导出原生用例 | 1 项用例、9 项断言通过。生成的独立工程实际启动，保留逐字原文，验证开场氛围、跨窗口保留场景、剧透图延迟以及存档与回滚。 |
| Windows 打包版实时阅读 | 实际启动墨境和内置 Ren’Py。两版背景在同一原生进程内更新，验证快速推进、立绘、表情、CG、损坏图降级、异常素材撤回和后台断线重连。 |
| Windows 打包版经典入口 | 桌面冒烟通过，覆盖经典阅读入口、真实桌面 IPC、项目保存和重开、材料审核及 CG 管理。 |

早期回归发现独立脚本的老断言依赖 `scene` 命令、实时回归要求在下一句才换图，以及 Windows 并行启动器测试的原超时过短。更新后，最终自动化测试和打包版回归均通过。

## 实机截图

- [实时开场飘雪](background-presentation-screenshots/live-snow.png)
- [未揭露新地点细节时的降级](background-presentation-screenshots/live-new-location.png)
- [停在同一句对白时更新为已确认测试背景](background-presentation-screenshots/live-dynamic-reveal.png)
- [原文明确的暗场](background-presentation-screenshots/live-darkness.png)
- [独立导出的同地点延续](background-presentation-screenshots/export-continuity.png)
- [独立导出读档后恢复开场飘雪](background-presentation-screenshots/export-load.png)

## 已知限制与未执行项目

- 验证使用测试图模拟 ComfyUI 已完成的返回结果。此次没有向用户配置的 ComfyUI 或云模型提交生成请求。
- 独立导出验证了生成工程在实际 SDK 中运行以及原生存档。此次没有重新构建独立游戏的 Windows 发行 ZIP。
- 旧图的场景引文全覆盖是保守的展示门槛。图中不可从提示词确定的物件由人工对照原文复核，发现异常后可以暂缓展示。
- 未对长篇小说逐页验证所有文字表达。原文线索含糊时使用通用背景。

## 执行记录

- [全量测试](../.task/background-v024/unit-release.log) · [TypeScript](../.task/background-v024/typecheck-release.log)
- [实时原生测试](../.task/background-v024/native-MPgiT5/live/native-test.log) · [独立导出原生测试](../.task/background-v024/native-MPgiT5/standalone/native-test.log)
- [真实 SDK Lint 与原生测试入口](../.task/background-v024/native-release.log)
- [打包版实时阅读](../.task/background-v024/live-packaged-release.log) · [桌面冒烟](../.task/background-v024/classic-packaged-release.log)
- [构建](../.task/background-v024/build-release.log) · [Windows 打包](../.task/background-v024/package-release.log)
