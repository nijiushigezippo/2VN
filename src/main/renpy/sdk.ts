import { portableSaves } from '../portable-profile';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type SpawnOptions } from 'node:child_process';

/**
 * Ren'Py SDK subprocess integration.
 *
 * Security boundaries:
 * - Only an explicitly supplied SDK root is inspected, read-only.
 * - Commands are always executed as `<sdk-python> -B <sdk>/renpy.py ...` with an
 *   argument array, shell:false, and a sanitized environment. No .bat/.cmd and
 *   no arbitrary command strings are executed.
 * - Command support (including lint --error-code) is verified through the
 *   official `<command> --help` before the real operation. Unverifiable
 *   support fails closed instead of reporting a false success.
 * - SDK source/templates are never written. Project and destination paths are
 *   rejected when they would resolve inside the SDK root.
 */

const MAX_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_HELP_STREAM_BYTES = 512 * 1024;
const MAX_VERSION_STREAM_BYTES = 256 * 1024;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 600;
const MAX_DETAIL_LENGTH = 1400;
const MAX_ERROR_LINES = 20;

const DEFAULT_HELP_TIMEOUT_MS = 30_000;
const DEFAULT_LINT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_GENERATE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_BUILD_TIMEOUT_MS = 20 * 60_000;
const VERSION_HELP_TIMEOUT_MS = 20_000;
const VERSION_PROBE_TIMEOUT_MS = 20_000;

const REQUIRED_GENERATED_FILES = ['options.rpy', 'gui.rpy', 'screens.rpy'];

const PYTHON_PRIORITY = [
  'py3-windows-x86_64',
  'py3-windows-amd64',
  'py3-windows-arm64',
  'py3-windows-i686',
  'py3-windows-win32'
];

export interface RenpySdk {
  root: string;
  version: string;
  executable: string;
  script: string;
  launcherDir?: string;
  guiDir?: string;
  pythonRuntime?: string;
}

export interface RenpyCommandReport {
  ok: boolean;
  logPath: string;
  detail: string;
  warnings: string[];
  command?: string[];
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: boolean;
  errors?: string[];
}

export interface RenpyChildProcess {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  exitCode: number | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: string, listener: (...args: any[]) => void): this;
}

export type RenpySpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions
) => RenpyChildProcess;

export interface RenpySdkOperationOptions {
  skipMainMenu?: boolean;
  keepRunningAfterParentExit?: boolean;
  embedHost?: { handle: string; pid: number };
  onStarted?: (child: RenpyChildProcess) => void;
  /** Test seam only; production always uses child_process.spawn. */
  spawnFn?: RenpySpawnFn;
  /** Test seam only; production inherits the sanitized process environment. */
  env?: NodeJS.ProcessEnv;
  helpTimeoutMs?: number;
  timeoutMs?: number;
  launchTimeoutMs?: number;
  maxStreamBytes?: number;
}

export class RenpySdkError extends Error {
  readonly missing: string[];

  constructor(message: string, missing: string[] = []) {
    super(message);
    this.name = 'RenpySdkError';
    this.missing = missing;
  }
}

interface TrustedSdk {
  root: string;
  executable: string;
  script: string;
  launcherDir: string;
  guiDir: string;
}

interface ProcessOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  truncated: boolean;
  spawnError: string | null;
  durationMs: number;
  timeoutMs: number;
}

interface HelpProbe {
  ok: boolean;
  detail: string;
  text: string;
  language: boolean;
  tokens: string[];
}

interface PostValidation {
  ok?: boolean;
  detail?: string;
  warnings?: string[];
  errors?: string[];
}

interface LogWriteResult {
  logPath: string;
  error: string | null;
}

let logSequence = 0;

const defaultSpawnFn: RenpySpawnFn = (command, args, options) =>
  spawn(command, args, options) as unknown as RenpyChildProcess;

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function isInside(root: string, target: string): boolean {
  const fold = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const rootPath = fold(path.resolve(root));
  const targetPath = fold(path.resolve(target));
  if (rootPath === targetPath) return true;
  const relative = path.relative(rootPath, targetPath);
  if (!relative) return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function requirePathString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !path.isAbsolute(value.trim())) {
    throw new RenpySdkError(`${label}无效：需要提供绝对路径。`);
  }
  return path.resolve(value.trim());
}

function normalizeEngineVersion(raw: string): { version: string; major: number } | null {
  // Deliberately plain parsing: no Python import and no stock interpreter.
  const match = /(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(raw);
  if (!match) return null;
  const major = Number(match[1]);
  if (!Number.isInteger(major)) return null;
  const version = match[3] ? `${match[1]}.${match[2]}.${match[3]}` : `${match[1]}.${match[2]}`;
  return { version, major };
}

function readVersionMetadata(root: string): string | null {
  const candidates = [
    path.join(root, 'renpy', 'vc_version.py'),
    path.join(root, 'renpy', 'version.py'),
    path.join(root, 'renpy', '__init__.py')
  ];
  for (const file of candidates) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const assignment = /^\s*version\s*=\s*(?:u|r)?["']([^"']+)["']/m.exec(text);
    if (assignment) {
      const parsed = normalizeEngineVersion(assignment[1]);
      if (parsed) return parsed.version;
    }
    const tuple = /^\s*version_tuple\s*=\s*\(([^)]+)\)/m.exec(text);
    if (tuple) {
      const numbers = tuple[1]
        .split(',')
        .map(part => part.trim())
        .filter(part => /^\d+$/.test(part))
        .slice(0, 3);
      if (numbers.length >= 2) {
        const parsed = normalizeEngineVersion(numbers.join('.'));
        if (parsed) return parsed.version;
      }
    }
  }
  return null;
}

