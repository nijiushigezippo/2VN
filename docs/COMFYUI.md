# 本地 ComfyUI 快速上手（InkScene V0.1.0）

InkScene 的图像生成支持两种互相独立的提供方：

- **OpenAI Images 兼容服务**：继续使用原有地址、模型名和 Key。
- **本地 ComfyUI**：使用独立的 ComfyUI 地址，不需要云端模型名或 API Key。默认 `http://127.0.0.1:8188`。

两者不会自动回退：选择 ComfyUI 后，生成失败只会报告 ComfyUI 错误，不会偷偷改走云端。ComfyUI 也从不接收 OpenAI 的 Key。

V0.1.0 内置模板根据用户确认可用的 MOSS 工作流整理，保留采样器、步数、尺寸和模型名称。已在本机验证 MOSS 原图生成，以及 SeedVR2 输出的 4558×2560 PNG（约 20MB）生成与取回。自动化测试另用本地模拟服务覆盖错误、超时、取消和项目保存流程。

验收记录与阅读器截图见 [ComfyUI 集成验收](COMFYUI-VERIFICATION.md)。

## 1. 确认 ComfyUI 与模型

先启动本机 ComfyUI，并确认以下模型文件已放在对应目录：

| 用途 | 节点 | 文件名 |
| --- | --- | --- |
| MOSS UNET | `UNETLoader` | `moss_image_sft_bf16.safetensors` |
| 文本编码器 | `CLIPLoader`（`type=moss_image`） | `qwen3.5_9b_int8_convrot.safetensors` |
| VAE | `VAELoader` | `flux2-vae.safetensors` |
| LoRA | `LoraLoaderModelOnly` | `KOOK-MOSS-SFT-观澜.safetensors` |
| SeedVR2 DiT | `SeedVR2LoadDiTModel` | `seedvr2_ema_7b-Q8_0.gguf` |
| SeedVR2 VAE | `SeedVR2LoadVAEModel` | `ema_vae_fp16.safetensors` |

内置模板还使用 `ResolutionSelector`、`EmptyFlux2LatentImage`、`SkipLayerGuidanceDiTSimple`、`INTConstant`、`ImageScaleToTotalPixels` 和 SeedVR2 相关自定义节点。连接测试会读取 `/object_info` 检查这些节点类以及可枚举的模型选项；缺失时会直接给出中文错误，不会提交生成任务。

## 2. 在 InkScene 中启用

1. 打开“设置”中的“图像模型 · 立绘与场景”。
2. 勾选“启用图像生成”。
3. “生图方式”选择“本地 ComfyUI”，或点击“使用本地 ComfyUI（127.0.0.1:8188）”。
4. 确认 ComfyUI 地址。默认地址只适用于本机；远程 ComfyUI 必须使用 HTTPS，且不支持在地址中夹带账号、查询参数或片段。
5. 点击“使用内置 MOSS 模板”。不需要粘贴 JSON。
6. 选择输出图：
   - **SeedVR2 精修放大图（默认，较慢）**：与用户确认的完整工作流一致，显存占用更高，使用输出节点 51。
   - **MOSS 原图（较快）**：跳过 SeedVR2 分支，使用输出节点 9。
7. 种子默认每次随机，也可固定为 0–4294967295 之间的整数，兼容 SeedVR2。随机只影响本次请求，不会改写已保存模板。
8. 点击“保存并测试图像连接”。连接测试只读取 `/system_stats` 和 `/object_info`，**不会排队或生成图片**。

生成总超时默认 15 分钟，覆盖提交、排队、生成和下载。连接测试超时默认 8 秒，适合快速判断服务是否可用。

## 3. 内置模板节点映射

| 映射 | 节点.字段 |
| --- | --- |
| 正向提示词 | `57.value`（`PrimitiveStringMultiline`） |
| 负向提示词 | `36.text`（`CLIPTextEncode`，模板中为空） |
| 主种子 | `31.seed`（`KSampler`） |
| 可选第二种子 | `46.seed`（`SeedVR2VideoUpscaler`，仅输出 51 时参与） |
| 原始图像输出 | `9`（`SaveImage`） |
| SeedVR2 输出 | `51`（`SaveImage`） |

