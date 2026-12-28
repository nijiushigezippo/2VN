# V0.1.0 实现说明

## 技术组成

Electron 主进程负责 API、文件选择、工程保存和凭据；沙箱 preload 通过 `window.inkscene` 暴露固定 IPC 方法。React + TypeScript 渲染器负责工作区、审核界面和阅读器。Vite 分别构建页面、ESM 主进程和 CommonJS preload。

主进程校验 IPC 来源和输入；页面使用 context isolation、禁用 Node integration 和脚本内联。图片只允许受限的 PNG/JPEG/WebP 数据。小说文本作为待分析数据传给模型，不作为系统指令。

## 项目 JSON

`schemaVersion: 1`，`version: "0.1.0"`。核心字段：

| 字段 | 内容 |
| --- | --- |
| `novel.fullText` | 不可改写的原始文本 |
| `novel.paragraphs` | 稳定 ID、原文与 UTF-16 `[start,end)` 位置 |
| `novel.chapters` | 章节与段落范围 |
| `characters` | 人物、别名、原文外貌依据、视觉建议、未知信息、提示词审核/版本、基准与表情图片 |
| `scenes` | 原文范围、背景/插画类型、时间地点、光线构图、关键物品、证据、视觉补充、审核/版本和图片 |
| `dialogueLines` | 原文段落 ID、说话人、情绪、旁白/心理活动标记 |
| `analysisHistory` | 成功分析的范围和时间 |
| `readingProgress` | 当前段落与时间 |

图片以 data URL 保存，项目文件可独立重开。原文显示来自 `novel.paragraphs`，模型不能替换原文。导入时重新解析全文检查段落覆盖、范围、图片与引用。

模型只返回人物、场景与对话标注。应用补充本次分析范围，校验所有段落的覆盖、顺序与人物引用，并将新生成提示词设为待审核。提示词一旦编辑即撤销审核；后台也检查审核状态。异步结果需匹配项目、目标与提示词版本，取消后的结果不再应用。

已有审核、编辑或图片的场景保留；角色按名称与有意义的别名合并，避免只因模型在不同章节复用了 ID 而误合并人物。

## 服务与持久化

文本服务实现两种独立请求格式。图像提供方由 `ImageProvider` 适配器选择：

- `openai-images`：保留原有 `/images/generations`、base64/URL 返回和 Key 行为。
- `comfyui`：独立地址、独立超时与 API 工作流，不读取也不发送 OpenAI 图像 Key。没有云端自动回退或导入即上传。

### ComfyUI 工作流

内置 MOSS 模板以 `src/shared/moss-workflow.json` 源文件导入 TypeScript。设置 schema 增加 `imageProvider.comfyui`，旧设置缺少该字段时自动补默认值，原有 `imageProvider.protocol/baseUrl/model/...` 字段保持可解析。ComfyUI 配置和执行超时（默认 15 分钟）与连接测试超时（默认 8 秒）分开。

模板验证与请求构造位于 `src/shared/comfy-workflow.ts`：

- 校验节点对象、`class_type`、`inputs`、连线引用、依赖循环、正向字段为标量文本、输出节点存在；
- 从选定输出节点反向收集依赖并裁剪其余 SaveImage/预览分支；
- 在深拷贝后写入提示词与随机/固定种子，绝不改写已保存模板；
- 内置绑定为正向 `57.value`、负向 `36.text`、种子 `31.seed` 与可选 `46.seed`，输出 9（原始）或 51（SeedVR2，默认）。
- 导入仅接受扁平 API 格式；画布 `nodes/links` 明确拒绝并提示使用 Save (API Format)。导入模板保存前清空正向字段中的残留文本。

`src/main/comfyui.ts` 在主进程执行网络生命周期：`POST /prompt`（校验 `prompt_id`、拒绝非空 `node_errors`），轮询 `/history/{id}` 与可选 `/queue`，只读取选定输出节点的图像，再把 `filename/subfolder/type` 编码到同源 `/view` 下载，保留反向代理路径前缀。所有 GET/POST 使用 `redirect:'error'`，图像限制 32MB 且校验 PNG/JPEG/WebP MIME 与文件头；项目导入、校验和图片导入共用该限制。连接测试只读 `/system_stats`、`/object_info`，校验节点类与旧版/V3 COMBO 枚举模型选项，不提交生成。

取消/超时通过 AbortSignal 传播；拿到 `prompt_id` 后仅发送 `POST /queue {"delete":[id]}` 与定向 `POST /interrupt {"prompt_id":id}`，不使用全局中断、清空队列或删除历史。清理使用独立 2 秒上限并吞掉清理失败。收到 `prompt_id` 前的取消无法定向清理服务器内部任务，这是 ComfyUI 协议限制。

生成阶段通过 `imageProgress` 事件从受信任的 invoke sender 发给 preload；preload 仅暴露带校验的回调并返回取消订阅函数。渲染器用 `requestId + operation` 双重匹配，旧请求事件不能更新新操作。图像连接测试使用独立可取消控制器，不占生成锁。

### 项目与凭据

Key 默认只在主进程会话中保存；可选 `safeStorage.encryptString/decryptString` 加密落盘。配置与加密凭据在系统应用数据目录，项目文件不携带凭据。ComfyUI 工作流与节点映射保存在 `settings.json`，不写入凭据或整本小说。项目路径绑定项目 ID，避免打开旧工程后新建/粘贴另一小说时覆盖原工程。

### 表情生成

角色目标可带六类表情枚举之一。主进程在已批准的基准提示词后追加简短表情指令，渲染器沿用项目、目标、提示词版本守卫，并且只有返回的 `expression` 与请求一致时才写入对应 `expressionPortraits[expression]`，不覆盖基准立绘或手动导入。该流程仍是文生图，不保证与基准立绘同一身份。
