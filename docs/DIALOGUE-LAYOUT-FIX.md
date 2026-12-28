# 对话留白误判修复（V0.1.0）

## 根因

背景环境检查把裸词 `对话` 当作“人物动作/服装”污染。系统提示自带的合法示例
`camera: "平视中景广角，小院门位于画面右侧，左侧与下方保留立绘和对话空间"`
因此被 `environmentContaminationProblems` 拒绝，`为底部对话框留白`、
`画面下方预留对话框区域` 等界面构图说法也被 `scenePromptContaminationProblems`
拒绝。旧 `LAYOUT_INSTRUCTION_PATTERN` 只接受“人物/角色 + 立绘”等少数结构，
覆盖不了正常的视觉小说 UI 留白写法。

实际用户 4 个场景的原始 environment 文本未取得，本修复不声称已逐一复现这 4 条字符串；
已确认的系统内建示例与任务列出的 3 条 UI 说法均有回归测试。

## 修复方式

只改 `src/shared/scene-environment.ts` 的分类逻辑，原始 environment / prompt 文本
保持不变，不做全局删除，也不对含“留白/对话框”的子句整段放行。

1. **移除裸 `对话` 污染词。** 真实人物对话改由“人称/数量 + 对话/交谈/谈话/聊天/
   讨论/争吵”等上下文模式识别；`人物对话`、`二人对话`、`两人正在对话`、
   `两个人正在对话`、`站着交谈`、`围桌对话` 等仍然拒绝。
2. **只在检查副本中剥离明确的 UI 版式片段**，例如“底部/侧边/前景为对话框、
   对话文字、对白框、文本框、立绘、立绘叠加区域预留/留出/保留空间”，
   包括前置/后置位置词、`画面下方`、`左侧与下方`、`为/给/供` 等组合。
   剥离后仍对**同一子句的剩余原文**执行角色名/ID、人物、动作、服装检查。
   因此 `为对话框留白，梁教授站立`、`底部预留对话框区域两个男子正在对话`、
   `为对话框留白二人对话` 等带或不带标点的混合写法都会拒绝。
3. **已知角色名/ID 仍在最前面检查**，不会被相邻版式片段或否定词隐藏。
4. **保持否定保护与子句边界**：`不包含人物对话`、`不绘制对话框` 等纯否定说明
   仍安全；ASCII/CJK 标点分隔的真实人物子句无法借版式说明藏身。
5. `buildEnvironmentPrompt` 的固定结尾补充“该留白区域不绘制对话框、文字或字幕”，
   明确留白只是界面构图，不是让背景实际渲染对话框/文字；系统提示与
   `environment-proposals.ts` 的 camera 规则同步说明这一点，消除“要求留白又禁止
   出现‘对话’字样”的自相矛盾。

未改动场景范围、证据、角色、审批、图片、归档、schema、依赖或版本；阅读准备仍是一次
分析 + 至多一次共享预算内的定向修复，合法版式数据不会触发环境修复或额外请求，
也不会自动审批。

## 修改文件

- `src/shared/scene-environment.ts`：分类与留白剥离逻辑、背景提示词结尾说明。
- `src/shared/prompts.ts`：camera 构图规则与 environment 允许/禁止措辞。
- `src/main/environment-proposals.ts`：camera 规则与“禁止人物对话”措辞。
- `tests/shared/scene-environment.test.ts`：合法 UI 说法/自然变体、纯否定、
  真实对话/动作/服装、无标点混合、姓名/ID 优先等表驱动回归。
- `tests/shared/prompts.test.ts`：解析**实际系统提示 JSON 示例**，并用
  `environmentCompletenessProblems` / `environmentContaminationProblems`
  校验其 environment；同时校验 `buildEnvironmentPrompt` 输出通过
  `scenePromptContaminationProblems`。
- `tests/main/reading-preparation.test.ts`：OpenAI + Anthropic 双协议、4 个场景
  各带合法版式说法，准备成功且恰好 1 次分析请求、无环境修复、随后正常风格/设计、
  无图片请求；另验证同一子句夹带真实人物对话仍在 2 次请求内失败且不进入后续步骤。
- `tests/main/background-only.test.ts`：合法版式 environment/prompt 可通过
  `effectiveSceneBackgroundPrompt` / `buildAssetPrompt` 并到达图片 provider；
  真实人物对话仍被阻断且 provider 未被调用。

## 验证结果

- `npm test -- tests/shared/scene-environment.test.ts tests/shared/prompts.test.ts`
  → 2 个文件、100 个用例通过（prompts 13 + scene-environment 87）。
- `npm test -- tests/main/reading-preparation.test.ts tests/main/background-only.test.ts`
  → 2 个文件、88 个用例通过。
- 上述 4 个主要文件合并复跑 → 4 个文件、188 个用例全部通过。
- `npm test -- tests/main/analysis.test.ts tests/shared/visual-workflow.test.ts
  tests/shared/reading-flow.test.ts tests/main/regressions.test.ts
  tests/shared/reading-integration-regressions.test.ts
  tests/shared/review-regressions.test.ts tests/shared/analysis-format.test.ts`
  → 7 个文件、152 个用例通过。
- `npm run typecheck` → 通过（renderer + electron 两个 tsconfig）。

按要求未运行完整测试套件、构建、桌面/打包检查，也未访问真实网络/GPU 服务。
启动器并行任务的文件（`启动墨境.cmd`、launcher 测试、README、CHANGELOG）未触碰。

## 限制

- 实际用户 4 个场景的具体 environment 原文不可得；本修复覆盖已确认的系统示例、
  指定的 3 条 UI 说法和常见的底部/侧边/前景、句前/句后位置变体，但不能证明覆盖
  所有未知自由文本写法。
- 英文 UI 留白（如 `leave space for a dialogue box`）当前不会被误判，因为英文检查
  只匹配明确的人称/动作；未新增专门的英文版式词表。
- 裸 `对话`（无人物主语、无“正在/相互”等动作语境，也不属于上述 UI 结构）按低风险
  歧义文本通过；真实对话动作由上下文模式拦截。
- 本修复不改变“背景不渲染文字/对话框”的生成约束，只把版式留白从人物污染分类中分离。
