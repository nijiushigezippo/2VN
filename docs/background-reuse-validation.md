# 墨境 V0.2.1 验收记录

使用 Windows x64、内置 Ren’Py 8.6.1、独立测试配置和自编小说。文本和 ComfyUI 请求由可控夹具响应，Ren’Py 运行及打包使用真实 SDK。

## 同一样本的前后比较

固定样本将同一间书房写了三次，物件、方向和清晨状态一致，描述措辞不同。测试拦截真实 ComfyUI provider 的 `POST /prompt`，每次模拟 100 ms 推理延迟，返回同一张 128×128 PNG。尺寸与延迟均为测试参数。

| 指标 | V0.2.0 基线 | V0.2.1 |
| --- | ---: | ---: |
| 剧情场景 | 3 | 3 |
| ComfyUI 生成提交 | 3 | 1 |
| 缓存命中 | 0 | 2 |
| 测试耗时 | 350 ms | 151 ms |
| 项目存储背景字节副本 | 3 | 1 |
| 序列化项目大小 | 238,626 B | 89,051 B |

角色设计两次失败后恢复的实验对照中，关闭阶段检查点时发出 2 次原文分析、2 次画风、3 次角色设计请求。开启后发出 1 次原文分析、1 次画风、3 次角色设计请求，共从 7 次降到 5 次。两个实验组使用同一输入、模型配置和失败顺序。场景初次分析已含环境，故此试验的独立环境补全调用均为 0。

## 实际执行的测试

| 命令或验证 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- --reporter=dot` | 42 个文件，714 项通过，0 项失败 |
| `node .task/scene-reuse-v021/fixed-workload.cjs baseline` 与 `optimized` | 实测前后提交次数、耗时和保存大小 |
| `npm run build` 及 `npm run package -- --config.directories.output=release/scene-reuse` | 通过，确认发布包内版本为 0.2.1 |
| `node scripts/smoke.cjs <新版 EXE>` | 15 项桌面回归通过，包括经典阅读、项目打开保存、两种文本协议与抠像接口 |
| `node scripts/test-renpy-live.cjs <新版 EXE>` | 通过，同一原生窗口切换资源版本，关闭墨境后继续读，重连到同一进程 |
| `node .task/renpy-bundled/real-desktop.cjs <新版 EXE>` | 原文一致性、背景文件去重、Lint、原生预览及 Windows ZIP 构建通过 |
| 解压独立 Windows 游戏 ZIP 并启动其 EXE | 通过，观测到独立游戏主窗口，发行包为 35,612,540 B |
| `node .task/startup-diagnosis/launcher-smoke.cjs <新版 EXE>` | 通过，启动脚本选中新版本并出现桌面窗口 |

新回归覆盖同地点跨窗口识别、白天与夜间分别生成、再次回到白天复用、同名卧室隔离、同时到达的生成调用合并、取消、失败重试、审核失效、手动重画、旧数据读取与存储、长段落原文覆盖以及多人对白的导出顺序。初轮三个全量失败已解决，其中两个复用夹具补足了地点证据，一个旧构造器缺失归档数组的情况恢复了兼容。

自动匹配采用保守的结构化事实比较，证据不足或措辞超出可确定范围时仍可能分别作画。检查点仅在当前程序运行期间复用。此次未执行真实 GPU 模型推理、跨 Windows 版本矩阵或接近文件大小上限的性能测试。耗时和存储对照只代表该固定样本。

日志和测试夹具位于 `.task/scene-reuse-v021`，包括 `baseline.log`、`optimized.log`、`unit-tests-final.log`、`renpy-live-final.log`、`standalone.log`、`standalone-exe.log` 和 `launcher-final.log`。