function findSdkPython(root: string): { executable: string; runtime: string } | null {
  const libDir = path.join(root, 'lib');
  if (!isDirectory(libDir)) return null;

  const explicit = PYTHON_PRIORITY
    .map(runtime => path.join(libDir, runtime, 'python.exe'))
    .find(isFile);
  if (explicit) {
    const runtime = path.basename(path.dirname(explicit));
    return { executable: explicit, runtime };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(libDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const variants = entries
    .filter(entry =>
      entry.isDirectory() &&
      /^py3-windows(?:-.+)?$/i.test(entry.name) &&
      isFile(path.join(libDir, entry.name, 'python.exe')))
    .map(entry => entry.name)
    .sort((left, right) => {
      const leftRank = PYTHON_PRIORITY.indexOf(left);
      const rightRank = PYTHON_PRIORITY.indexOf(right);
      return (leftRank === -1 ? 99 : leftRank) - (rightRank === -1 ? 99 : rightRank);
    });

  const runtime = variants[0];
  if (!runtime) return null;
  return {
    executable: path.join(libDir, runtime, 'python.exe'),
    runtime
  };
}

function trustedSdk(sdk: RenpySdk): TrustedSdk {
  if (!sdk || typeof sdk !== 'object') {
    throw new RenpySdkError('Ren\'Py SDK 配置无效。');
  }
  const root = requirePathString(sdk.root, 'SDK 目录');
  const executable = requirePathString(sdk.executable, 'SDK Python 路径');
  const script = requirePathString(sdk.script, 'renpy.py 路径');

  if (!isDirectory(root)) {
    throw new RenpySdkError(`Ren'Py SDK 目录不存在：${root}`);
  }
  if (!isInside(root, executable) || path.basename(executable).toLowerCase() !== 'python.exe') {
    throw new RenpySdkError('SDK Python 必须位于所选 SDK 目录内且为 python.exe，已停止执行。');
  }
  if (!isFile(executable)) {
    throw new RenpySdkError(`SDK 自带的 Python 不存在：${executable}`);
  }
  if (!isInside(root, script) || path.basename(script).toLowerCase() !== 'renpy.py') {
    throw new RenpySdkError('SDK 脚本必须是所选 SDK 目录内的 renpy.py，已停止执行。');
  }
  if (!isFile(script)) {
    throw new RenpySdkError(`SDK 的 renpy.py 不存在：${script}`);
  }

  const launcherDir = requirePathString(sdk.launcherDir ?? path.join(root, 'launcher'), 'launcher 目录');
  if (!isInside(root, launcherDir)) {
    throw new RenpySdkError('launcher 目录必须位于所选 SDK 目录内。');
  }
  const guiDir = requirePathString(sdk.guiDir ?? path.join(root, 'gui'), 'gui 目录');
  if (!isInside(root, guiDir)) {
    throw new RenpySdkError('gui 目录必须位于所选 SDK 目录内。');
  }

  return { root, executable, script, launcherDir, guiDir };
}

function assertOutsideSdk(trusted: TrustedSdk, target: string, label: string): void {
  if (isInside(trusted.root, target)) {
    throw new RenpySdkError(`${label}不能位于 Ren'Py SDK 目录内，以免修改 SDK 源文件或模板。`);
  }
}

function resolveLogDir(trusted: TrustedSdk, logDir: string): string {
  const resolved = requirePathString(logDir, '日志目录');
  assertOutsideSdk(trusted, resolved, '日志目录');
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch {
    throw new RenpySdkError(`无法创建日志目录：${resolved}`);
  }
  if (!isDirectory(resolved)) {
    throw new RenpySdkError(`日志目录无效：${resolved}`);
  }
  return resolved;
}

function resolveProjectDir(projectDir: string, requireGame = true): string {
  const resolved = requirePathString(projectDir, '项目目录');
  if (!isDirectory(resolved)) {
    throw new RenpySdkError(`项目目录不存在：${resolved}`);
  }
  if (requireGame && !isDirectory(path.join(resolved, 'game'))) {
    throw new RenpySdkError(`项目缺少 game 目录：${resolved}`);
  }
  return resolved;
}

function ensureDestinationDir(resolved: string): string {
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch {
    throw new RenpySdkError(`无法创建发行目标目录：${resolved}`);
  }
  if (!isDirectory(resolved)) {
    throw new RenpySdkError(`发行目标目录无效：${resolved}`);
  }
  return resolved;
}

/**
 * Build a child environment from a small allowlist. Every inherited PYTHON*
 * and RENPY* variable is dropped, preventing PYTHONPATH/PYTHONHOME injection
 * and Ren'Py data/path overrides from reaching the official SDK interpreter.
 * Values are never logged.
 */
function buildChildEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = [
    'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR',
    'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'PROGRAMDATA',
    'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'
  ];
  const env: NodeJS.ProcessEnv = {
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    RENPY_SIMPLE_EXCEPTIONS: '1'
  };
  for (const key of allowed) {
    const value = source[key];
    if (typeof value === 'string' && value) env[key] = value;
  }
  const saves = portableSaves();
  if (saves) env.RENPY_PATH_TO_SAVES = saves;
  return env;
}

function quoteArgument(value: string): string {
  if (!value || !/[ \t"\\]/.test(value)) return value;
  return JSON.stringify(value);
}

function commandLineForLog(command: string, args: string[]): string {
  return [command, ...args].map(quoteArgument).join(' ');
}

function cleanOutput(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n');
}

function capText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function splitLines(text: string): string[] {
  return cleanOutput(text).split('\n');
}

function dedupeCap(values: string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const value = capText(raw.trim(), MAX_WARNING_LENGTH);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

function startTimeMs(): number {
  return Date.now();
}

function isWinZip(name: string): boolean {
  return /win\.zip$/i.test(name);
}

function snapshotWinZips(dir: string): Map<string, number> {
  const result = new Map<string, number>();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !isWinZip(entry.name)) continue;
    const file = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(file);
      if (stat.size > 0) result.set(file, stat.mtimeMs);
    } catch {
      // Ignore unreadable entries; the post-build check fails closed.
    }
  }
  return result;
}

function newWindowsZip(
  dir: string,
  before: Map<string, number>,
  startedAt: number
): string | null {
  const after = snapshotWinZips(dir);
  for (const [file, mtimeMs] of after) {
    if (!before.has(file) || mtimeMs >= startedAt - 1500) return file;
  }
  return null;
}

function verifyWindowsPackageSource(root: string): { ok: boolean; detail: string; verified: boolean } {
  const candidates = [
    path.join(root, 'renpy', 'common', '00build.rpy'),
    path.join(root, 'renpy', 'build.py'),
    path.join(root, 'launcher', 'game', 'build.rpy'),
    path.join(root, 'launcher', 'game', 'distribute.rpy')
  ].filter(isFile);
  if (candidates.length === 0) {
    return {
      ok: true,
      detail: '未能读取构建源码，Windows 包名依赖 --help 校验。',
      verified: false
    };
  }
  for (const file of candidates) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (/\bpackage_win\b/.test(text) || /["']win["']/.test(text)) {
      return { ok: true, detail: 'SDK 构建源码已声明 Windows 包 win。', verified: true };
    }
  }
  return {
    ok: false,
    detail: 'SDK 构建源码未声明 Windows 包名 win，已停止发行构建。',
    verified: false
  };
}

function extractErrors(text: string): string[] {
  const errors: string[] = [];
  let section: 'errors' | 'warnings' | null = null;
  for (const raw of splitLines(text)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:errors?|错误)\s*[:：]\s*$/i.test(line)) {
      section = 'errors';
      continue;
    }
    if (/^(?:warnings?|警告)\s*[:：]\s*$/i.test(line)) {
      section = 'warnings';
      continue;
    }
    if (/^(?:statistics|统计)\b/i.test(line) || /^Lint (?:is not finding|found)\b/i.test(line)) {
      section = null;
      continue;
    }
    if (/^(?:error|错误)\s*[:：]/i.test(line)) {
      errors.push(line);
      continue;
    }
    if (/^traceback\b/i.test(line)) {
      errors.push(line);
      continue;
    }
    if (section === 'errors') errors.push(line);
  }
  return dedupeCap(errors, MAX_ERROR_LINES);
}

