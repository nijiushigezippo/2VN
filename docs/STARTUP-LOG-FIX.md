# Windows 启动日志被占用修复（V0.1.0）

## 现象

在 Windows 上双击项目根目录的 `启动墨境.cmd` 时，命令窗口结束，但没有出现新的墨境主窗口。实际运行的打包程序本身没有启动。

## 已验证的根因

脚本原来的启动行是：

```bat
start "" "%INKSCENE_EXE%" >> "%INKSCENE_LOG%" 2>&1
```

其中 `INKSCENE_LOG` 固定为 `logs\startup.log`。CMD 会先打开重定向目标，再执行 `start`。当这个固定文件已经被另一个进程以不共享写入的方式占用时：

1. CMD 无法打开 `logs\startup.log`；
2. 重定向失败，`start` 根本没有执行；
3. 错误只输出到控制台（`The process cannot access the file because it is being used by another process.`）；
4. 失败重定向不会可靠地设置 `ERRORLEVEL`，脚本后面的 `if errorlevel 1` 仍可能使用旧值；
5. 脚本继续走到 `exit /b 0`，表现为“一闪而过、没有新窗口”。

现有启动器单元测试把整条 `start` 行替换成了 `echo`，同时删掉了 `>> "%INKSCENE_LOG%" 2>&1`，因此没有覆盖“重定向失败导致 START 不执行”的路径。

### 证据边界

- 可以确认的诊断证据是：`logs/startup.log` 写入打开失败（文件正在被使用），实际未修改的脚本通过长寿命父进程执行时输出上述 CMD 重定向错误，命令返回 0，且没有创建新的 background-only 进程。
- 这里只确认了“该固定文件正在被占用”这一文件级事实；没有进一步确认究竟是哪一个进程持有它，也没有把旧程序、缓存访问拒绝消息或应用崩溃当作根因。
- 在隔离 helper 存活期间直接运行当前 `release/background-only/win-unpacked/墨境 InkScene.exe` 可以观察到可见主窗口（曾在隔离进程上观察到非零 `MainWindowHandle`）。因此不应把本次问题归因于应用崩溃。
- 旧版本运行时的缓存访问拒绝信息是非致命的，不是本次启动失败的原因。

## 修复内容

启动器现在只做最小的 Windows 启动层修复：

- 每次启动在 `logs/` 下创建独立的日志文件，名称为 `startup-<时间>-<随机数>.log`。名称包含时间与多个随机值，并在创建前检查同名文件；如果已存在则重试，避免复用共享的固定文件。
- 启动前先用同一条日志路径实际写入“启动器开始”并检查文件存在且非空。日志目录或文件不可写时会直接进入失败提示，不再继续执行 `start`。
- 打包程序与源码回退（`npm run build` / `npm start`）都使用这一次启动创建的同一份独立日志。
- `start` 返回非 0（包括受控的进程创建/执行失败）时，脚本立即进入 `startup_failed`：向本次独立日志追加失败原因，保留中文错误窗口并返回 1，不再无条件执行 `exit /b 0`。成功路径仍为异步启动，不等待应用退出；该检查只覆盖 START 返回失败的情况，不声称能发现应用稍后崩溃。
- 失败时保留现有 `pause` 窗口，显示本次日志路径，并返回非 0 退出码。成功路径仍为异步启动，不等待应用退出，也不引入单实例或窗口等待逻辑。
- 不再写入固定的 `logs/startup.log`，也不创建“最新日志”固定指针；旧日志即使一直被占用也不会影响启动。
- 九个运行包候选、按 `app.asar` 时间选择最新包、中文与空格路径、CRLF/UTF-8 无 BOM 均保持不变；新增第九候选 `release/metadata-patch/win-unpacked`，由 root 生成该新包后生效，启动器不会覆盖运行中的旧包。
- 没有修改应用代码、profile、设置、小说文件、API/工作流或任何现有 release 目录，也没有重新打包 Electron 产物。

日志只记录启动器自身的运行信息：启动时间、所选运行包路径、启动步骤与失败原因；不记录密钥、模型凭据或小说内容。

## 日志位置与排查

- 每次启动的日志：`logs/startup-<时间>-<随机数>.log`。
- 启动失败时，保留的命令窗口会打印本次日志的完整路径。
- 排查时查看 `logs/` 中按修改时间最新的 `startup-*.log`。
- 不需要删除 `logs/startup.log`、设置文件、缓存或旧日志；旧的固定日志可以保持原样。
- 如果窗口提示“无法创建本次启动日志”，请确认 `logs` 存在且可写，并且 `logs` 本身不是只读文件。

