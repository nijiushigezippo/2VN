import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { approvedBaseProject } from '../helpers/visual-fixture';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { LiveReader } from '../../src/main/renpy/live-reader';
import { createLiveStory, LIVE_SCRIPT_VERSION } from '../../src/main/renpy/live-story';
import { renpySha256 } from '../../src/main/renpy/story';
import { isProjectBundle } from '../../src/main/project-bundle';
import type { LiveReaderEvent, LiveReaderStatus } from '../../src/shared/live-reader-api';

const launch = vi.hoisted(() => vi.fn());
vi.mock('../../src/main/renpy/sdk', () => ({ launchRenpyGame: launch }));
vi.mock('../../src/main/renpy/fonts', () => ({ installRenpyFontFallback: vi.fn() }));

const project = createProject('开场。\n第二段。', '会话测试');
const source = renpySha256(project.novel.fullText);
const status: LiveReaderStatus = { plan: 'empty', task: '', succeeded: 0, failed: 0, textAvailable: true, imagesAvailable: false };
let dataDirectory: string;
let directory: string;
let reader: LiveReader;
let id: string;
let exitGame: () => void;
let events: LiveReaderEvent[];

beforeEach(async () => {
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-session-'));
  directory = path.join(dataDirectory, 'runtime-reader', renpySha256(project.id), LIVE_SCRIPT_VERSION + '-' + source);
  await fs.mkdir(path.join(directory, 'game'), { recursive: true });
  await fs.writeFile(path.join(directory, 'source_manifest.json'), '{}');
  await fs.writeFile(path.join(directory, 'game', 'screens.rpy'),
    '# InkScene shared presentation screen.\nscreen say(who, what):\n    pass\nscreen inkscene_pending_background():\n    pass\nscreen history():\n    pass\n');
  launch.mockImplementation((_sdk, _dir, _logs, _report, options) => new Promise(resolve => {
    exitGame = () => resolve({ ok: true });
    options.onStarted({exitCode:0});
  }));
  reader = new LiveReader({ dataDirectory, validateProject, validateImage: () => null, fontResources: () => '',
    resolveSdk: async () => ({} as never) });
  events = [];
  const session = await new Promise<string>((resolve, reject) => {
    reader.start(project, event => {
      events.push(event);
      if (event.kind === 'started') resolve(event.sessionId);
      if (event.kind === 'closed' && event.error) reject(new Error(event.error));
    });
  });
  id = session;
  await reader.recoverLast();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  reader.disconnect();
  exitGame?.();
  await fs.rm(dataDirectory, { recursive: true, force: true });
});

it.each([true, false])('commits chapter selection only on a visible native frame (mounted %s)', async mounted => {
  exitGame();
  await reader.stop(id);
  const observed: LiveReaderEvent[] = [];
  await new Promise<void>((resolve,reject)=>reader.start(project,event=>{
    observed.push(event);
    if (event.kind==='started') resolve();
    if (event.kind==='closed') reject(Error(event.error));
  },true,{handle:'1',pid:1,fullscreen:()=>false,toggle:()=>{}},undefined,{index:1}));
  const config=JSON.parse(await fs.readFile(path.join(directory,'inkscene-live-session.json'),'utf8'));
  expect(config.startingOrdinal).toBe(1);
  const post = async (route:string, data:unknown) => {
    const response=await fetch(config.origin+'/v1/'+route,{method:'POST',headers:{
      Authorization:'Bearer '+config.token,'X-InkScene-Session':config.sessionId,
      'X-InkScene-Project':Buffer.from(config.projectId).toString('base64url'),
      'X-InkScene-Source':config.sourceFingerprint, 'Content-Type':'application/json'
    },body:JSON.stringify(data)});
    expect(response.ok).toBe(true);
    await response.json();
  };
  const {ordinal,chapterId,paragraphId,segmentIndex}=createLiveStory(project).units[1];
  await post('progress',{ordinal,chapterId,paragraphId,segmentIndex,kind:'resume',sequence:1});
  const pages=()=>observed.filter(e=>e.kind==='progress');
  expect(pages()).toHaveLength(0);
  expect((await reader.recoverLast())?.readingProgress.paragraphIdx).toBe(0);
  if (mounted) {
    await post('reader-event',{kind:'mounted',sequence:1});
    await post('reader-event',{kind:'mounted',sequence:2});
    expect(pages()).toHaveLength(1);
    expect((await reader.recoverLast())?.readingProgress.paragraphIdx).toBe(1);
  } else {
    exitGame();
    await reader.stop(config.sessionId);
    expect(pages()).toHaveLength(0);
    expect((await reader.recoverLast())?.readingProgress.paragraphIdx).toBe(0);
  }
});

