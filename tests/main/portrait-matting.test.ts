import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PortraitMattingRunner,
  PortraitMattingUnavailableError,
  type PortraitMattingRuntime
} from '../../src/main/portrait-matting';
import { PORTRAIT_CUTOUT_ALGORITHM_VERSION, PORTRAIT_CUTOUT_MODEL, assetSourceFingerprint } from '../../src/shared/portrait-cutout';
import { CUTOUT_PNG, PNG_A, PNG_B } from '../helpers/visual-fixture';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkscene-matting-'));
  tempDirs.push(dir);
  return dir;
}

function makeRuntime(): PortraitMattingRuntime {
  const root = tempDir();
  const python = path.join(root, 'Scripts', 'python.exe');
  const worker = path.join(root, 'worker.py');
  const model = path.join(root, 'models', 'birefnet-portrait.onnx');
  fs.mkdirSync(path.dirname(python), { recursive: true });
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(python, 'fixture');
  fs.writeFileSync(worker, '# fixture');
  fs.writeFileSync(model, Buffer.alloc(1024 * 1024 + 1));
  return { python, worker, model, runtimeRoot: root };
}

function cutoutResponse(sourceDataUrl: string, dataUrl = CUTOUT_PNG) {
  return {
    ok: true,
    imageDataUrl: dataUrl,
    geometry: {
      sourceWidth: 1,
      sourceHeight: 1,
      canvasWidth: 3,
      canvasHeight: 4,
      contentLeft: 0.1,
      contentTop: 0.05,
      contentWidth: 0.8,
      contentHeight: 0.9
    },
    sourceDataUrl
  };
}

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  exitCode: number | null = null;
  kill = vi.fn(() => {
    if (this.exitCode === null) this.exitCode = 0;
    return true;
  });
}

function completeChild(child: FakeChild, response: unknown) {
  child.stdout.write(typeof response === 'string' ? response : JSON.stringify(response));
  setImmediate(() => {
    child.exitCode = 0;
    child.emit('close');
  });
}

function respondingSpawn(response: unknown, onRequest?: (request: string) => void) {
  const children: FakeChild[] = [];
  const spawnFn = vi.fn(() => {
    const child = new FakeChild();
    children.push(child);
    child.stdin.on('data', (chunk: Buffer) => {
      onRequest?.(chunk.toString('utf-8'));
      setImmediate(() => {
        child.stdout.write(typeof response === 'string' ? response : JSON.stringify(response));
        child.exitCode = 0;
        child.emit('close');
      });
    });
    return child;
  });
  return { spawnFn: spawnFn as never, children, spawn: spawnFn };
}

describe('portrait matting runner availability and discovery', () => {
  it('reports an actionable Chinese setup error when no runtime exists', async () => {
    const empty = tempDir();
    const runner = new PortraitMattingRunner({ env: {}, appPath: empty, cwd: empty });
    await expect(runner.ensureAvailable()).rejects.toBeInstanceOf(PortraitMattingUnavailableError);
    await expect(runner.ensureAvailable()).rejects.toThrow(/准备本地抠像/);
  });

  it('requires the managed model file before generation', async () => {
    const runtime = makeRuntime();
    fs.rmSync(runtime.model);
    const runner = new PortraitMattingRunner({ runtime });
    await expect(runner.ensureAvailable()).rejects.toThrow(/模型/);
  });

  it('ignores test overrides unless the controlled test profile is active', async () => {
    const runtime = makeRuntime();
    const empty = tempDir();
    const runner = new PortraitMattingRunner({
      env: {
        INKSCENE_TEST_MATTING_PYTHON: runtime.python,
        INKSCENE_TEST_MATTING_WORKER: runtime.worker,
        INKSCENE_TEST_MATTING_MODEL: runtime.model
      },
      appPath: empty,
      cwd: empty
    });
    await expect(runner.ensureAvailable()).rejects.toThrow(/准备本地抠像/);

    const testRunner = new PortraitMattingRunner({
      env: {
        INKSCENE_TEST_USER_DATA: tempDir(),
        INKSCENE_TEST_MATTING_PYTHON: runtime.python,
        INKSCENE_TEST_MATTING_WORKER: runtime.worker,
        INKSCENE_TEST_MATTING_MODEL: runtime.model
      },
      appPath: empty,
      cwd: empty
    });
    await expect(testRunner.ensureAvailable()).resolves.toBeUndefined();
  });
});