## 测试与实际 smoke

启动器单元测试保留真实的 `>> "%INKSCENE_LOG%" 2>&1`，只把 GUI 进程创建替换为可等待的 `cmd echo`，因此走的是实际 CMD 重定向与启动分支：

- CRLF、UTF-8 无 BOM、九个候选与最新包选择仍被覆盖。
- 固定 `logs/startup.log` 以 `FileShare.None` 独占锁定时，连续两次启动仍分别生成两份不同的新日志，两份日志都包含实际启动分支输出与所选 exe 路径。
- 保留真实 `>> "%INKSCENE_LOG%" 2>&1` 的受控 START 进程创建失败被覆盖：fixture `.exe` 存在但不是可执行文件，外层 `if exist` 通过而 START 无法创建进程；脚本返回 1、输出中文失败提示，并在新日志中记录失败原因。旧的“无条件 exit 0”会在这项测试中失败。
- `logs` 位置不可写时，脚本显式返回 1 并输出中文错误，不依赖 START 后的 `ERRORLEVEL`。
- 打包 exe 缺失且源码回退依赖缺失时，脚本显式返回 1，新日志中记录失败原因。

本次集成实际执行：`npm test -- tests/launcher.test.ts tests/launcher-visual.test.ts` → 2 个文件、25 个用例通过；`node --check .task/startup-diagnosis/launcher-smoke.cjs` → 通过。实际 GUI smoke 未在此执行。

实际 launcher smoke（`.task/startup-diagnosis/launcher-smoke.cjs`）由 root 在可交互 Windows 桌面会话中执行；本次集成本身不运行它，也不声称它已经通过：

- 把真实、未修改的 `启动墨境.cmd` 按字节复制到 `.task` 下的唯一隔离工作区，只用一个目录 junction 暴露选中的真实运行包（未传参时按 `app.asar` 时间从九个候选中选最新，也接受可选 exe 参数）；不再硬编码 background-only。
- 在隔离工作区的 `logs/startup.log` 上持有 `FileShare.None` 锁（不触碰用户真实的 `logs/startup.log`），通过 CMD 执行复制件；使用隔离的 `INKSCENE_TEST_USER_DATA`、临时目录与合成空 profile，不读取用户 profile、不访问模型服务。
- 只等待 CMD 的 `exit` 事件（不等待可能被 GUI 子进程继承的管道 EOF），CMD 退出后关闭捕获句柄；要求退出码为 0、恰好多出一份新的 `startup-*.log`，并且所选真实 exe 产生的主进程在 CMD 返回后仍保持非零 `MainWindowHandle`。
- 进程查询只使用 `Get-Process -Name $env:SMOKE_PROCESS_NAME`（进程名经环境变量传递）后再做严格 fixture 路径前缀匹配；不扫描全部 Windows 进程的 Path，不查询或清理真实 `release` 目录。
- 清理前再次核对进程名、fixture 路径与启动时间，只终止本次 fixture 新建的 PID 和脚本自己持有的锁 helper；不依赖历史 PID，也不终止任何预先存在的真实应用。
- 所有循环和总运行时间都有界（总计不超过 60 秒），工作区、junction 与 `launcher-smoke-result.json` 证据保留，不删除或移动 junction 目录。报告包含所选包路径、PID/HWND、CMD 返回值、日志位置、清理的 scoped ID 与限制。

### 测试限制

- 本文档记录的启动器 focused 测试和静态脚本检查已由 Claude Code 执行；实际 GUI smoke 必须由 root 随后运行，本文档不声称该 smoke 已通过。
- smoke 需要可交互的 Windows 桌面会话；只通过 `Get-Process` 的 `MainWindowHandle` 判断窗口存在，不做 UI 自动化。
- 它验证当前选中的真实运行包与当前 launcher 的组合，不覆盖所有控制台代码页、杀毒软件、权限策略或未来重新打包的产物。
- 它不会访问模型/网络/GPU 服务，也不证明业务流程；仅证明“固定日志被占用时启动器仍能真正创建主进程并显示窗口”。
- 单元测试把 GUI 进程创建替换为 `cmd echo` 或受控失败的 START，但保留了真实重定向；它们验证启动层行为，不替代实际 smoke。
- 本次为 launcher-only 修复，未重新构建或重新打包应用；版本号仍为 0.1.0。`release/layout-fix` 由 root 独立打包，用于对话留白修复。