it('upgrades a cached say screen without duplicating definitions or dropping history', async () => {
  const screens = await fs.readFile(path.join(directory, 'game', 'screens.rpy'), 'utf8');
  expect(screens.match(/^screen say\(/gm)).toHaveLength(1);
  expect(screens).toContain('def inkscene_cinematic_image');
  expect(screens).toContain('screen history():');
  const icon = await fs.readFile(path.join(directory, 'game', '2vn-icon.png'));
  expect(icon).toEqual(await fs.readFile('resources/brand/2vn.png'));
});

it('publishes the newest bundle and applies the independent progress checkpoint', async () => {
  const file = path.join(directory, 'recovery.2VN');
  expect(await isProjectBundle(file)).toBe(true);
  const updatedAt = new Date(Date.now() + 5000).toISOString();
  reader.update(id, { ...project, name: '初稿', updatedAt }, status);
  reader.update(id, { ...project, name: '定稿', updatedAt }, status);
  await fs.writeFile(path.join(directory, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: source, ordinal: 1, furthestOrdinal: 1, timestamp: Date.now()
  }));
  for (const value of [await reader.recoverLast(), await reader.recover(project)]) {
    expect(value).toMatchObject({ name: '定稿', readingProgress: { paragraphIdx: 1 } });
  }
});
it('recovers both the rewind position and the farthest reached source offset', async () => {
  await fs.writeFile(path.join(directory, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: source, ordinal: 0, furthestOrdinal: 1, timestamp: Date.now()
  }));
  expect((await reader.recoverLast())?.readingProgress).toMatchObject({
    paragraphIdx: 0, liveSourceStart: 0, furthestSourceStart: project.novel.paragraphs[1].start
  });
});

it('reports snapshot failure, retains the last good snapshot and retries on update', async () => {
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk unavailable'));
  reader.update(id, { ...project, name: '写入中断' }, status);
  expect((await reader.recoverLast())?.name).toBe(project.name);
  expect(events).toContainEqual(expect.objectContaining({ kind: 'recovery-error', error: expect.stringContaining('disk unavailable') }));
  reader.update(id, { ...project, name: '重试' }, status);
  expect((await reader.recoverLast())?.name).toBe('重试');
});
it('keeps old reader recovery bundles usable when the new snapshot is missing', async () => {
  await fs.rename(path.join(directory, 'recovery.2VN'),path.join(directory, 'inkscene-recovery.inkscene'));
  expect((await reader.recoverLast())?.id).toBe(project.id);
});
it('falls back to a legacy JSON snapshot when the new bundle is damaged', async () => {
  await fs.writeFile(path.join(directory, 'recovery.2VN'), 'bad');
  await fs.writeFile(path.join(directory, 'inkscene-recovery.json'), JSON.stringify({ ...project, name: '旧快照' }));
  await fs.writeFile(path.join(directory, 'inkscene-recovery.inkscene'), 'bad');
  expect((await reader.recoverLast())?.name).toBe('旧快照');
});
it('waits for the native exit for all stop callers, then allows the next book immediately', async () => {
  let finished = 0;
  const waits = [reader.stop(id), reader.stop(id)].map(async task => { await task; finished++; });
  await new Promise(resolve => setImmediate(resolve));
  expect(finished).toBe(0);
  exitGame();
  await Promise.all(waits);
  expect(finished).toBe(2);
  expect(events.filter(event => event.kind === 'closed')).toHaveLength(1);
  const next = reader.start(createProject('下一本。', '新书'), () => {});
  expect(next.sessionId).not.toBe(id);
  await reader.stop(next.sessionId);
});
it('bounds the wait and ignores late exit of a timed-out game', async () => {
  vi.useFakeTimers();
  const pending = reader.stop(id);
  await vi.advanceTimersByTimeAsync(6500);
  await pending;
  exitGame();
  await Promise.resolve();
  expect(events.filter(event => event.kind === 'closed')).toHaveLength(1);
});