function extractWarnings(text: string, assumeUnlabeled: boolean): string[] {
  const warnings: string[] = [];
  let section: 'warnings' | 'errors' | null = null;
  for (const raw of splitLines(text)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:warnings?|警告)\s*[:：]?\s*$/i.test(line)) {
      section = 'warnings';
      continue;
    }
    if (/^(?:errors?|错误)\s*[:：]?\s*$/i.test(line)) {
      section = 'errors';
      continue;
    }
    if (/^(?:statistics|统计)\b/i.test(line) || /^Lint (?:is not finding|found)\b/i.test(line)) {
      section = null;
      continue;
    }
    if (/^(?:warning|警告)\s*[:：]/i.test(line)) {
      warnings.push(line);
      continue;
    }
    if (section === 'warnings') {
      if (/^(?:error|错误)\s*[:：]/i.test(line)) {
        section = 'errors';
      } else {
        warnings.push(line);
      }
      continue;
    }
    if (section === 'errors') continue;
    if (assumeUnlabeled && /^\S+:\d+(?::|\s)/.test(line) && !/^(?:error|错误)\s*[:：]/i.test(line)) {
      warnings.push(line);
    }
  }
  return dedupeCap(warnings, MAX_WARNINGS);
}

function focusedLines(text: string): string {
  const lines = splitLines(text).map(line => line.trim()).filter(Boolean);
  const important = lines.filter(line =>
    /(?:error|错误|exception|traceback|failed|失败|cannot|unable)/i.test(line));
  const tail = lines.slice(-6);
  return dedupeCap([...important.slice(0, 4), ...tail], 8).join('；');
}

function processFailureDetail(outcome: ProcessOutcome, explicitErrors: string[]): string {
  if (outcome.spawnError) {
    return `无法启动 Ren'Py SDK 进程：${outcome.spawnError}`;
  }
  if (outcome.timedOut) {
    return `命令在 ${Math.max(1, Math.round(outcome.timeoutMs / 1000))} 秒内未完成，已仅终止本次子进程。`;
  }
  if (outcome.signal) {
    return `进程被信号 ${outcome.signal} 终止。`;
  }
  if (outcome.exitCode === 0 && explicitErrors.length > 0) {
    return `退出码为 0，但输出包含明确的 error 标记，按失败处理：${explicitErrors.slice(0, 3).join('；')}`;
  }
  if (outcome.exitCode === 0) {
    return '命令完成（退出码 0）。';
  }
  const errorsText = explicitErrors.length > 0
    ? explicitErrors.slice(0, 3).join('；')
    : focusedLines(`${outcome.stdout}\n${outcome.stderr}`);
  return `命令失败（退出码 ${outcome.exitCode ?? '未知'}）${errorsText ? `：${errorsText}` : ''}`;
}

function decodeChunks(chunks: Buffer[], truncated: boolean): string {
  const text = Buffer.concat(chunks).toString('utf8');
  return truncated ? `${text}\n[输出超出上限，后续内容已截断]` : text;
}

interface RunProcessParams {
  onStarted?: (child: RenpyChildProcess) => void;
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawnFn: RenpySpawnFn;
  timeoutMs: number;
  stdoutLimit: number;
  stderrLimit: number;
  windowsHide: boolean;
  detached?: boolean;
}

