# ComfyUI 集成验收 · V0.1.0

验收日期：2026-11-14。Windows 运行包已更新到 `release/win-unpacked`，根目录 `启动墨境.cmd` 会启动该运行包。

Claude Code 完成主体实现；Codex 复核并修正了 SeedVR2 的 32 位种子范围、V3 COMBO 模型选项校验、反向代理下载路径、已入队但返回节点错误时的定向清理。实测发现精修 PNG 超过原有 10MB 上限，因此将生成、导入和项目校验的单图上限统一为 32MB。

## 自动化与桌面验收

| 验证 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 12 个文件、143 项测试通过 |
| `npm run build` | 通过；保留既有的 Vite 分包体积提示 |
| `npm run test:desktop` | 原有文本接口、图像接口、项目读写与阅读器回归通过 |
| ComfyUI 桌面模拟服务验收 | 源码运行与 Windows 打包版均通过 |
| `npm run package` | Windows 免安装运行包生成成功 |
| `npm run test:packaged` | 原有功能的打包版回归通过 |

ComfyUI 桌面验收覆盖：连接测试不生图、原生 API 工作流导入及画布格式拒绝、审核前阻止请求、提示词引号与换行保留、按输出节点取图、角色/表情/场景按钮分别写入正确位置、错误/OOM/完成无图、定向取消后再次生成、进度事件关联，以及保存和重开项目。ComfyUI 请求未携带云端图像 Key；未调用真实付费云端服务。

## 真实本地模型验收

环境：ComfyUI 0.45.3，RTX 3080 20GB，使用现有 MOSS / SeedVR2 模型和节点。

| 测试 | 结果 |
| --- | --- |
| MOSS 原图（输出 9） | 生成并取回 3,422,910 字节 PNG；约 138 秒 |
| SeedVR2 精修（输出 51） | 生成并取回 4558×2560、20,117,279 字节 PNG；复用原图缓存，约 60 秒 |
| 真实桌面 IPC | 连接 ComfyUI，取回上述精修结果，保存为 26,824,710 字节项目，重开后图像与原文一致，阅读器正常显示 |

真实测试使用原创小巷场景提示词、固定种子 17286，保留 25 步和原工作流模型参数。缓存会影响耗时，上述时间不是每次冷启动生成的承诺。随机种子的范围另外通过边界测试与桌面请求验证。

![真实本地生成结果在阅读器中的显示](comfyui-reader-preview.png)

详细记录位于 `.task/comfy-integration/`：`live-provider-report-9.json`、`live-provider-report-51.json`、`live-desktop/report.json`、`ipc-smoke/report.json` 和 `ipc-smoke/report-packaged.json`。测试均使用独立配置目录，没有修改用户正在使用的设置与凭据，也没有更换 ComfyUI 模型和环境。

## 当前限制

- 项目文件总上限仍为 100MB，单图最多 32MB。
- 表情生成仍是文生图，不保证人物身份与基准图完全一致；参考图编辑、自动批量生成尚未接入。
- 若在服务器返回任务 ID 前取消，客户端无法定向清理未知 ID 的任务。
- 自定义工作流需要 ComfyUI 的 API 格式 JSON，不能直接导入画布 JSON。

操作说明见 [本地 ComfyUI 快速上手](COMFYUI.md)。
