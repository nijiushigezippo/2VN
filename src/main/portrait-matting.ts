import fs from 'node:fs';
import path from 'node:path';
import { spawn, type SpawnOptions, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  CutoutGeometrySchema,
  PORTRAIT_CUTOUT_ALGORITHM_VERSION,
  PORTRAIT_CUTOUT_MAX_BYTES,
  PORTRAIT_CUTOUT_MODEL,
  PORTRAIT_CUTOUT_MODEL_FILE,
  PORTRAIT_CUTOUT_MODEL_FILE_LEGACY,
  PORTRAIT_CUTOUT_TIMEOUT_MS,
  assetSourceFingerprint,
  sanitizePortraitCutout,
  type CutoutGeometry,
  type PortraitCutout
} from '../shared/portrait-cutout';
import { isValidDataImageUrl } from '../shared/url-utils';
import { MULTIPLE_PORTRAITS_MESSAGE } from '../shared/portrait-layout';

const MAX_STDIN_BYTES = 50 * 1024 * 1024;
const MAX_STDOUT_BYTES = 48 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const CACHE_LIMIT = 16;
const PARENT_SEARCH_DEPTH = 8;

export interface PortraitMattingRuntime {
  python: string;
  worker: string;
  model: string;
  runtimeRoot: string;
}

export interface PortraitMattingInput {
  sourceDataUrl: string;
  guideGeometry?: CutoutGeometry;
}

export interface PortraitMattingProcessor {
  /** Must be called before any paid image request for base/expression/pose. */
  ensureAvailable(signal?: AbortSignal): Promise<void>;
  process(input: PortraitMattingInput, signal: AbortSignal): Promise<PortraitCutout>;
}

export interface PortraitMattingRunnerOptions {
  env?: NodeJS.ProcessEnv;
  appPath?: string;
  resourcesPath?: string;
  cwd?: string;
  timeoutMs?: number;
  cacheLimit?: number;
  runtime?: PortraitMattingRuntime;
  validateCutout?: (dataUrl: string) => boolean;
  /** Test seam only; production uses child_process.spawn. */
  spawnFn?: (command: string, args: string[], options: SpawnOptions) => ChildProcessWithoutNullStreams;
}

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

function parentChain(start: string): string[] {
  const dirs: string[] = [];
  let current = path.resolve(start);
  for (let depth = 0; depth < PARENT_SEARCH_DEPTH; depth++) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function mergeRoots(paths: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const value of paths) {
    if (!value) continue;
    for (const dir of parentChain(value)) {
      const resolved = path.resolve(dir);
      if (!seen.has(resolved)) { seen.add(resolved); roots.push(resolved); }
    }
  }
  return roots;
}

/**
 * Test-only overrides are honored solely when the Electron test profile is
 * active. A user project cannot inject executable paths through its JSON.
 */
function testOverrides(env: NodeJS.ProcessEnv): Partial<PortraitMattingRuntime> | null {
  if (!env.INKSCENE_TEST_USER_DATA) return null;
  const python = env.INKSCENE_TEST_MATTING_PYTHON;
  const worker = env.INKSCENE_TEST_MATTING_WORKER;
  const model = env.INKSCENE_TEST_MATTING_MODEL;
  if (!python || !worker || !model) return null;
  return {
    python: path.resolve(python),
    worker: path.resolve(worker),
    model: path.resolve(model),
    runtimeRoot: path.dirname(path.resolve(python))
  };
}

export class PortraitMattingUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortraitMattingUnavailableError';
  }
}

export class PortraitMattingRunner implements PortraitMattingProcessor {
  private readonly env: NodeJS.ProcessEnv;
  private readonly appPath: string;
  private readonly resourcesPath: string | null;
  private readonly cwd: string;
  private readonly timeoutMs: number;
  private readonly cacheLimit: number;
  private readonly explicitRuntime: PortraitMattingRuntime | null;
  private readonly validateCutout: PortraitMattingRunnerOptions['validateCutout'];
  private readonly spawnFn: (command: string, args: string[], options: SpawnOptions) => ChildProcessWithoutNullStreams;
  private resolvedRuntime: PortraitMattingRuntime | null = null;
  private readonly cache = new Map<string, PortraitCutout>();
  /** CPU workers are serialized so automatic generation and manual optimization never overlap. */
  private workerTail: Promise<void> = Promise.resolve();