function runProcess(params: RunProcessParams): Promise<ProcessOutcome> {
  return new Promise(resolve => {
    const startedAt = Date.now();
    let child: RenpyChildProcess | null = null;
    let settled = false;
    let spawnError: string | null = null;
    let timedOut = false;
    let truncated = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timer: NodeJS.Timeout | null = null;

    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        stdout: decodeChunks(stdoutChunks, truncated),
        stderr: decodeChunks(stderrChunks, truncated),
        exitCode,
        signal,
        timedOut,
        truncated,
        spawnError,
        durationMs: Date.now() - startedAt,
        timeoutMs: params.timeoutMs
      });
    };

    const append = (
      chunk: Buffer | string,
      target: 'stdout' | 'stderr'
    ) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      const chunks = target === 'stdout' ? stdoutChunks : stderrChunks;
      const limit = target === 'stdout' ? params.stdoutLimit : params.stderrLimit;
      const used = target === 'stdout' ? stdoutBytes : stderrBytes;
      if (used >= limit) {
        truncated = true;
        return;
      }
      const remaining = limit - used;
      if (buffer.length > remaining) {
        chunks.push(buffer.subarray(0, remaining));
        if (target === 'stdout') stdoutBytes += remaining; else stderrBytes += remaining;
        truncated = true;
        return;
      }
      chunks.push(buffer);
      if (target === 'stdout') stdoutBytes += buffer.length; else stderrBytes += buffer.length;
    };

    try {
      child = params.spawnFn(params.executable, params.args, {
        cwd: params.cwd,
        shell: false,
        windowsHide: params.windowsHide,
        ...(params.detached ? { detached: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: params.env
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null, null);
      return;
    }

    child.stdout?.on('data', (chunk: Buffer | string) => append(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer | string) => append(chunk, 'stderr'));
    child.on('spawn', () => params.onStarted?.(child!));
    child.on('error', (error: unknown) => {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null, null);
    });
    child.on('close', (code: number | null, signal: string | null) => {
      finish(typeof code === 'number' ? code : child?.exitCode ?? null, signal ?? null);
    });

    if (params.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        // Timeout is scoped to the single child owned by this operation.
        try { child?.kill(); } catch { /* owned child only */ }
        finish(null, null);
      }, params.timeoutMs);
      timer.unref?.();
    }

    // Fast/early exits: Node normally emits close asynchronously; this covers
    // injected or unusually fast children whose exitCode is already known.
    if (child.exitCode !== null) {
      setImmediate(() => finish(child?.exitCode ?? null, null));
    }
  });
}

function helpFailure(
  kind: string,
  logDir: string,
  trusted: TrustedSdk,
  detail: string,
  probe: { stdout: string; stderr: string; text: string; command: string[] },
  options: RenpySdkOperationOptions
): RenpyCommandReport {
  return failureReport({
    kind,
    logDir,
    detail: `已停止操作：${detail}`,
    command: probe.command,
    cwd: trusted.root,
    helpText: probe.text,
    stdout: probe.stdout,
    stderr: probe.stderr,
    allowWrite: !isInside(trusted.root, path.resolve(logDir))
  });
}

async function probeHelp(
  trusted: TrustedSdk,
  baseArgs: string[],
  requiredTokens: string[],
  label: string,
  options: RenpySdkOperationOptions
): Promise<HelpProbe & { stdout: string; stderr: string; command: string[] }> {
  const helpArgs = ['-B', trusted.script, ...baseArgs, '--help'];
  const spawnFn = options.spawnFn ?? defaultSpawnFn;
  const outcome = await runProcess({
    executable: trusted.executable,
    args: helpArgs,
    cwd: trusted.root,
    env: buildChildEnv(options.env ?? process.env),
    spawnFn,
    timeoutMs: options.helpTimeoutMs ?? DEFAULT_HELP_TIMEOUT_MS,
    stdoutLimit: options.maxStreamBytes ?? MAX_HELP_STREAM_BYTES,
    stderrLimit: options.maxStreamBytes ?? MAX_HELP_STREAM_BYTES,
    windowsHide: true
  });

  const text = cleanOutput(`${outcome.stdout}\n${outcome.stderr}`);
  const command = [trusted.executable, ...helpArgs];
  if (outcome.spawnError) {
    return {
      ok: false,
      detail: `${label} --help 无法启动：${outcome.spawnError}`,
      text, language: false, tokens: requiredTokens,
      stdout: outcome.stdout, stderr: outcome.stderr, command
    };
  }
  if (outcome.timedOut) {
    return {
      ok: false,
      detail: `${label} --help 在 ${Math.max(1, Math.round(outcome.timeoutMs / 1000))} 秒内未完成。`,
      text, language: false, tokens: requiredTokens,
      stdout: outcome.stdout, stderr: outcome.stderr, command
    };
  }
  if (!text.trim()) {
    return {
      ok: false,
      detail: `${label} --help 未返回任何帮助信息，无法验证 CLI 支持。`,
      text, language: false, tokens: requiredTokens,
      stdout: outcome.stdout, stderr: outcome.stderr, command
    };
  }
  if (/(?:unknown command|invalid choice|unrecognized arguments|no such command)/i.test(text)) {
    return {
      ok: false,
      detail: `${label} --help 不被 SDK CLI 识别。`,
      text, language: false, tokens: requiredTokens,
      stdout: outcome.stdout, stderr: outcome.stderr, command
    };
  }
  const missing = requiredTokens.filter(token => !text.includes(token));
  if (missing.length > 0) {
    const suffix = requiredTokens.includes('--error-code')
      ? '无法安全判定 lint 错误，绝不会把不支持的 lint 误报为 0 错误。'
      : '为避免使用不受支持的参数，已停止。';
    return {
      ok: false,
      detail: `${label} --help 未声明 ${missing.join('、')}；${suffix}`,
      text, language: text.includes('--language'), tokens: requiredTokens,
      stdout: outcome.stdout, stderr: outcome.stderr, command
    };
  }

  return {
    ok: true,
    detail: `${label} --help 已声明 ${requiredTokens.join('、') || '基础命令'}`,
    text,
    language: text.includes('--language'),
    tokens: requiredTokens,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    command
  };
}

function logFileName(kind: string): string {
  logSequence += 1;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeKind = kind.replace(/[^a-z0-9_-]/gi, '_').slice(0, 40) || 'command';
  return `renpy-${safeKind}-${stamp}-${process.pid}-${logSequence}.log`;
}

interface WriteLogParams {
  logDir: string;
  kind: string;
  command: string[];
  cwd: string;
  helpSummary?: string;
  helpText?: string;
  stdout?: string;
  stderr?: string;
  footer: string[];
  allowWrite?: boolean;
}