describe('portrait matting runner process contract', () => {
  it('spawns the controlled CPU worker with a sanitized environment and validates output', async () => {
    const runtime = makeRuntime();
    const { spawnFn, spawn } = respondingSpawn(cutoutResponse(PNG_A));
    const runner = new PortraitMattingRunner({
      runtime,
      env: { U2NET_HOME: 'C:/user-home', REMBG_HOME: 'C:/user-home', PATH: 'C:/bin' },
      spawnFn
    });
    const cutout = await runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal);
    expect(cutout.dataUrl).toBe(CUTOUT_PNG);
    expect(cutout.sourceFingerprint).toBe(assetSourceFingerprint(PNG_A));
    expect(cutout.algorithmVersion).toBe(PORTRAIT_CUTOUT_ALGORITHM_VERSION);
    expect(cutout.model).toBe(PORTRAIT_CUTOUT_MODEL);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawn.mock.calls[0] as unknown as [string, string[], Record<string, unknown>];
    expect(command).toBe(runtime.python);
    expect(args).toEqual([runtime.worker, '--model', runtime.model]);
    expect(options.shell).toBe(false);
    expect(options.windowsHide).toBe(true);
    const env = options.env as Record<string, string>;
    expect(env.U2NET_HOME).toBeUndefined();
    expect(env.REMBG_HOME).toBeUndefined();
    expect(env.PYTHONNOUSERSITE).toBe('1');
  });

  it('passes base geometry to derived expressions and caches identical work', async () => {
    const runtime = makeRuntime();
    const requests: string[] = [];
    const { spawnFn, spawn } = respondingSpawn(cutoutResponse(PNG_A), request => requests.push(request));
    const runner = new PortraitMattingRunner({ runtime, spawnFn });
    const guide = {
      sourceWidth: 10, sourceHeight: 10, canvasWidth: 30, canvasHeight: 40,
      contentLeft: 0.1, contentTop: 0.05, contentWidth: 0.8, contentHeight: 0.9
    };
    await runner.process({ sourceDataUrl: PNG_A, guideGeometry: guide }, new AbortController().signal);
    await runner.process({ sourceDataUrl: PNG_A, guideGeometry: guide }, new AbortController().signal);
    await runner.process({ sourceDataUrl: PNG_B, guideGeometry: guide }, new AbortController().signal);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(requests[0]).guideGeometry).toMatchObject(guide);
    expect(JSON.parse(requests[1]).imageDataUrl).toBe(PNG_B);
  });

  it('kills only its owned child on cancellation and resolves promptly', async () => {
    const runtime = makeRuntime();
    const child = new FakeChild();
    const spawnFn = vi.fn(() => child);
    const runner = new PortraitMattingRunner({ runtime, spawnFn: spawnFn as never });
    const controller = new AbortController();
    const pending = runner.process({ sourceDataUrl: PNG_A }, controller.signal);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toThrow(/取消/);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(spawnFn).toHaveBeenCalledTimes(1);
  });

  it('never spawns for an already-aborted request or an invalid source image', async () => {
    const runtime = makeRuntime();
    const { spawnFn, spawn } = respondingSpawn(cutoutResponse(PNG_A));
    const runner = new PortraitMattingRunner({ runtime, spawnFn });
    const controller = new AbortController();
    controller.abort();
    await expect(runner.process({ sourceDataUrl: PNG_A }, controller.signal)).rejects.toThrow(/取消/);
    await expect(runner.process({ sourceDataUrl: 'data:text/plain;base64,AAAA' }, new AbortController().signal))
      .rejects.toThrow(/原始图片数据无效/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('times out and kills the owned child without touching other processes', async () => {
    const runtime = makeRuntime();
    const child = new FakeChild();
    const spawnFn = vi.fn(() => child);
    const runner = new PortraitMattingRunner({ runtime, spawnFn: spawnFn as never, timeoutMs: 25 });
    await expect(runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/秒内未完成/);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed, empty and non-PNG worker output', async () => {
    const runtime = makeRuntime();
    const malformed = new PortraitMattingRunner({ runtime, spawnFn: respondingSpawn('not json').spawnFn });
    await expect(malformed.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/无法识别/);

    const empty = new PortraitMattingRunner({ runtime, spawnFn: respondingSpawn('').spawnFn });
    await expect(empty.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/未返回结果/);

    const jpeg = new PortraitMattingRunner({
      runtime,
      spawnFn: respondingSpawn(cutoutResponse(PNG_A, 'data:image/jpeg;base64,AAAA')).spawnFn
    });
    await expect(jpeg.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/无效/);

    const badGeometry = respondingSpawn({ ok: true, imageDataUrl: CUTOUT_PNG, geometry: { canvasWidth: 0 } });
    const runner = new PortraitMattingRunner({ runtime, spawnFn: badGeometry.spawnFn });
    await expect(runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/构图数据无效/);
  });

  it('surfaces the worker error message without logging image data', async () => {
    const runtime = makeRuntime();
    const { spawnFn } = respondingSpawn({
      ok: false,
      error: { code: 'opaque_border', message: '抠像结果仍是不透明矩形，已拒绝采用。' }
    });
    const runner = new PortraitMattingRunner({ runtime, spawnFn });
    await expect(runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal))
      .rejects.toThrow(/不透明矩形/);
  });

  it('serializes CPU workers so manual and automatic requests never overlap', async () => {
    const runtime = makeRuntime();
    const children: FakeChild[] = [];
    const spawnFn = vi.fn(() => {
      const child = new FakeChild();
      children.push(child);
      return child;
    });
    const runner = new PortraitMattingRunner({ runtime, spawnFn: spawnFn as never });
    const first = runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(1));
    const second = runner.process({ sourceDataUrl: PNG_B }, new AbortController().signal);
    await new Promise(resolve => setImmediate(resolve));
    expect(spawnFn).toHaveBeenCalledTimes(1);

    completeChild(children[0], cutoutResponse(PNG_A));
    await expect(first).resolves.toMatchObject({ dataUrl: CUTOUT_PNG });
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(2));
    completeChild(children[1], cutoutResponse(PNG_B));
    await expect(second).resolves.toMatchObject({ dataUrl: CUTOUT_PNG });
  });

  it('cancelling a queued request rejects only that request and never kills the running worker', async () => {
    const runtime = makeRuntime();
    const children: FakeChild[] = [];
    const spawnFn = vi.fn(() => {
      const child = new FakeChild();
      children.push(child);
      return child;
    });
    const runner = new PortraitMattingRunner({ runtime, spawnFn: spawnFn as never });
    const first = runner.process({ sourceDataUrl: PNG_A }, new AbortController().signal);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(1));
    const queuedController = new AbortController();
    const queued = runner.process({ sourceDataUrl: PNG_B }, queuedController.signal);
    const queuedOutcome = queued.then(() => null, (error: Error) => error);
    await new Promise(resolve => setImmediate(resolve));
    queuedController.abort();
    const queuedError = await queuedOutcome;
    expect(queuedError).toBeInstanceOf(Error);
    expect((queuedError as Error).message).toMatch(/取消/);
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(spawnFn).toHaveBeenCalledTimes(1);

    completeChild(children[0], cutoutResponse(PNG_A));
    await expect(first).resolves.toMatchObject({ dataUrl: CUTOUT_PNG });
    expect(spawnFn).toHaveBeenCalledTimes(1);
  });

  it('cancelling the running worker lets an unrelated queued request continue', async () => {
    const runtime = makeRuntime();
    const children: FakeChild[] = [];
    const spawnFn = vi.fn(() => {
      const child = new FakeChild();
      children.push(child);
      return child;
    });
    const runner = new PortraitMattingRunner({ runtime, spawnFn: spawnFn as never });
    const runningController = new AbortController();
    const running = runner.process({ sourceDataUrl: PNG_A }, runningController.signal);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(1));
    const next = runner.process({ sourceDataUrl: PNG_B }, new AbortController().signal);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(1));

    runningController.abort();
    await expect(running).rejects.toThrow(/取消/);
    expect(children[0].kill).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(spawnFn).toHaveBeenCalledTimes(2));
    completeChild(children[1], cutoutResponse(PNG_B));
    await expect(next).resolves.toMatchObject({ dataUrl: CUTOUT_PNG });
  });
});
