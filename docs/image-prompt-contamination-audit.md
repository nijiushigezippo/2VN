# 墨境 V0.2.3 生图污染审查

## 已确认的来源

只读检查桌面上的旧项目，导出了其中保存的原始素材。女生宿舍走廊的 `scene-3` 图片已经含有白色文字面板、左下人物和右下雪人。其字节与 ComfyUI `output/InkScene/MOSS_SeedVR2_00024_.png` 完全一致。SHA-256 为 `6f97a93047f35306ef9d1c19b4f6fa7ba9f25c94ccdf1647a55b8891e1eb7a00`。该 PNG 自带 ComfyUI `prompt` 元数据，记录了实际提交的采样图。旧版 Ren’Py 从项目读取这些图像字节并分层显示。证据指向这一张走廊样本。[从旧项目提取的原图](../.task/prompt-v023/scene-3.png)

## 实际请求

旧分析、环境补全及元数据修复允许输出给立绘和对话框留白的术语。共享 `buildEnvironmentPrompt()` 将这些字段和附加的界面留白说明一起写入场景提示词。`buildAssetPrompt()` 又拼接了立绘、对话留白及视觉小说镜头术语，并把书籍负向风格和人物排除项放在正向文本中。旧 `buildRequestWorkflow()` 只改写正向和种子，负向字段映射虽然存在，实际沿用模板默认值。

原始 PNG 记录了 `57.value → 29.text → 31.positive`，正向包含「为人物立绘和对话预留空间」和「镜头采用视觉小说常用的平视广角或中景广角」。`36.text → 31.negative` 实际为空。`31` 是 `KSampler`，CFG 3.0，种子 `3942070471`。工作流使用 `41` 的 `KOOK-MOSS-SFT-观澜.safetensors` LoRA，路径从 VAE 解码到 SeedVR2 放大，再由 `51` 保存。该次采样图里没有 `LoadImage`、IPAdapter 或 ControlNet，已排除引用完整游戏截图这一条路径。LoRA 和模型自身可能偏好此类构图，单次旧图不足以判断它们各自的影响。

默认角色衍生模板是另一张图。`8.image` 接收审核过的角色参考图，缩放后进入 `39` 与 `36` 的 MOSS 图像编辑条件，采样器 `37` 分别连接该正、负条件，`9` 保存。该模板继续独立使用。

## 修改范围

净化 `prompts.ts` 中的分析和修复入口，通过 `scene-environment.ts` 和 `visual-workflow.ts` 约束照片式构图及素材白名单。校验 `comfy-workflow.ts` 中实际连接到采样器的通道和图像输入，改造 `image-pipeline.ts`、`comfyui.ts` 的提交与脱敏诊断。通过资产标记、复用过滤、审核和 Ren’Py 素材选择做定向替换。保留项目中的原始文字、已确认风格和既有图像。