function writeCommandLog(params: WriteLogParams): LogWriteResult {
  const logDir = path.resolve(params.logDir || process.cwd());
  const logPath = path.join(logDir, logFileName(params.kind));
  if (params.allowWrite === false) {
    return { logPath, error: '日志路径位于 SDK 目录内，未写入。' };
  }
  const sections: string[] = [
    'Ren\'Py SDK command log',
    `time=${new Date().toISOString()}`,
    `kind=${params.kind}`,
    `cwd=${params.cwd}`,
    `command=${params.command.length ? commandLineForLog(params.command[0], params.command.slice(1)) : '(not started)'}`
  ];
  if (params.helpSummary) sections.push(`help-validation=${params.helpSummary}`);
  sections.push('---', '[help]', params.helpText || '(not captured)');
  sections.push('---', '[stdout]', params.stdout || '(empty)');
  sections.push('---', '[stderr]', params.stderr || '(empty)');
  sections.push('---', '[result]', ...params.footer);

  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, `${sections.join('\n')}\n`, 'utf8');
    return { logPath, error: null };
  } catch (error) {
    return {
      logPath,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

interface FailureReportParams {
  kind: string;
  logDir: string;
  detail: string;
  warnings?: string[];
  command?: string[];
  cwd?: string;
  helpText?: string;
  helpSummary?: string;
  stdout?: string;
  stderr?: string;
  allowWrite?: boolean;
}

function failureReport(params: FailureReportParams): RenpyCommandReport {
  const detail = capText(params.detail, MAX_DETAIL_LENGTH);
  const log = writeCommandLog({
    logDir: params.logDir,
    kind: params.kind,
    command: params.command ?? [],
    cwd: params.cwd ?? '',
    helpText: params.helpText,
    helpSummary: params.helpSummary,
    stdout: params.stdout,
    stderr: params.stderr,
    footer: ['ok=false', `detail=${detail}`],
    allowWrite: params.allowWrite
  });
  let finalDetail = detail;
  if (log.error) finalDetail = capText(`${detail}；日志写入失败：${log.error}`, MAX_DETAIL_LENGTH);
  return {
    ok: false,
    logPath: log.logPath,
    detail: finalDetail,
    warnings: dedupeCap(params.warnings ?? [], MAX_WARNINGS),
    errors: [detail],
    command: params.command,
    timedOut: false,
    exitCode: null,
    signal: null
  };
}

interface FinalizeParams {
  kind: string;
  trusted: TrustedSdk;
  logDir: string;
  help: HelpProbe;
  outcome: ProcessOutcome;
  command: string[];
  warnings?: string[];
  post?: PostValidation;
  successDetail?: string;
  explicitErrorsFail?: boolean;
}

function finalizeCommand(params: FinalizeParams): RenpyCommandReport {
  const combined = `${params.outcome.stdout}\n${params.outcome.stderr}`;
  const explicitErrors = extractErrors(combined);
  const errorLinesFail = params.explicitErrorsFail === true && explicitErrors.length > 0;
  const baseOk = !params.outcome.spawnError &&
    !params.outcome.timedOut &&
    !params.outcome.signal &&
    params.outcome.exitCode === 0 &&
    !errorLinesFail;
  let ok = baseOk && params.post?.ok !== false;
  const warnings = dedupeCap([
    ...extractWarnings(combined, params.outcome.exitCode === 0),
    ...(params.warnings ?? []),
    ...(params.post?.warnings ?? [])
  ], MAX_WARNINGS);
  const errors = dedupeCap([
    ...explicitErrors,
    ...(params.post?.errors ?? [])
  ], MAX_ERROR_LINES);

  let detail: string;
  if (params.outcome.spawnError || params.outcome.timedOut || params.outcome.signal ||
      params.outcome.exitCode !== 0 || errorLinesFail) {
    detail = processFailureDetail(params.outcome, errors);
  } else {
    detail = params.successDetail || '命令完成（退出码 0）。';
  }
  if (params.post?.ok === false && params.post.detail) {
    detail = params.post.detail;
  } else if (params.post?.detail) {
    detail = `${detail}${detail.endsWith('。') ? '' : '。'}${params.post.detail}`;
  }
  if (warnings.length > 0 && ok) {
    detail = `${detail}${detail.endsWith('。') ? '' : '。'}已记录 ${warnings.length} 条警告。`;
  }
  detail = capText(detail, MAX_DETAIL_LENGTH);

  const log = writeCommandLog({
    logDir: params.logDir,
    kind: params.kind,
    command: params.command,
    cwd: params.trusted.root,
    helpSummary: params.help.detail,
    helpText: params.help.text,
    stdout: params.outcome.stdout,
    stderr: params.outcome.stderr,
    footer: [
      `ok=${ok}`,
      `exitCode=${params.outcome.exitCode === null ? 'null' : params.outcome.exitCode}`,
      `signal=${params.outcome.signal ?? 'null'}`,
      `timedOut=${params.outcome.timedOut}`,
      `truncated=${params.outcome.truncated}`,
      `durationMs=${params.outcome.durationMs}`,
      `detail=${detail}`
    ]
  });
  if (log.error) {
    ok = false;
    detail = capText(`${detail}；日志写入失败：${log.error}`, MAX_DETAIL_LENGTH);
  }

  return {
    ok,
    logPath: log.logPath,
    detail,
    warnings,
    errors,
    command: params.command,
    exitCode: params.outcome.exitCode,
    signal: params.outcome.signal,
    timedOut: params.outcome.timedOut
  };
}

async function probeVersionViaCli(
  root: string,
  executable: string,
  script: string,
  options: RenpySdkOperationOptions
): Promise<string> {
  const spawnFn = options.spawnFn ?? defaultSpawnFn;
  const env = buildChildEnv(options.env ?? process.env);

  // Check first that --version is declared, so an unsupported flag cannot
  // accidentally start a game with no project.
  const help = await runProcess({
    executable,
    args: ['-B', script, '--help'],
    cwd: root,
    env,
    spawnFn,
    timeoutMs: VERSION_HELP_TIMEOUT_MS,
    stdoutLimit: MAX_VERSION_STREAM_BYTES,
    stderrLimit: MAX_VERSION_STREAM_BYTES,
    windowsHide: true
  });
  const helpText = `${help.stdout}\n${help.stderr}`;
  if (help.spawnError || help.timedOut || !helpText.includes('--version')) {
    throw new RenpySdkError(
      '无法验证 Ren\'Py SDK 版本：缺少 renpy/version.py 或 renpy/__init__.py 版本信息，且 SDK CLI 未声明 --version。'
    );
  }

  const probe = await runProcess({
    executable,
    args: ['-B', script, '--version'],
    cwd: root,
    env,
    spawnFn,
    timeoutMs: VERSION_PROBE_TIMEOUT_MS,
    stdoutLimit: MAX_VERSION_STREAM_BYTES,
    stderrLimit: MAX_VERSION_STREAM_BYTES,
    windowsHide: true
  });
  const text = `${probe.stdout}\n${probe.stderr}`;
  if (probe.spawnError || probe.timedOut || probe.exitCode !== 0) {
    throw new RenpySdkError(
      `无法验证 Ren'Py SDK 版本：--version 探测失败${probe.spawnError ? `（${probe.spawnError}）` : ''}。`
    );
  }
  const preferred = /Ren'Py\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i.exec(text);
  const parsed = normalizeEngineVersion(preferred ? preferred[1] : text);
  if (!parsed) {
    throw new RenpySdkError('无法验证 Ren\'Py SDK 版本：--version 未返回可识别的版本号。');
  }
  return parsed.version;
}

/**
 * Read-only SDK detection for an exact caller-chosen directory. No user
 * profile/config directories are searched and nothing is installed.
 */
export async function detectRenpySdk(
  root: string,
  options: RenpySdkOperationOptions = {}
): Promise<RenpySdk> {
  const resolvedRoot = requirePathString(root, 'SDK 目录');
  const missing: string[] = [];
  if (!isDirectory(resolvedRoot)) {
    throw new RenpySdkError(`Ren'Py SDK 目录不存在：${resolvedRoot}`, ['SDK 目录']);
  }
  if (!isFile(path.join(resolvedRoot, 'renpy.py'))) missing.push('renpy.py');
  if (!isDirectory(path.join(resolvedRoot, 'launcher', 'game'))) missing.push('launcher/game');
  if (!isDirectory(path.join(resolvedRoot, 'gui', 'game'))) missing.push('gui/game');

  const python = findSdkPython(resolvedRoot);
  if (!python) missing.push('lib/py3-windows-*/python.exe');

  if (missing.length > 0) {
    throw new RenpySdkError(
      `未找到完整的 Ren'Py Windows SDK：${resolvedRoot} 缺少 ${missing.join('、')}。请选择官方解压后的 SDK 目录，不会自动下载或安装。`,
      missing
    );
  }

  const script = path.join(resolvedRoot, 'renpy.py');
  const metadataVersion = readVersionMetadata(resolvedRoot);
  let version: string;
  if (metadataVersion) {
    version = metadataVersion;
  } else {
    version = await probeVersionViaCli(resolvedRoot, python!.executable, script, options);
  }
  const parsed = normalizeEngineVersion(version);
  if (!parsed || parsed.major < 8) {
    throw new RenpySdkError(
      `Ren'Py SDK 版本 ${version} 不受支持：需要 Windows SDK 自带的 Python 3 运行时（Ren'Py 8.x 或更高）。`
    );
  }

  return {
    root: resolvedRoot,
    version: parsed.version,
    executable: path.resolve(python!.executable),
    script: path.resolve(script),
    launcherDir: path.join(resolvedRoot, 'launcher'),
    guiDir: path.join(resolvedRoot, 'gui'),
    pythonRuntime: python!.runtime
  };
}

/** An empty override follows the SDK shipped with this installation. */
export async function resolveRenpySdk(override: string, bundledDirectory: string): Promise<RenpySdk> {
  const customDirectory = override.trim();
  if (customDirectory) return detectRenpySdk(customDirectory);
  try {
    return await detectRenpySdk(bundledDirectory);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RenpySdkError(`内置 Ren’Py SDK 不可用。请保留软件的完整目录，或在游戏引擎设置中选择本机 SDK。${detail}`);
  }
}

/** Create the official GUI template in a fresh staging project. */
export async function generateRenpyTemplate(
  sdk: RenpySdk,
  projectDir: string,
  logDir: string,
  options: RenpySdkOperationOptions = {}
): Promise<RenpyCommandReport> {
  const kind = 'generate_gui';
  try {
    const trusted = trustedSdk(sdk);
    const logPathDir = resolveLogDir(trusted, logDir);
    if (!isDirectory(path.join(trusted.launcherDir, 'game'))) {
      throw new RenpySdkError(`SDK 缺少 launcher/game，无法生成官方 GUI：${trusted.launcherDir}`);
    }
    const project = resolveProjectDir(projectDir, false);
    assertOutsideSdk(trusted, project, '暂存项目目录');
    const gameDir = path.join(project, 'game');
    if (!isDirectory(gameDir)) {
      try {
        fs.mkdirSync(gameDir, { recursive: true });
      } catch {
        throw new RenpySdkError(`无法创建暂存项目的 game 目录：${gameDir}`);
      }
    }
    if (!isDirectory(gameDir)) {
      throw new RenpySdkError(`暂存项目的 game 路径不是目录：${gameDir}`);
    }

    const help = await probeHelp(trusted, [trusted.launcherDir, 'generate_gui'], ['--start'], 'generate_gui', options);
    if (!help.ok) {
      return helpFailure(kind, logPathDir, trusted, help.detail, help, options);
    }

    const actualArgs = [trusted.launcherDir, 'generate_gui', project, '--start'];
    const warnings: string[] = [];
    if (help.language) {
      actualArgs.push('--language', 'simplified_chinese');
    } else {
      warnings.push('SDK 的 generate_gui --help 未声明 --language，已使用 SDK 默认模板语言。');
    }

    const fullArgs = ['-B', trusted.script, ...actualArgs];
    const outcome = await runProcess({
      executable: trusted.executable,
      args: fullArgs,
      cwd: trusted.root,
      env: buildChildEnv(options.env ?? process.env),
      spawnFn: options.spawnFn ?? defaultSpawnFn,
      timeoutMs: options.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS,
      stdoutLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      stderrLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      windowsHide: true
    });

    const post: PostValidation = { warnings };
    if (!outcome.spawnError && !outcome.timedOut && !outcome.signal && outcome.exitCode === 0) {
      const missingFiles = REQUIRED_GENERATED_FILES
        .map(name => ({ name, file: path.join(gameDir, name) }))
        .filter(item => !isFile(item.file) || fileSize(item.file) <= 0)
        .map(item => `game/${item.name}`);
      if (missingFiles.length > 0) {
        post.ok = false;
        post.errors = [`官方模板未生成有效文件：${missingFiles.join('、')}`];
        post.detail = `生成后校验失败：缺少或为空 ${missingFiles.join('、')}。`;
      } else {
        post.detail = '已校验 options.rpy、gui.rpy、screens.rpy。';
      }
    }

    return finalizeCommand({
      kind,
      trusted,
      logDir: logPathDir,
      help,
      outcome,
      command: [trusted.executable, ...fullArgs],
      post,
      successDetail: '官方 GUI 模板生成完成（退出码 0）。',
      explicitErrorsFail: false
    });
  } catch (error) {
    return operationFailure(kind, logDir, error, sdk);
  }
}

/** Generate the standard button, slider and scrollbar images omitted by generate_gui. */
export async function generateRenpyGuiImages(
  sdk: RenpySdk,
  projectDir: string,
  logDir: string,
  options: RenpySdkOperationOptions = {}
): Promise<RenpyCommandReport> {
  const kind = 'gui_images';
  try {
    const trusted = trustedSdk(sdk);
    const project = resolveProjectDir(projectDir);
    assertOutsideSdk(trusted, project, '项目目录');
    const destination = resolveLogDir(trusted, logDir);
    // gui_images does not parse --help. The game command registry is listed by run --help.
    const help = await probeHelp(trusted, [project, 'run'], [kind], kind, options);
    if (!help.ok) return helpFailure(kind, destination, trusted, help.detail, help, options);
    const args = ['-B', trusted.script, project, kind];
    const outcome = await runProcess({
      executable: trusted.executable, args, cwd: trusted.root,
      env: buildChildEnv(options.env ?? process.env), spawnFn: options.spawnFn ?? defaultSpawnFn,
      timeoutMs: options.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS,
      stdoutLimit: MAX_STREAM_BYTES, stderrLimit: MAX_STREAM_BYTES, windowsHide: true
    });
    const required = ['button/idle_background.png', 'button/hover_background.png', 'slider/horizontal_idle_bar.png'];
    const missing = required.filter(file => fileSize(path.join(project, 'game', 'gui', file)) <= 0);
    return finalizeCommand({
      kind, trusted, logDir: destination, help, outcome, command: [trusted.executable, ...args],
      post: missing.length ? { ok: false, errors: [`GUI 图片缺失：${missing.join('、')}`] } : {},
      successDetail: '标准 GUI 图片生成完成。', explicitErrorsFail: true
    });
  } catch (error) {
    return operationFailure(kind, logDir, error, sdk);
  }
}

/** Lint a project and fail closed unless --error-code is supported. */
export async function lintRenpyProject(
  sdk: RenpySdk,
  projectDir: string,
  logDir: string,
  options: RenpySdkOperationOptions = {}
): Promise<RenpyCommandReport> {
  const kind = 'lint';
  try {
    const trusted = trustedSdk(sdk);
    const resolvedLogDir = resolveLogDir(trusted, logDir);
    const project = resolveProjectDir(projectDir, true);
    assertOutsideSdk(trusted, project, '项目目录');

    const help = await probeHelp(trusted, [project, 'lint'], ['--error-code'], 'lint', options);
    if (!help.ok) {
      return helpFailure(kind, resolvedLogDir, trusted, help.detail, help, options);
    }

    const actualArgs = [project, 'lint', '--error-code'];
    const fullArgs = ['-B', trusted.script, ...actualArgs];
    const outcome = await runProcess({
      executable: trusted.executable,
      args: fullArgs,
      cwd: trusted.root,
      env: buildChildEnv(options.env ?? process.env),
      spawnFn: options.spawnFn ?? defaultSpawnFn,
      timeoutMs: options.timeoutMs ?? DEFAULT_LINT_TIMEOUT_MS,
      stdoutLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      stderrLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      windowsHide: true
    });

    const combined = `${outcome.stdout}\n${outcome.stderr}`;
    const post: PostValidation = {};
    if (outcome.exitCode !== 0 && extractErrors(combined).length === 0) {
      // Older lint builds can print file:line diagnostics without an explicit
      // "error:" prefix. With a nonzero exit these must not be lost as
      // warnings or reported as a clean lint run.
      const unlabeled = extractWarnings(combined, true);
      if (unlabeled.length > 0) post.errors = unlabeled;
    }

    return finalizeCommand({
      kind,
      trusted,
      logDir: resolvedLogDir,
      help,
      outcome,
      command: [trusted.executable, ...fullArgs],
      post,
      successDetail: 'Lint 通过（退出码 0）。',
      // Ren'Py --error-code exits nonzero on errors. An explicit "error:"
      // line with exit 0 is contradictory, so never claim zero errors.
      explicitErrorsFail: true
    });
  } catch (error) {
    return operationFailure(kind, logDir, error, sdk);
  }
}

/** Build a Windows distribution and require a generated *win.zip. */
export async function buildRenpyWindows(
  sdk: RenpySdk,
  projectDir: string,
  destination: string,
  logDir: string,
  options: RenpySdkOperationOptions = {}
): Promise<RenpyCommandReport> {
  const kind = 'distribute_win';
  try {
    const trusted = trustedSdk(sdk);
    const resolvedLogDir = resolveLogDir(trusted, logDir);
    const project = resolveProjectDir(projectDir, true);
    assertOutsideSdk(trusted, project, '项目目录');
    const destInput = requirePathString(destination, '发行目标目录');
    assertOutsideSdk(trusted, destInput, '发行目标目录');
    const dest = ensureDestinationDir(destInput);

    const packageSource = verifyWindowsPackageSource(trusted.root);
    if (!packageSource.ok) {
      return failureReport({
        kind,
        logDir: resolvedLogDir,
        detail: packageSource.detail,
        cwd: trusted.root,
        command: [],
        allowWrite: true
      });
    }

    const help = await probeHelp(
      trusted,
      [trusted.launcherDir, 'distribute'],
      ['--destination', '--package'],
      'distribute',
      options
    );
    if (!help.ok) {
      return helpFailure(kind, resolvedLogDir, trusted, help.detail, help, options);
    }
    if (!packageSource.verified && !/\bwin\b/i.test(help.text)) {
      return failureReport({
        kind,
        logDir: resolvedLogDir,
        detail: '无法从 SDK 构建源码或 distribute --help 验证 Windows 包名 win，已停止发行构建。',
        cwd: trusted.root,
        helpText: help.text,
        helpSummary: help.detail,
        command: help.command,
        warnings: [],
        allowWrite: true
      });
    }

    const before = snapshotWinZips(dest);
    const startedAt = startTimeMs();
    const actualArgs = [trusted.launcherDir, 'distribute', project, '--destination', dest, '--package', 'win'];
    const fullArgs = ['-B', trusted.script, ...actualArgs];
    const outcome = await runProcess({
      executable: trusted.executable,
      args: fullArgs,
      cwd: trusted.root,
      env: buildChildEnv(options.env ?? process.env),
      spawnFn: options.spawnFn ?? defaultSpawnFn,
      timeoutMs: options.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS,
      stdoutLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      stderrLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
      windowsHide: true
    });

    const post: PostValidation = {};
    if (!outcome.spawnError && !outcome.timedOut && !outcome.signal && outcome.exitCode === 0) {
      const zip = newWindowsZip(dest, before, startedAt);
      if (!zip) {
        post.ok = false;
        post.errors = ['未在发行目标目录找到新生成的 Windows zip（*win.zip）。'];
        post.detail = '构建后校验失败：没有生成 Windows 发行包。';
      } else {
        post.detail = `已生成 Windows 发行包：${path.basename(zip)}。${packageSource.detail}`;
      }
    }

    return finalizeCommand({
      kind,
      trusted,
      logDir: resolvedLogDir,
      help,
      outcome,
      command: [trusted.executable, ...fullArgs],
      post,
      successDetail: 'Windows 发行构建完成（退出码 0）。',
      explicitErrorsFail: false
    });
  } catch (error) {
    return operationFailure(kind, logDir, error, sdk);
  }
}

/** Launch a game in a visible process window and report its exit state. */
export async function launchRenpyGame(
  sdk: RenpySdk,
  projectDir: string,
  logDir: string,
  onExit: (report: RenpyCommandReport) => void,
  options: RenpySdkOperationOptions = {}
): Promise<RenpyCommandReport> {
  const kind = 'run';
  let report: RenpyCommandReport;
  try {
    const trusted = trustedSdk(sdk);
    const resolvedLogDir = resolveLogDir(trusted, logDir);
    const project = resolveProjectDir(projectDir, true);
    assertOutsideSdk(trusted, project, '项目目录');

    const help = await probeHelp(trusted, [project, 'run'], [], 'run', options);
    if (!help.ok) {
      report = helpFailure(kind, resolvedLogDir, trusted, help.detail, help, options);
    } else {
      const actualArgs = [project, 'run'];
      const fullArgs = ['-B', trusted.script, ...actualArgs];
      const env = buildChildEnv(options.env ?? process.env);
      if (options.skipMainMenu) env.RENPY_SKIP_MAIN_MENU = '1';
      if (options.embedHost) {
        env.INKSCENE_HOST = options.embedHost.handle;
        env.INKSCENE_HOST_PID = String(options.embedHost.pid);
        env.SDL_VIDEO_WINDOW_POS = '-16000,-16000';
      }
      const outcome = await runProcess({
        executable: trusted.executable,
        args: fullArgs,
        cwd: trusted.root,
        env,
        spawnFn: options.spawnFn ?? defaultSpawnFn,
        // Preview launches are not killed by default; a caller-supplied
        // timeout still only targets this single owned child.
        timeoutMs: options.launchTimeoutMs ?? 0,
        onStarted: options.onStarted,
        stdoutLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
        stderrLimit: options.maxStreamBytes ?? MAX_STREAM_BYTES,
        windowsHide: !!options.embedHost || options.keepRunningAfterParentExit === true,
        detached: options.keepRunningAfterParentExit
      });
      report = finalizeCommand({
        kind,
        trusted,
        logDir: resolvedLogDir,
        help,
        outcome,
        command: [trusted.executable, ...fullArgs],
        successDetail: '游戏进程已正常退出（退出码 0）。',
        explicitErrorsFail: false
      });
    }
  } catch (error) {
    report = operationFailure(kind, logDir, error, sdk);
  }

  // The callback is guaranteed exactly once, including spawn errors, fast
  // exits and validation failures. A callback exception must not turn the
  // exit report into an unhandled rejection.
  try {
    if (typeof onExit === 'function') onExit(report);
  } catch {
    // UI callback failures are isolated from the process result.
  }
  return report;
}

function operationFailure(
  kind: string,
  logDir: string,
  error: unknown,
  sdk: RenpySdk | undefined
  ): RenpyCommandReport {
  const detail = error instanceof RenpySdkError
    ? error.message
    : `Ren'Py SDK 操作失败：${error instanceof Error ? error.message : String(error)}`;
  let allowWrite = true;
  if (sdk && typeof sdk.root === 'string' && sdk.root.trim() && typeof logDir === 'string' && logDir.trim()) {
    try {
      allowWrite = !isInside(path.resolve(sdk.root), path.resolve(logDir));
    } catch {
      allowWrite = false;
    }
  } else {
    allowWrite = false;
  }
  return failureReport({
    kind,
    logDir,
    detail,
    warnings: [],
    cwd: sdk?.root ?? '',
    command: [],
    allowWrite
  });
}
