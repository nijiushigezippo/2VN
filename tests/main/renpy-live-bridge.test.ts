import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveBridge, type LiveAssetState } from '../../src/main/renpy/live-bridge';
import type { LiveProgress, LiveStoryUnit } from '../../src/shared/live-reader-api';

const units: LiveStoryUnit[] = Array.from({ length: 3 }, (_, ordinal) => ({
  ordinal, chapterId: 'ch-1', paragraphId: `p-${ordinal}`, paragraphIndex: ordinal,
  segmentIndex: 0, sourceStart: ordinal * 8, sourceEnd: ordinal * 8 + 8, label: `unit${ordinal}`
}));
let bridge: LiveBridge | undefined;
afterEach(() => bridge?.close());

async function fixture(getAssets: (unit: LiveStoryUnit) => Promise<LiveAssetState> =
  async unit => ({ unit: unit.ordinal, revision: 1, speaker: null, background: null, portrait: null }),
  getRevision?: () => number) {
  const progress = vi.fn<(progress: LiveProgress) => void>();
  const command = vi.fn();
  const onWindow = vi.fn();
  bridge = new LiveBridge({
    projectId: '测试项目', sourceFingerprint: 'fixture-source', units, mode: 'visual',
    initialOrdinal: 0, initialFurthestOrdinal: 0, onProgress: progress,
    onWindow, onCommand: command, shouldExit: () => false,
    getStatus: () => ({ plan: 'draft', task: '', succeeded: 0, failed: 0, textAvailable: false, imagesAvailable: false }),
    getAssets, getRevision
  });
  const config = await bridge.listen();
  const headers = {
    Authorization: `Bearer ${config.token}`,
    'X-InkScene-Session': config.sessionId,
    'X-InkScene-Project': Buffer.from(config.projectId).toString('base64url'),
    'X-InkScene-Source': config.sourceFingerprint
  };
  const request = (endpoint: string, body?: unknown, override?: Record<string, string>) =>
    fetch(config.origin + '/v1/' + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...override, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  const send = (sequence: number, ordinal: number, kind = 'advance') => request('progress', {
    sequence, ordinal, kind, chapterId: 'ch-1', paragraphId: `p-${ordinal}`, segmentIndex: 0
  });
  return { progress, command, request, send, config, onWindow };
}

describe('live Ren’Py bridge', () => {
  it('delivers window controls once and keeps them separate from reading and generation commands', async () => {
    const { request, command, progress, onWindow } = await fixture();
    const controls = ['mounted', 'fullscreen', 'minimize', 'maximize', 'close-window'];
    for (const [index, kind] of controls.entries()) {
      const body = { sequence: index+1, kind };
      expect((await request('reader-event', body, { Authorization: 'wrong' })).status).toBe(401);
      expect((await request('reader-event', body)).status).toBe(200);
      expect((await request('reader-event', body)).status).toBe(200);
    }
    expect(onWindow.mock.calls).toEqual(controls.map(kind => [kind]));
    expect(progress).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it('notifies the authenticated reader of new assets without a position change, including missed updates', async () => {
    let revision = 1;
    const { request, progress } = await fixture(undefined, () => revision);
    expect((await request('changes/1', undefined, { Authorization: 'wrong' })).status).toBe(401);
    const waiting = request('changes/1');
    await new Promise(resolve => setTimeout(resolve, 40));
    revision++;
    bridge!.notifyAssetsChanged();
    expect(await (await waiting).json()).toMatchObject({ revision: 2 });
    expect(await (await request('changes/1')).json()).toMatchObject({ revision: 2 });
    expect(progress).not.toHaveBeenCalled();
  });
  it('keeps the current frame within the client budget and serves full diagnostics on demand', async () => {
    const candidates = Array.from({ length: 40 }, (_, i) => ({ id: String(i), sceneId: 'scene-1',
      result: 'unrevealed' as const, reason: '尚未揭露的场景说明'.repeat(30), reveal: false }));
    const { request, send } = await fixture(async unit => ({
      unit: unit.ordinal, revision: 1, speaker: null, segmentKind: 'narration', portrait: null,
      background: { id: `background-${unit.ordinal}`, kind: 'background', ownerId: 'scene-1',
        version: '1', firstParagraphIndex: 0, file: 'fixture.png', width: 1, height: 1, approvalMode: 'manual' },
      shotDiagnostic: { paragraphId: unit.paragraphId, focus: null, range: null, physicalScene: 'scene-1',
        narrativeLayer: 'current', sourceOffset: unit.sourceStart, shotId: null, endedShotId: null,
        action: 'keep', candidates, failedAssets: [], command: { background: 'background', portrait: null, cg: null } }
    }));
    const body = await (await request('assets')).text();
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(32768);
    expect(JSON.parse(body)).toMatchObject({ background: { id: 'background-0' },
      lookahead: [{ unit: 1 }, { unit: 2 }] });
    expect(JSON.parse(body)).not.toHaveProperty('shotDiagnostic');
    expect((await send(1, 1)).status).toBe(200);
    expect(await (await request('assets')).json()).toMatchObject({
      unit: 1, lookbehind: [{ unit: 0, background: { id: 'background-0' } }], lookahead: [{ unit: 2 }]
    });
    const detail = await (await request('assets/diagnostic')).json();
    expect(detail).toMatchObject({ unit: 1, shotDiagnostic: { candidates } });
  });

  it('keeps the current frame available while a future frame is still pending', async () => {
    const { request } = await fixture(async unit => {
      if (unit.ordinal !== 0) return new Promise<LiveAssetState>(() => {});
      return { unit: 0, revision: 1, speaker: null, segmentKind: 'narration', background: null, portrait: null };
    });
    expect(await (await request('assets')).json()).toMatchObject({ unit: 0, segmentKind: 'narration', lookahead: [] });
  });
  it('authenticates project, fingerprint, token and current session on every route', async () => {
    const { request, config } = await fixture();
    expect(new URL(config.origin).hostname).toBe('127.0.0.1');
    expect(await (await request('session')).json()).toMatchObject({ plan: 'draft', protocol: 1, sessionId: config.sessionId });
    for (const header of ['Authorization', 'X-InkScene-Session', 'X-InkScene-Project', 'X-InkScene-Source']) {
      expect((await request('assets', undefined, { [header]: 'wrong' })).status).toBe(401);
    }
    expect((await request('does-not-exist')).status).toBe(404);
  });

  it('translates only visited pages in a batch, including a jump without the intervening page', async () => {
    const {progress,request}=await fixture();
    const data={sequence:1,ordinal:2,kind:'advance',chapterId:'ch-1',paragraphId:'p-2',segmentIndex:0};
    expect((await request('progress',{...data,pages:[0,9]})).status).toBe(400);
    expect((await request('progress',{...data,pages:[0,2]})).status).toBe(200);
    expect(progress.mock.calls[0][0].displayed).toEqual([{sourceStart:0,sourceEnd:8},{sourceStart:16,sourceEnd:24}]);
  });

  it('accepts load and rollback, deduplicates event delivery, and preserves furthest progress', async () => {
    const { progress, request, send } = await fixture();
    expect((await send(1, 2)).status).toBe(200);
    expect(await (await send(2, 0, 'load')).json()).toEqual({ sequence: 2, furthestOrdinal: 2 });
    expect((await send(1, 2)).status).toBe(200);
    expect((await send(2, 1, 'rollback')).status).toBe(200);
    expect(await (await request('assets')).json()).toMatchObject({ unit: 0 });
    expect(progress.mock.calls.map(([item]) => [item.kind, item.ordinal, item.furthestOrdinal]))
      .toEqual([['advance', 2, 2], ['load', 0, 2]]);
    expect((await send(3, 1, 'rollback')).status).toBe(200);
    expect((await send(4, 99)).status).toBe(400);
    expect((await request('progress', { sequence: 4, ordinal: 1, chapterId: 'ch-2', paragraphId: 'p-1',
      segmentIndex: 0, kind: 'advance' })).status).toBe(400);
  });

  it('retains the highest valid source position when the reader rewinds between polls', async () => {
    const { request, progress } = await fixture();
    const send = (sequence: number, furthestOrdinal: number) => request('progress', {
      sequence, ordinal: 0, kind: 'rollback', chapterId: 'ch-1', paragraphId: 'p-0', segmentIndex: 0, furthestOrdinal
    });
    await send(1, 999);
    await send(2, 2);
    await send(3, 0);
    expect(progress.mock.calls.map(([item]) => [item.ordinal, item.furthestSourceStart]))
      .toEqual([[0, 0], [0, 16], [0, 16]]);
  });

  it('allows only defined controls and rejects stale authentication after reconnect', async () => {
    const { request, command, config } = await fixture();
    expect((await request('reader-event', { kind: 'pause', sequence: 1 })).status).toBe(200);
    expect((await request('reader-event', { kind: 'pause', sequence: 1 })).status).toBe(200);
    expect((await request('reader-event', { kind: 'approve', sequence: 2 })).status).toBe(400);
    expect(command.mock.calls).toEqual([['pause']]);
    bridge?.close();
    await expect(request('status')).rejects.toThrow();
    const next = await fixture();
    expect(next.config.sessionId).not.toBe(config.sessionId);
    expect((await next.request('status', undefined, { 'X-InkScene-Session': config.sessionId })).status).toBe(401);
    expect((await next.request('status')).status).toBe(200);
  });
});