每次生成会把已审核提示词写入 `57.value`，然后**只保留从选定输出节点可达的节点**。选择 51 时会运行 SeedVR2 分支；选择 9 时会裁剪掉 SeedVR2 与节点 51，避免另一条 SaveImage/预览分支白跑。

## 4. 导入自己的 API 格式工作流

1. 在 ComfyUI 中使用菜单 **Save (API Format)**（中文界面为“工作流 → 导出（API）”）导出 `api.json`。
2. 在 InkScene 设置中点击“导入 API 格式 JSON”，通过系统文件对话框选择该文件（最多 5MB）。
3. 设置正向提示词节点/字段、输出节点 ID；需要时展开“显示高级节点映射”，填写负向节点/字段和最多两个种子节点/字段。
4. 点击“验证模板与映射”或直接保存。验证会检查：
   - JSON 是扁平节点对象，每个节点都有 `class_type` 和 `inputs`；
   - 正向字段存在、是标量文本而不是节点连线；
   - 输出节点存在且带 `images` 输入；
   - 所有连线引用有效、依赖图无循环；
   - 正向节点确实位于输出节点的依赖图中。
5. 导入不会自动猜测全部映射。若原模板的正向/输出 ID 与 InkScene 默认值不同，会显示可操作的错误提示；负向和种子映射只在对应节点存在时保留。

普通画布工作流的 JSON 含顶层 `nodes`/`links`，不能直接执行。InkScene 会拒绝并提示重新导出 API 格式，不会尝试脆弱的画布转换器。

导入的模板保存在设置文件中；保存时会清空“正向提示词”字段中残留的旧文本，避免把上一次的提示词或小说片段当作模板长期保存。凭据与工作流分开保存，项目 `.inkscene.json` 不包含它们。

## 5. 生成与取消

- 提交：`POST /prompt`，请求体为 `{ prompt, client_id }`。
- 若 HTTP 200 但 `node_errors` 非空，立即报错；若已分配任务 ID，会定向清理这个任务。
- 轮询：`GET /history/{prompt_id}`；可选读取 `GET /queue` 显示“排队中/生成中”。界面只展示真实阶段，不显示虚构百分比。
- 完成：只读取**选定输出节点**的 `outputs[nodeId].images`，不会用历史记录里的第一张图凑数。
- 下载：把 `filename`、`subfolder`、`type` 编码到当前配置地址的 `/view`（保留反向代理路径前缀），不会跟随服务器返回的任意 URL；只接受 32MB 以内的 PNG/JPEG/WebP，并校验文件头。
- 取消或超时：发出 `POST /queue {"delete":[id]}` 和定向的 `POST /interrupt {"prompt_id":id}`。只处理自己的 `prompt_id`，不会发送全局 `/interrupt {}`、清空队列或删除他人历史。
- 如果取消发生在 `/prompt` 返回 `prompt_id` 之前，InkScene 无法知道服务器内部任务 ID，这是协议层限制；拿到 ID 后才会执行上述定向清理。
- 清理使用独立短超时并吞掉清理请求错误，避免取消流程卡死或产生未处理的 Promise rejection。

## 6. 错误与限制

- **服务不可用**：确认 ComfyUI 已启动、端口正确；远程服务需 HTTPS。
- **缺少节点/模型**：连接测试会列出缺失的节点类或枚举值。
- **显存/内存不足**：减少 SeedVR2 放大、降低分辨率/批次，关闭其他占用显存的程序后重试。
- **完成但无图**：检查输出节点是否为真正保存图像的 `SaveImage`，以及是否选择了正确节点 ID。
- **图像无效**：服务器返回的 MIME 或文件头不合法、超过 32MB 时会拒绝。
- **项目大小**：项目文件仍以 100MB 为上限。素材较多时优先选择 MOSS 原图，或先压缩图片再导入。

文生图（T2I）的限制：

- 不能保证角色与基准立绘完全同一身份；表情变体只是在已批准提示词后追加简短表情指令。需要稳定身份请使用参考图编辑/角色一致性工作流，不要在 T2I 上作此承诺。
- 不会自动抠除背景，也不会自动统一多张图的画风或服装。
- 不承诺 MOSS 模板在不修改工作流的情况下适配所有模型或显存配置。
