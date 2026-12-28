import { afterAll, describe, expect, it, vi } from 'vitest';
import { approvedBaseProject, testCutout } from '../helpers/visual-fixture';
import { assetSourceFingerprint, type PortraitCutout, type PortraitCutoutTarget } from '../../src/shared/portrait-cutout';
import { acquireLock, cancelAll, isBusy, newAbortController, releaseLock } from '../../src/main/request-ctrl';
import type { PortraitMattingProcessor } from '../../src/main/portrait-matting';
import type { Project } from '../../src/shared/schema';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn(() => ''), once: vi.fn() },
  dialog: {},
  safeStorage: { isEncryptionAvailable: () => false }
}));

import { registerIpcHandlers } from '../../src/main/ipc-handlers';

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const previousDevUrl = process.env.VITE_DEV_SERVER_URL;
process.env.VITE_DEV_SERVER_URL = 'http://localhost:5173';

afterAll(() => {
  if (previousDevUrl === undefined) delete process.env.VITE_DEV_SERVER_URL;
  else process.env.VITE_DEV_SERVER_URL = previousDevUrl;
});

function event() {
  const frame = { url: 'http://localhost:5173/index.html' };
  return { senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false, send: vi.fn() } };
}

function harness(matting: PortraitMattingProcessor) {
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (channel: string, fn: Handler) => { handlers.set(channel, fn); } };
  registerIpcHandlers(ipc as never, matting);
  return {
    call: async (channel: string, project: Project, target: PortraitCutoutTarget) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`missing handler ${channel}`);
      return handler(event(), project, target) as Promise<{ ok: boolean; error?: string; data?: unknown }>;
    }
  };
}

function targetOf(project: Project): PortraitCutoutTarget {
  const base = project.characters[0].basePortrait!;
  return {
    characterId: 'char-a',
    kind: 'base',
    slot: null,
    sourceFingerprint: assetSourceFingerprint(base.dataUrl)
  };
}

function optimizationHarness(processCutout: () => Promise<PortraitCutout>) {
  const matting: PortraitMattingProcessor = {
    ensureAvailable: vi.fn(async () => {}),
    process: vi.fn(processCutout)
  };
  return { matting, ...harness(matting) };
}

describe('manual portrait optimization runs independently of generation jobs', () => {
  it('processes an approved portrait locally while the image generation busy lock is held', async () => {
    const project = approvedBaseProject();
    const target = targetOf(project);
    const { matting, call } = optimizationHarness(async () => testCutout(project.characters[0].basePortrait!.dataUrl));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const lock = acquireLock();
    expect(lock).not.toBeNull();
    try {
      const result = await call('optimizePortrait', project, target);
      expect(result.ok).toBe(true);
      expect(matting.process).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      // The local display operation neither waits for nor clears the provider busy lock.
      expect(isBusy()).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      releaseLock(lock!);
      cancelAll();
    }
  });

  it('allows only one manual optimization at a time without taking the generation lock', async () => {
    const project = approvedBaseProject();
    const target = targetOf(project);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started = false;
    const { matting, call } = optimizationHarness(async () => {
      started = true;
      await gate;
      return testCutout(project.characters[0].basePortrait!.dataUrl);
    });
    try {
      const first = call('optimizePortrait', project, target);
      await vi.waitFor(() => expect(started).toBe(true));
      const second = await call('optimizePortrait', project, target);
      expect(second.ok).toBe(false);
      expect(second.error).toMatch(/正在本地优化/);
      expect(matting.process).toHaveBeenCalledTimes(1);
      release();
      await expect(first).resolves.toMatchObject({ ok: true });
    } finally {
      release();
      cancelAll();
    }
  });

  it('cancels only the manual optimization and leaves an in-flight generation request alone', async () => {
    const project = approvedBaseProject();
    const target = targetOf(project);
    const generation = newAbortController();
    let generationAborted = false;
    generation.signal.addEventListener('abort', () => { generationAborted = true; }, { once: true });
    const lock = acquireLock();
    expect(lock).not.toBeNull();
    const handlers = new Map<string, Handler>();
    const ipc = { handle: (channel: string, fn: Handler) => { handlers.set(channel, fn); } };
    const matting: PortraitMattingProcessor = {
      ensureAvailable: vi.fn(async () => {}),
      process: vi.fn((_input, signal) => new Promise<PortraitCutout>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('请求已取消')), { once: true });
      }))
    };
    registerIpcHandlers(ipc as never, matting);
    const invoke = (channel: string, ...args: unknown[]) =>
      (handlers.get(channel)!(event(), ...args) as Promise<{ ok: boolean; error?: string }>);
    try {
      const pending = invoke('optimizePortrait', project, target);
      await vi.waitFor(() => expect(matting.process).toHaveBeenCalledTimes(1));
      await expect(invoke('cancelPortraitOptimization')).resolves.toMatchObject({ ok: true });
      await expect(pending).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/取消/) });
      expect(generationAborted).toBe(false);
      expect(generation.signal.aborted).toBe(false);
      expect(isBusy()).toBe(true);
    } finally {
      releaseLock(lock!);
      cancelAll();
    }
  });

  it('rejects a result resolving after cancellation and leaves the source asset unchanged', async () => {
    const project = approvedBaseProject();
    const target = targetOf(project);
    const originalDataUrl = project.characters[0].basePortrait!.dataUrl;
    const originalCutout = project.characters[0].basePortrait!.cutout;
    const generation = newAbortController();
    let release!: (cutout: PortraitCutout) => void;
    const gate = new Promise<PortraitCutout>(resolve => { release = resolve; });
    // Fake processor deliberately ignores the abort signal and still resolves a valid cutout.
    const { matting, call } = optimizationHarness(() => gate);
    try {
      const pending = call('optimizePortrait', project, target);
      await vi.waitFor(() => expect(matting.process).toHaveBeenCalledTimes(1));
      await expect(call('cancelPortraitOptimization', project, target)).resolves.toMatchObject({ ok: true });
      release(testCutout(originalDataUrl));
      await expect(pending).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/取消/) });
      expect(generation.signal.aborted).toBe(false);
      expect(project.characters[0].basePortrait!.dataUrl).toBe(originalDataUrl);
      expect(project.characters[0].basePortrait!.cutout).toEqual(originalCutout);
    } finally {
      release(testCutout(originalDataUrl));
      cancelAll();
    }
  });
});
