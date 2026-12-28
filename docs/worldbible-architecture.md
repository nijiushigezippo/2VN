# 墨境 V0.5.0 全书设定库

新项目首次准备全书时，会在本机建立人物与地点索引。打开旧项目不会自动重建索引。进入 **AI 处理管线 → 更多操作 → 全书设定库**，通过剧透提示后可启用、核对或停用索引。停用后保留设定库记录。额外的模型核对仍需手动发起。

## M0 现有链路

| 环节 | V0.3.1 已有机制 | V0.3.2 接入 |
| --- | --- | --- |
| 原文 | `parseNovelText` 建立章节、段落和 UTF-16 偏移。`exactSourceQuoteEnd` 验证逐字且段内唯一的证据。 | 复用原文和锚点。规则扫描发现候选拼写，再统计整书出现位置、次数与同段共现。 |
| 人物 | `reconcileNamedCharacters` 在读取与分析边界归并部分同名或有原文关系的记录，更新对白、场景、镜头及计划引用，保留旧立绘。 | 建立索引后保留原有记录与引用。证据生效后，消费方按位置解析主身份，撤销时原引用可以恢复。 [既有归并](../src/shared/character-identity.ts) |
| 地点 | `runLayeredAnalysis` 按原文证据编译地点，旧机制的非泛称 ID 主要由名称决定。`deriveBackgroundIdentity` 同时检查构图、时段、天气和风格。 | 新地点 ID 含原文证据范围与叙事层，允许经证实的别名映射和明确回返。层级关系供检索和确认。 [地点与变体](../src/shared/background-reuse.ts) |
| 状态 | Story State 已保存事实、身份依据、阶段报告和窗口进度。经典阅读、实时 Ren’Py 和独立导出复用原文演出片段。 | `Project.worldBible` 保存候选和证据关系。事实、人物、场景、对白和素材继续由现有数据持有。 [项目契约](../src/shared/schema.ts) |
| 评测 | V0.3.1 已有五篇原创金标、固定响应回放及真实快照诊断。 | 用同一金标分别跑 A/B，补充披露、撤销、地点和资源需求专项。 [基线与验证](worldbible-benchmark-v0.3.2.md) |

设计借鉴 Novel2Galgame 的 Pass 0 候选聚合和分章取样。确认、读时揭露和素材选择以墨境的原文契约为准。 [前期源码调研](competitor-architecture-review.md) · [参考架构](https://github.com/lin1753/novel2galgame/blob/3439fefe3f670e435201cffdf045c3863a0ef34e/docs/plans/architecture-v2-optimization-plan.md)

## M1 至 M4 处理关系

```mermaid
flowchart TD
  Source[原文章节与段落] --> Scan[本地候选词与证据]
  Scan --> Global[全书设定库]
  Global --> Refine[按需核对代表性片段]
  Refine --> Global
  Source --> Stage[原有分层窗口分析]
  Global -->|窗口用词及已披露关系| Stage
  Stage --> Story[原有事实和档案]
  Story --> Verify[窗口身份核验]
  Verify --> Global
  Global -->|按原文偏移解析| Reader[当前可披露视图]
  Story --> Reader
  Reader --> Render[对白、镜头与既有素材门禁]
```

- **本地预扫描**由 `bootstrapWorldBible` 执行。候选保留最多 12 条可核对引文、首次及后续位置的代表证据、词频、章节和共现。输入词频不决定身份或出场。窗口仍可补入预扫描遗漏的记录。 [预扫描与增量核验](../src/shared/worldbible.ts)
- **模型核对**由 `refineWorldBible` 执行。桌面每次最多一个请求，开发接口每次最多三个。每批最多 12 段各 180 个 UTF-16 单元的片段。顺序执行，按模型配置、片段及 Prompt 版本缓存。失败记录留在本批，窗口可继续独立运行。 [模型适配器](../src/main/worldbible-bootstrap.ts)
- **现有管线**接收当前窗口出现的候选用词和已经披露的关系。人物输出继续校验原文。在一批身份提案全部被拒时，单窗口最多补一次去掉候选提示的身份请求。设计与背景整理使用可披露的称谓及外貌证据。 [阶段接入](../src/main/layered-analysis.ts)
- **视觉消费**沿用真实场景、镜头适用性、素材审核及揭露门禁。角色称谓保持原文所支持的形式。地点层级、天气与昼夜有独立约束。 [读者知识与素材规则](worldbible-identity-resolution.md)

## M5 持久化和版本

可选的 `worldBible` 保存到同一份项目。包含原文指纹、索引和 Prompt 版本、章节范围、候选、关系、模型批次与人工修改记录。旧 `.inkscene.json` 和 `.inkscene` 开箱继续采用既有流程。现有已审核背景按原来的环境条件验证。登记新旧 ID 不会删除原资产。

跨窗口准备以 `getPreparationContext` 携带的索引修订拒收旧结果。工作区接收异步核对也会检查项目、原文指纹与编辑修订。模型建议不能静默覆盖手工确认、拒绝或撤销。Ren’Py 的原文单元、脚本版本和存档定位沿用既有结构。

高级界面提供人物与地点搜索、候选层级、原文证据、审核记录、素材 ID 和调用统计。先通过剧透提示才会显示全书数据。修改后可通过常规保存持久化。历史项目已经物理合并却缺少原始引用时，软件无法推断并拆回旧档案。本版本的新关系可撤销。