  constructor(options: PortraitMattingRunnerOptions = {}) {
    this.env = options.env ?? process.env;
    this.appPath = options.appPath ?? (this.env.INKSCENE_TEST_USER_DATA ? this.env.INKSCENE_TEST_USER_DATA : process.cwd());
    this.resourcesPath = options.resourcesPath ?? null;
    this.cwd = options.cwd ?? process.cwd();
    this.timeoutMs = options.timeoutMs ?? PORTRAIT_CUTOUT_TIMEOUT_MS;
    this.cacheLimit = Math.max(1, options.cacheLimit ?? CACHE_LIMIT);
    this.explicitRuntime = options.runtime ?? null;
    this.validateCutout = options.validateCutout;
    this.spawnFn = options.spawnFn ?? ((command, args, opts) =>
      spawn(command, args, opts) as ChildProcessWithoutNullStreams);
  }

  /** Model existence is checked before any paid image provider call. */
  ensureAvailable(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error('请求已取消'));
    let runtime: PortraitMattingRuntime;
    try {
      runtime = this.resolveRuntime();
    } catch (error) {
      return Promise.reject(error);
    }
    if (!isFile(runtime.model)) {
      return Promise.reject(new PortraitMattingUnavailableError(
        '本地抠像模型尚未准备。请先运行项目根目录的“准备本地抠像.cmd”下载并校验模型，完成后重试；图片生成不会自动下载模型。'
      ));
    }
    try {
      if (fs.statSync(runtime.model).size < 1024 * 1024) {
        return Promise.reject(new PortraitMattingUnavailableError(
          '本地抠像模型文件不完整。请重新运行“准备本地抠像.cmd”修复模型，完成后重试。'
        ));
      }
    } catch (error) {
      if (error instanceof PortraitMattingUnavailableError) return Promise.reject(error);
      return Promise.reject(new PortraitMattingUnavailableError(
        '无法读取本地抠像模型。请重新运行“准备本地抠像.cmd”修复运行环境。'
      ));
    }
    return Promise.resolve();
  }

  async process(input: PortraitMattingInput, signal: AbortSignal): Promise<PortraitCutout> {
    if (signal.aborted) throw new Error('请求已取消');
    if (!isValidDataImageUrl(input.sourceDataUrl, PORTRAIT_CUTOUT_MAX_BYTES)) {
      throw new Error('待抠像的原始图片数据无效。');
    }
    await this.ensureAvailable(signal);
    if (signal.aborted) throw new Error('请求已取消');
    const geometry = input.guideGeometry ? CutoutGeometrySchema.parse(input.guideGeometry) : undefined;
    const cacheKey = [
      PORTRAIT_CUTOUT_ALGORITHM_VERSION,
      assetSourceFingerprint(input.sourceDataUrl),
      geometry ? JSON.stringify(geometry) : 'base'
    ].join('|');
    const cached = this.cache.get(cacheKey);
    if (cached) return { ...cached, geometry: { ...cached.geometry } };

    const runtime = this.resolveRuntime();
    const request = JSON.stringify({
      imageDataUrl: input.sourceDataUrl,
      ...(geometry ? { guideGeometry: geometry } : {})
    });
    if (Buffer.byteLength(request, 'utf-8') > MAX_STDIN_BYTES) {
      throw new Error('待抠像图片超过本地服务大小限制。');
    }

    const cutout = await this.runSerialized(signal, async () => {
      // A request that waited in the CPU queue may now be served from cache.
      const cachedDuringWait = this.cache.get(cacheKey);
      if (cachedDuringWait) return cachedDuringWait;
      const result = await this.runWorker(runtime, request, signal);
      const safe = sanitizePortraitCutout(input.sourceDataUrl, {
        ...result,
        sourceFingerprint: assetSourceFingerprint(input.sourceDataUrl),
        algorithmVersion: PORTRAIT_CUTOUT_ALGORITHM_VERSION,
        model: PORTRAIT_CUTOUT_MODEL
      });
      if (!safe) throw new Error('本地抠像结果无效，已保留原图。');
      if (this.validateCutout && !this.validateCutout(safe.dataUrl)) throw new Error(MULTIPLE_PORTRAITS_MESSAGE);
      this.remember(cacheKey, safe);
      return safe;
    });
    return { ...cutout, geometry: { ...cutout.geometry } };
  }

  private async runSerialized<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw new Error('请求已取消');
    const previous = this.workerTail;
    let release!: () => void;
    this.workerTail = new Promise<void>(resolve => { release = resolve; });
    let removeAbortListener = () => {};
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = () => reject(new Error('请求已取消'));
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener('abort', onAbort);
    });
    try {
      await Promise.race([previous, aborted]);
    } catch (error) {
      // Reject the queued caller now, but keep later requests behind the running
      // worker until it finishes so CPU work never overlaps.
      previous.then(release, release);
      throw error;
    } finally {
      removeAbortListener();
    }
    if (signal.aborted) {
      release();
      throw new Error('请求已取消');
    }
    try {
      return await task();
    } finally {
      release();
    }
  }

  private remember(key: string, cutout: PortraitCutout): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, cutout);
    while (this.cache.size > this.cacheLimit) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private resolveRuntime(): PortraitMattingRuntime {
    if (this.resolvedRuntime) return this.resolvedRuntime;
    if (this.explicitRuntime) {
      this.resolvedRuntime = this.explicitRuntime;
      return this.resolvedRuntime;
    }
    const overridden = testOverrides(this.env);
    if (overridden?.python && overridden.worker && overridden.model && overridden.runtimeRoot) {
      this.resolvedRuntime = overridden as PortraitMattingRuntime;
      return this.resolvedRuntime;
    }

    const roots = mergeRoots([
      this.appPath,
      this.resourcesPath ?? undefined,
      this.cwd
    ]);
    const runtimeCandidates = roots.map(root => path.join(root, '.runtime', 'portrait-matting'));
    const runtimeRoot = runtimeCandidates.find(dir => isFile(path.join(dir, 'Scripts', 'python.exe')));
    const workerCandidates = [
      this.resourcesPath ? path.join(this.resourcesPath, 'portrait-matting', 'worker.py') : '',
      ...roots.map(root => path.join(root, 'scripts', 'portrait-matting', 'worker.py'))
    ].filter(Boolean);
    const worker = workerCandidates.find(isFile);
    const modelCandidates = runtimeRoot
      ? [
          path.join(runtimeRoot, 'models', PORTRAIT_CUTOUT_MODEL_FILE),
          path.join(runtimeRoot, 'models', PORTRAIT_CUTOUT_MODEL_FILE_LEGACY),
          path.join(runtimeRoot, 'models', 'models', 'birefnet-portrait', PORTRAIT_CUTOUT_MODEL_FILE),
          path.join(runtimeRoot, 'models', 'models', 'birefnet-portrait', PORTRAIT_CUTOUT_MODEL_FILE_LEGACY)
        ]
      : [];
    const model = modelCandidates.find(isFile) ?? modelCandidates[0] ?? '';

    if (!runtimeRoot || !worker) {
      throw new PortraitMattingUnavailableError(
        '本地抠像运行环境尚未准备。请先运行项目根目录的“准备本地抠像.cmd”，安装仅位于 .runtime/portrait-matting 的 CPU 运行环境，完成后重试。'
      );
    }
    if (!model) {
      throw new PortraitMattingUnavailableError(
        '本地抠像模型尚未准备。请先运行“准备本地抠像.cmd”，完成后重试；生成过程不会自动下载模型。'
      );
    }
    this.resolvedRuntime = {
      python: path.join(runtimeRoot, 'Scripts', 'python.exe'),
      worker,
      model,
      runtimeRoot
    };
    return this.resolvedRuntime;
  }

  private childEnv(): NodeJS.ProcessEnv {
    const allowed = [
      'PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP',
      'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMDATA', 'COMSPEC'
    ];
    const env: NodeJS.ProcessEnv = { PYTHONIOENCODING: 'utf-8', PYTHONNOUSERSITE: '1' };
    for (const key of allowed) if (this.env[key]) env[key] = this.env[key];
    return env;
  }

  private runWorker(
    runtime: PortraitMattingRuntime,
    request: string,
    signal: AbortSignal
  ): Promise<{ dataUrl: string; geometry: CutoutGeometry }> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error('请求已取消')); return; }
      let settled = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdout: Buffer[] = [];
      const stderrSnippets: string[] = [];
      let child: ChildProcessWithoutNullStreams | null = null;
      let timer: NodeJS.Timeout | null = null;

      const finish = (error: Error | null, value?: { dataUrl: string; geometry: CutoutGeometry }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (child && child.exitCode === null) {
          try { child.kill(); } catch { /* owned child only */ }
        }
        if (error) reject(error); else resolve(value!);
      };

      const onAbort = () => finish(new Error('请求已取消'));
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        child = this.spawnFn(runtime.python, [runtime.worker, '--model', runtime.model], {
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: this.childEnv()
        });
      } catch {
        finish(new Error('无法启动本地抠像进程，请检查“准备本地抠像.cmd”是否完成。'));
        return;
      }

      timer = setTimeout(() => {
        finish(new Error('本地抠像在 180 秒内未完成，已停止本次抠像；原图和已有立绘均已保留，请检查运行环境后重试。'));
      }, this.timeoutMs);
      timer.unref?.();

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          finish(new Error('本地抠像返回内容超过安全上限，已停止并保留原图。'));
          return;
        }
        stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrSnippets.join('').length < MAX_STDERR_BYTES && stderrBytes <= MAX_STDERR_BYTES) {
          stderrSnippets.push(chunk.toString('utf-8').slice(0, MAX_STDERR_BYTES));
        }
      });
      child.on('error', () => {
        finish(new Error('无法运行本地抠像进程，请运行“准备本地抠像.cmd”修复运行环境。'));
      });
      child.on('close', () => {
        if (settled) return;
        const output = Buffer.concat(stdout);
        if (output.length === 0) {
          finish(new Error('本地抠像未返回结果，请检查运行环境后重试；原图和已有立绘均已保留。'));
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(output.toString('utf-8'));
        } catch {
          finish(new Error('本地抠像返回了无法识别的结果，已保留原图。'));
          return;
        }
        if (!parsed || typeof parsed !== 'object') {
          finish(new Error('本地抠像返回了无法识别的结果，已保留原图。'));
          return;
        }
        const record = parsed as Record<string, unknown>;
        if (record.ok === false) {
          const detail = record.error && typeof record.error === 'object'
            ? (record.error as Record<string, unknown>).message
            : null;
          const message = typeof detail === 'string' && detail.trim()
            ? detail.trim().slice(0, 500)
            : '本地抠像失败，请检查运行环境后重试；原图和已有立绘均已保留。';
          finish(new Error(message));
          return;
        }
        if (record.ok !== true || typeof record.imageDataUrl !== 'string') {
          finish(new Error('本地抠像返回了无效结果，已保留原图。'));
          return;
        }
        const geometryResult = CutoutGeometrySchema.safeParse(record.geometry);
        if (!geometryResult.success) {
          finish(new Error('本地抠像返回的构图数据无效，已保留原图。'));
          return;
        }
        if (!isValidDataImageUrl(record.imageDataUrl, PORTRAIT_CUTOUT_MAX_BYTES)) {
          finish(new Error('本地抠像返回的透明图片无效，已保留原图。'));
          return;
        }
        if (!record.imageDataUrl.startsWith('data:image/png;base64,')) {
          finish(new Error('本地抠像返回的图片不是透明 PNG，已保留原图。'));
          return;
        }
        finish(null, { dataUrl: record.imageDataUrl, geometry: geometryResult.data });
      });

      try {
        child.stdin.on('error', () => { /* close handler gives the actionable error */ });
        child.stdin.end(request, 'utf-8');
      } catch {
        finish(new Error('无法向本地抠像进程发送图片，请检查运行环境。'));
      }
    });
  }
}

/** Production singleton helpers; IPC constructs one runner per app session. */
export function createPortraitMattingRunner(options: PortraitMattingRunnerOptions = {}): PortraitMattingRunner {
  return new PortraitMattingRunner(options);
}
