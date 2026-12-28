# 墨境 V0.2.4 背景演出设计

## 场景连续性

`presentation-scene.ts` 依据场景范围、原文与已成功的分析记录解析当前地点。`continue` 延续已确认地点，`change` 在原文揭示新地点后建立边界，`undetermined` 按前后已知范围判断能否延续，`intentional_blank` 表示原文中的黑暗演出。旧项目的 `continues` 和 `unknown` 仍可读取。紧邻的未知窗口可沿用已知地点，遇到有证据的位移或未验证的空档时降级为氛围。

背景决策使用当前演出单元的 UTF-16 原文结束偏移。旧数据的转场识别排除引号对白、内心独白和否定句。重新分析、场景身份修改或更换已确认图时，之前的时间线和素材选择会重新计算。

## 展示与生成

三个阅读入口共用 `resolveBackgroundPresentation()`。优先展示当前场景的已采用、已揭露、可读取图片。连续阅读继续使用原地点。出现兼容的回访时，从现有场景图及归档中查找相同地点、场景变体和风格的已审核素材。仍无可用图片时，显示已揭露的天气或夜色氛围。没有明确环境线索时显示中性纹理。

永久复用继续经过 `background-reuse.ts`、资产归档和现有队列，保留地点标识、版本、生成配置和项目授权。展示决策只读项目快照。资产即使因揭露时机暂时隐藏，仍然可被原队列识别，避免重复生成。

## 揭露控制和图片审核

已有已确认图默认等场景的所有有效原文引文呈现。用户也可以在「素材管理」的场景详情中对照实际图片，勾选图中地点、布局和特定物件的原文来源，保存精细揭露条件。可见时机由原文段落偏移计算，记录绑定资产 ID 和图片指纹。发现无法核对的物件时可暂缓显示这张图。复用已有图片也继承原图的揭露限制。

生成提示词和分析建议只是绘制依据。软件使用已有审核和异常隔离状态判断是否可用，读取实际图片内容的精细揭露由人工核对触发。缺少单图记录的旧资产保留原文件。当场景和全书风格已批准且完整场景证据均已揭露，旧图可在原场景继续使用。`.inkscene.json` 的 Schema 版本及原文切片规则保持兼容。

## 氛围与 Ren’Py 同步

六种内置背景为中性、雪、雨、夜、雾和暗场。纹理与粒子没有具体地点、人物或剧情道具。雨雪通过独立轻量层表现，只有确认的室外空间才叠加到具体场景图。暗场不计入加载失败。背景就绪信息留在展开后的诊断面板。

实时读取仍使用内置的 Ren’Py 8.6.1、同一素材桥和同一内容寻址目录。适配器只对当前单元应用安全的资产更新，按图片版本和氛围变化重绘。回滚和读档重新使用对应显示单元的选择结果。独立导出在编译时写入同样的背景决策和天气层事件，通过 Ren’Py 原生存档恢复，原文及读取顺序不变。

## 代码修改清单

| 范围 | 文件及职责 |
| --- | --- |
| 场景与揭露 | `src/shared/presentation-scene.ts` 管理场景等状态及原文边界。`src/shared/background-presentation.ts` 管理候选、实际图片揭露、氛围决策和人工核对。`src/shared/novel-presentation.ts` 提供已定型的原文分段。 |
| 分析与旧数据 | `src/shared/schema.ts` 增加可选元数据，`src/shared/analysis-format.ts` 兼容可选标注，`src/shared/prompts.ts` 更新现有分析提示，`src/main/analysis.ts` 验证和归一连续性，`src/shared/project-utils.ts` 保存分析记录。 |
| 实时阅读 | `src/main/renpy/live-assets.ts` 解析并发布当前候选，`live-bridge.ts` 传输决策，`live-reader.ts` 安装通用媒体，`live-client.rpy` 更新画面及诊断。`src/renderer/live-reader.ts` 与 `App.tsx` 同步影响选图的项目变化。 |
| 独立导出 | `src/main/renpy/story.ts` 为原文单元选图，`script.ts` 生成背景及天气层指令，`presentation-screen.rpy` 显示折叠诊断。 |
| 经典预览及审核 | `ReaderPage.tsx` 显示共享决策，`ReadingStatusPanel.tsx` 显示诊断，`ScenesPage.tsx` 和 `BackgroundRevealReview.tsx` 提供实际图片核对入口，`global.css` 定义背景层和雨雪运动。 |
| 媒体与构建 | `src/atmosphere/` 包含六幅氛围底图和两层粒子。`tsconfig.electron.json` 引用资产类型。`package.json`、`package-lock.json` 和 `constants.ts` 更新版本，`启动墨境.cmd` 纳入新版 Windows 包。 |
| 验证 | `tests/shared/background-presentation.test.ts` 覆盖连续性和揭露，现有分析、Ren’Py、启动器及项目测试覆盖更新的契约。`scripts/test-renpy-backgrounds.cjs` 使用实机 Ren’Py 验证实时和独立工程。 |
