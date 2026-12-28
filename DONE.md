# DONE — 提示词纯净 / 提案备注防覆盖 / 收尾验证

日期：2026-11-16

## 已完成的 P1 修复

- 风格与角色设计提案信封新增 `reviewContextToken`（schema：`VisualStyleProposalSchema`、`CharacterDesignProposalSchema`）。令牌只覆盖审核备注：
  - 风格：`visualStyle.notes`
  - 设计：`visualStyle.notes` + 目标角色 `visualDesign.designNotes`
- 主进程 `proposeVisualStyle` / `proposeCharacterDesign` 在任何 `await` 前从同一项目快照生成令牌；`applyStyleProposal` / `applyDesignProposal` 在纯函数内基于当前项目重算并比对。
- 缺失、空白、损坏或作用域/内容不匹配的令牌一律拒绝；不依赖 UI busy 状态，旧 UI 调用也会被纯函数拦住。
- 应用规则：
  - 仅备注不同：保存新备注，保留当前审核状态、版本、已确认图片、抠像、阅读授权与进行中图片上下文（与直接编辑备注一致）。
  - 真实视觉 / 证据 / `sourceDescription` 变化：继续撤销批准、版本 +1，旧图按既有规则过期。
- `mergeAnalysis` 的文本分析风格草稿也改用同一令牌构造；文本准备流程的既有版本/上下文守卫保留。
- 未修改 `ProjectSchema` 版本，令牌不写入项目存储，也不进入任何图片提示词。

## P2 决策（有意保守）

- `sourceDescription` / `evidenceParagraphIds` 即使不进入图片提示词，仍按原有证据/来源策略撤销批准并递增版本。
- 未为可选的“仅来源说明”场景放宽授权；该决策已写入 `docs/PROMPT-CLEAN.md` 与代码注释。

## 初始任务收尾

- 修复残留的全量测试过期断言：
  - 背景复用测试改为当前实际风格标签 `全书统一视觉风格：`（并校验风格内容）。
  - `buildCharacterPrompt` 测试改为验证姓名/未知信息不进入提示词，事实与建议保留。
- 备注清理之外的可选小清理：仅在字段/事实整段等于“原文未明确/原文未描述/未描述/不详/待补充”时省略；不改写真实描述中的同词文本，保留“无饰品”“无胡须”和明确否定项。
- 参考视图面容测试保持既有例外（只对 base/expression/pose 强制半身与纯白背景），未强制所有 target。

## 验证（本次实际执行）

- 全量单元测试：`node node_modules/vitest/vitest.mjs run`
  - **33 个测试文件全部通过，607 / 607 测试通过**（实际计数；未沿用旧 585/586/140 的估计）。
  - 含 `tests/launcher.test.ts` 18 项、`tests/launcher-visual.test.ts` 11 项；启动器为十一候选，`call :select_patch` 仍为 10 次。
- 类型检查：`node node_modules/typescript/bin/tsc --noEmit` 与 `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json` 均通过。
- 构建：`node node_modules/vite/bin/vite.js build` 成功；renderer、main、preload 均产出。仅有既有的 >500 kB chunk 提示，不是失败。
- `.task/prompt-clean/qa-wire.cjs` 已存在并通过 `node --check`；脚本包含源码/打包两种启动路径、Electron IPC 回环、OpenAI Images、ComfyUI 文生图与参考图编辑 sentinel 校验，使用合成项目/本地 mock/受控抠像 worker。
- 文档已更新：`README.md` 列出十一候选；`CHANGELOG.md` 记录本修复；`docs/PROMPT-CLEAN.md` 记录令牌、备注应用规则、占位清理与来源说明的保守决策。
- 未新增 Python 改动。

## 仍需 root 独立执行（本会话不做）

- 实际运行 `.task/prompt-clean/qa-wire.cjs` 的源码版与打包版（会启动 Electron、回环 mock 与受控抠像 harness，不使用真实模型或付费服务）。
- 实际双击/CMD 启动 `启动墨境.cmd`、GUI smoke、打包（`npm run package`）与真实模型质量验证。
- 本会话未生成 `release/` 打包产物，也未进行任何 GUI、联网模型、用户数据或全局配置操作。
