# 墨境 V0.3.1 生成质量评测系统

## 工作区

打开 **设置 → 开发者工具 → 生成质量评测**。内置的 V0.3.0 基线为合成数据。选择报告与样本后，可以查看单元原文、事实、镜头区间、背景候选和拒绝原因、最终素材 ID 与 Ren’Py 指令。快照含可解码素材时，界面提供选中资产的缩略图。原生画面状态来自报告里的独立实机观察。

**评估当前项目（离线）**检查全书原文保真，并诊断阅读位置前 6 段至后 16 段的演出。该入口使用现有项目快照，未配人工金标的指标显示「未评测」。项目文件、阅读位置、存档和审核状态只读。桌面报告保存在正常应用数据目录的 `quality/reports`，Windows 默认位于 `%APPDATA%\inkscene\quality\reports`。导入报告与保存立绘复核会保留上一份报告。报告可含原文、缩略图和人工笔记，应按项目数据处理。

若项目同时有已确认的基准立绘与一张不同指纹的重画候选，打开 **立绘人工复核**可对固定外貌、五官脸型、发型体型、原著外貌、服装状态、全书画风和构图逐项判断。复核与两张图的 SHA-256 绑定，旧复核可随旧报告回查。导入的报告若缺缩略图，可以从同一指纹的原始素材核对。

## M0 到 M5

| 阶段 | 实现与核验 |
| --- | --- |
| M0 现有能力 | 审查 Vitest 单元测试、Electron 模拟服务 smoke、独立 Ren’Py 校验脚本和 [阶段 benchmark](../scripts/benchmark-ai-pipeline.cjs)。现有管线已有逐字引用、角色归并、背景匹配和场景诊断。新增评测在这些结果上执行。 |
| M1 统一评测 | [金标](../tests/evaluation/gold/stories.json)与[人工小说](../tests/evaluation/fixtures/stories.json)分开保存。 [assessSourceIntegrity](../src/main/evaluation/integrity.ts)同时检查经典演出切分、静态文本导出事件和最终实时 `.rpy` 正文语句。 |
| M2 录制与回放 | [recordQualityAnalysis / replayQualityAnalysis](../src/main/evaluation/recording.ts)将传输注入 [prepareReadingSequence](../src/main/reading-preparation.ts)。相同初始快照下重新运行事实、身份、对白、场景和视觉镜头编译，回放逐条匹配请求、顺序与数量。超预算或录制不匹配即失败。 |
| M3 画面与立绘 | [evaluateProject](../src/main/evaluation/evaluator.ts)结合 [resolveVisualPresentation](../src/shared/visual-shot-resolver.ts)和 [LiveAssetCache.forUnit](../src/main/renpy/live-assets.ts)核对候选、发布结果、背景及人物指令、揭露边界。临时文件独立于正式项目。反向再访问同一组阅读单元，检查是否改变先前指令。 |
| M4 工作区 | [QualityEvaluationPage](../src/renderer/pages/QualityEvaluationPage.tsx)显示概览、逐段诊断、对比和立绘审核。[QualityWorkspace](../src/main/evaluation/workspace.ts)保存只读历史、验证导入的报告及审核指纹。 |
| M5 回归交付 | 看[版本基线与验证记录](evaluation-baseline-v0.3.0.md)和[指标口径](evaluation-metrics.md)。 |

## 开发者命令

```powershell
npm run test:quality
npm test -- tests/evaluation
npm run test:quality:desktop -- 'release/quality-evaluation/win-unpacked/墨境 InkScene.exe'

node scripts/evaluate-quality.cjs --snapshot 'D:/local/project.inkscene' 'D:/local/gold.json' 2:10
node scripts/evaluate-quality.cjs --replay 'D:/local/initial.inkscene' 'D:/local/gold.json' 'D:/local/recording.json'
```

区间使用零基、左闭右开段落偏移。也可读取旧版项目 JSON 和本地恢复快照。自编金标文件需包含与项目完全一致的 `source`。私有金标可以省略 `source`，由指定的项目快照提供权威原文。引用应逐字且在段内唯一。场景的 `after` 用于指定该段内可判断的新状态开始位置。示例参见公开金标。

默认命令执行一份两窗口固定传输录制和四份独立保存的合成状态，报告写入忽略提交的 `.task/quality/`。每次运行另存报告。手动执行 `--refresh-fixture-recording` 会重录人工模拟服务的响应，适用于有意更新测试输入。冻结的 V0.3.0 报告保留用于比较。

### 显式开启真实文本模型录制

按需在当前终端中配置 `INKSCENE_QUALITY_BASE_URL`、`INKSCENE_QUALITY_MODEL`、`INKSCENE_QUALITY_MAX_REQUESTS`，以及该服务所需的 `INKSCENE_QUALITY_API_KEY`。可通过 `INKSCENE_QUALITY_PROTOCOL` 指定协议，默认是 `openai-chat`。随后执行以下命令。

```powershell
node scripts/evaluate-quality.cjs --record-live 'D:/local/initial.inkscene' 'D:/local/gold.json' 0:12
```

预算按发出的传输请求累计，包含重试。录制会强制执行指定窗口的文本分析，结果另存为 `.private.json` 与 `.recording.private.json`，初始项目不写回。录制包含原文和模型响应，应留在本机。传输头、服务地址和 API Key 不写进录制。阶段快照中图像使用摘要。回放还需保留原始项目及其图像字节，初始项目总指纹校验能发现素材替换。资源判定、选中指令和指纹保存在相邻的评测报告中。

录制校验拒绝初始状态漂移与请求变化。旧响应可能无法直接供新 Prompt 回放，此时需要新一轮小样本录制来验证新 Prompt。默认评测使用离线传输，唯一会接触文本模型的命令是显式指定的 `--record-live`。当前版本的录制命令不会发起生图或视觉模型请求。

## 验证层级与运行统计

| 证据 | 可回答的问题 |
| --- | --- |
| 离线响应回放 | 在固定请求、响应、初始状态与素材上，程序如何校验并选择演出。 |
| 已保存项目快照 | 该项目现存事实和素材会生成什么阅读单元与指令。 |
| 预算控制下的真实模型录制 | 新 Prompt 或模型返回了哪些可验证事实，以及真实请求和服务端回传的用量。 |
| 独立原生 Ren’Py 观察 | 指令发出后实际看到的素材。可在私有金标 `observations.render` 中附单元、三个素材指令、观察人和笔记。 |
| 人工图片审核 | 图片内容、原文语义、揭露信息或立绘身份是否一致。用图片字节指纹绑定审核证据。 |

桌面实时统计来自原有阶段记录和现有读取流程中的观察点。ComfyUI 在调用 `POST /prompt` 前计一次提交尝试，预检和参考图上传单列在原有诊断中。背景复用合计了后台请求采用和阅读队列直接采用两条路径。自动阅读队列记录最近 250 个有返回素材的采用决策，手动生成后留在候选区等待人工审核的素材不计入这项数字。首读从打开项目计到经典正文就绪或收到首条原生进度。经典背景以图像加载为准，原生背景以素材可供 Ren’Py 读取为准。实际原生像素仍需独立观察。

可直接比较的报告须具有相同规则、金标与运行配置指纹。公开合成配置包含四份保存快照、原始录制初态、分析窗口和固定传输。比较跨版本软件行为时保持这些输入固定。耗时属于当次执行的观测值，可另行重复测量。

端到端沿用原有项目 Schema、缓存、调度、Ren’Py 正常演出和图像工作流。新增代码中的模型阶段、ComfyUI 与 Ren’Py 取图回调仅提供观察数据。没有启用表情生成或引入新的生图模型。