it('recovers a displayed first page even when the bookmark did not move', async () => {
  await fs.writeFile(path.join(directory, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: source, ordinal: 0, pages:[0], furthestOrdinal: 0, timestamp: Date.now()
  }));
  const restored=await reader.recover(project);
  expect(restored?.readingProgress.readRanges?.[0][1]).toBeGreaterThan(0);
});

it('ignores newer timestamps without a change of page or assets', async () => {
  await fs.writeFile(path.join(directory, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: source, ordinal: 0, furthestOrdinal: 0, timestamp: Date.now()
  }));
  expect(await reader.recover(project)).toBeNull();
});

it('restores rollback and the furthest page without falsely marking the book complete', async () => {
  const book = createProject('甲。\n乙。\n丙。\n丁。', '恢复进度');
  const fingerprint = renpySha256(book.novel.fullText);
  const location = path.join(dataDirectory, 'runtime-reader', renpySha256(book.id), LIVE_SCRIPT_VERSION + '-' + fingerprint);
  await fs.mkdir(location, { recursive: true });
  for (const furthestOrdinal of [2, 3]) {
    await fs.writeFile(path.join(location, 'inkscene-reader-checkpoint.json'), JSON.stringify({
      sourceFingerprint: fingerprint, ordinal: 1, furthestOrdinal, timestamp: Date.now() + 1000
    }));
    const result = await reader.recover(book);
    expect(result?.readingProgress).toMatchObject({
      paragraphIdx: 1, liveSourceStart: book.novel.paragraphs[1].start,
      furthestSourceStart: book.novel.paragraphs[furthestOrdinal].start
    });
    expect(!!result?.readingProgress.finished).toBe(furthestOrdinal === 3);
  }
  await fs.writeFile(path.join(location, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: fingerprint, ordinal: 0, furthestOrdinal: 3, completed: false, timestamp: Date.now() + 1000
  }));
  const replay = await reader.recover(book);
  expect(replay?.readingProgress.finished).toBeUndefined();
  expect(replay?.readingProgress.furthestSourceStart).toBe(book.novel.paragraphs[3].start);
});

it('honors an explicit saved-only launch for the page and high water mark', async () => {
  exitGame();
  await reader.stop(id);
  await fs.writeFile(path.join(directory, 'inkscene-reader-checkpoint.json'), JSON.stringify({
    sourceFingerprint: source, ordinal: 1, furthestOrdinal: 1, timestamp: Date.now()
  }));
  await new Promise<void>((resolve, reject) => reader.start(project, event => {
    if (event.kind === 'started') resolve();
    if (event.kind === 'closed' && event.error) reject(new Error(event.error));
  }, true));
  await reader.recoverLast();
  const config = JSON.parse(await fs.readFile(path.join(directory, 'inkscene-live-session.json'), 'utf8'));
  expect(config).toMatchObject({ startingOrdinal: 0, furthestOrdinal: 0 });
});

it('restores the newest incremental visual snapshot after adding and removing a portrait', async () => {
  const visual = approvedBaseProject(project.novel.fullText);
  const update = { ...visual, id: project.id, novel: project.novel, name: '画面修订' };
  reader.update(id, update, status);
  const first = await reader.recoverLast();
  expect(first?.name).toBe(update.name);
  expect(first?.characters[0].basePortrait?.dataUrl).toEqual(update.characters[0].basePortrait?.dataUrl);
  reader.update(id, { ...project, name: '移除素材' }, status);
  const second = await reader.recoverLast();
  expect(second?.name).toBe('移除素材');
  expect(second?.characters).toEqual([]);
});
