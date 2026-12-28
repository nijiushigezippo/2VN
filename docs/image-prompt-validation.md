# V0.2.3 生图、素材隔离与 Ren’Py 验收

## 如何处理旧项目中的问题图片

打开「素材管理」，选中背景或剧情 CG，展开「标记图片异常」，选择「包含对话框或游戏 UI」，点击「标记并归档」。同一原图在项目内的各处引用会一起隔离。保留了图片原件、来源和原审核记录。其他素材可继续使用。

在原图最早出现的相容场景点击「重画候选图」。检查并确认新图后，已授权阅读计划可将这张新图复用到视觉事实相同的后续场景。完成后保存项目。「设置 → 开发者工具」中的「本次会话生图诊断」可查看实际条件通道、模型、LoRA、参考资产 ID 和任务 ID。诊断保留在本次会话内。

## 真实 ComfyUI 验证

使用本机 MOSS 文生图模型 `moss_image_sft_bf16.safetensors`、`KOOK-MOSS-SFT-观澜.safetensors` LoRA、`KSampler` 的 `er_sde` 和 `simple`，固定种子 `3942070471`、CFG 3、25 步、1360×768。选择原始输出节点 9，以便直接核对采样结果。使用主进程正式生图入口捕获 `/prompt` 请求，经独立的 `57.value → 29 → 31.positive` 和 `36.text → 31.negative` 发送。素材来自自编测试原文。[实际任务日志](../.task/prompt-v023/production-real.log) · [CG 角色设定复测](../.task/prompt-v023/production-cg.log)

| 样本 | 人工核对 | 实际证据 |
| --- | --- | --- |
| A 雪地住宅楼入口 | 灰砖、铁门、积雪和建筑上的旧门牌保留，未见人物、对白框和游戏 UI。 | [原图](../.task/prompt-v023/final-A-snow.png) · [实际节点](../.task/prompt-v023/final-A-snow-submitted.json) |
| B 冬季室内 | 窗沿积雪、木桌和台灯，未见人物、对白框和游戏 UI。 | [原图](../.task/prompt-v023/final-B-room.png) · [实际节点](../.task/prompt-v023/final-B-room-submitted.json) |
| C 白底单人图 | 一名人物，未见界面叠层。本地 BiRefNet 生成了透明显示副本。 | [原图](../.task/prompt-v023/final-C-portrait.png) · [透明立绘](../.task/prompt-v023/final-C-portrait-cutout.png) · [实际节点](../.task/prompt-v023/final-C-portrait-submitted.json) |
| D 阅读信件的事件 CG | 人物和信纸属于画内内容。未见姓名栏、对白框或 HUD。 | [原图](../.task/prompt-v023/final-D-event.png) · [实际节点](../.task/prompt-v023/final-D-event-submitted.json) |

旧方式的雪地对照使用同一模型、种子与采样参数，保留旧正向中常见的界面术语，负向留空。这次对照图也未出现 UI，说明该类污染会随具体描述和采样变化。旧走廊原图提供了实际污染证据，新样本验证了新版请求与画面结果。 [旧方式对照](../.task/prompt-v023/legacy-snow.png) · [旧图审查](image-prompt-contamination-audit.md)

## 自动化和原生回归

- 两份 TypeScript 配置通过，45 个测试文件、785 项测试通过。自动化覆盖类型白名单、工作流节点和参考图约束、历史素材保留、同素材的三处引用隔离与一次批准替换、阅读计划授权和启动候选。[类型检查](../.task/prompt-v023/typecheck-final.log) · [完整测试](../.task/prompt-v023/unit-verified.log)
- 实际 Ren’Py 8.6.1 Lint 通过。将四张实拍式合成素材导入剧本，原生窗口显示了背景、抠像角色和 CG，CG 结束时恢复底图。[Ren’Py 测试](../.task/prompt-v023/renpy-real-final.log) · [背景、透明立绘及原生对白](../.task/prompt-v023/renpy-real-59iind/project/native-C-portrait.png) · [CG 与原生旁白](../.task/prompt-v023/renpy-real-59iind/project/native-D-event.png)
- 打包版中，停留在原生阅读片段 44 时隔离共享背景，同一个 Ren’Py 进程当场切换到中性占位。实际双击脚本、桌面异常归档、创建剧情 CG、旧工程重开和诊断读取也已通过。[实时阅读](../.task/prompt-v023/live-final-r2.log) · [桌面回归](../.task/prompt-v023/desktop-final.log) · [启动脚本](../.task/prompt-v023/launcher-final.log)
- 原生存档、读档、回滚、已读跳过、历史和自动播放回归用例通过。[Ren’Py 阅读回归](../.task/prompt-v023/renpy-save-regression.log)
- 首次启动测试服务触发了 ComfyUI 素材目录数据库迁移。已恢复迁移前的自动备份并核对哈希，后续用隔离的输入、输出和用户目录验收。[本地测试清理日志](../.task/prompt-v023/comfy-cleanup.log)

## 回归边界

- 对支持独立负向的工作流，界面排除词进入实际负向分支。工作流缺少有效独立负向时，诊断会注明仅提交正向。无法查清提示词和采样连接的图需要先在设置里校验或更换。
- 表情、姿态和角色参考编辑使用已有审核入口。自动化测试核对最终节点、参考图数量及活动图片分支。剧情 CG 的默认文生图样本使用可核实的角色视觉设定和物件作为文字条件，人物一致性与画内文字的可读性仍需人工确认。
- 生成后图像质量由用户检查和标记。少量固定样本用于验收，模型仍可能在其他画面生成非预期元素。
