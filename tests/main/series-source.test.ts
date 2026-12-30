import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { getCurrentProjectPath, openProjectFile, readSeriesSource, resolveOpen, saveProjectFile, setCurrentProjectPath } from '../../src/main/project-io';
import { listRecentProjects, rememberProject, removeFromShelf } from '../../src/main/recent-projects';
import { readProjectBundle, writeProjectBundle } from '../../src/main/project-bundle';
import { configureStorageWorker } from '../../src/main/storage-bridge';
import { dropUnusedMedia, enableMedia, originalImage } from '../../src/main/media-store';
import { validateProject } from '../../src/shared/project-utils';
import { sequelOf } from '../../src/shared/series';
import { addApprovedExpression, approvedBaseProject, approvedScene, PNG_A, PNG_B, PNG_C, testCutout } from '../helpers/visual-fixture';

const { getPath, showOpenDialog, showSaveDialog } = vi.hoisted(() => ({
  getPath: vi.fn(), showOpenDialog: vi.fn(), showSaveDialog: vi.fn()
}));
vi.mock('electron', () => ({ app: { getPath }, dialog: { showOpenDialog, showSaveDialog } }));

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-series-'));
  getPath.mockReturnValue(dir);
  file = path.join(dir, 'first.inkscene');
});
afterEach(async () => {
  setCurrentProjectPath(null);
  configureStorageWorker('');
  dropUnusedMedia(new Set())();
  vi.clearAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

function first() {
  const book = approvedBaseProject();
  book.series = { id: '84befb00-a2b7-4131-9eb8-1b29b9a1190f', title: '山海', volume: 1, cast: [] };
  return book;
}
const bytes = (url:string) => Buffer.from(url.split(',')[1], 'base64');
const padded = (byte:number) => 'data:image/png;base64,' + Buffer.concat([bytes(PNG_A), Buffer.alloc(50000,byte)]).toString('base64');

it('opens only the approved cast, cutouts and expressions, skipping scene, illustration, archive and private photo bytes', async () => {
  const p = approvedScene(addApprovedExpression(first()));
  const actor = p.characters[0];
  actor.readingRole = { name:'个人替身', photo:{ dataUrl:PNG_C }, speech:true, narration:true, carry:false };
  const scene = p.scenes[0];
  scene.image = {dataUrl:padded(1)};
  scene.imageArchive = [{dataUrl:padded(2)}];
  p.scenes.push({ ...scene, id:'scene-2', type:'illustration', image:{dataUrl:padded(3)}, imageArchive:[] });
  await writeProjectBundle(file, p);
  await rememberProject(file,p);
  const [entry] = await listRecentProjects();
  const raw = await fs.readFile(file);
  for (const url of [padded(1), padded(2), padded(3), PNG_C]) {
    const offset = raw.indexOf(bytes(url));
    expect(offset).toBeGreaterThan(0);
    raw[offset] ^= 1;
  }
  await fs.writeFile(file,raw);
  await expect(readProjectBundle(file)).rejects.toThrow('校验失败');
  const series = await readSeriesSource(entry.id);
  expect(series).toEqual(sequelOf(p));
  expect(series.cast[0].base?.cutout).toEqual(testCutout(PNG_A));
  expect(series.cast[0].expressions.happy?.dataUrl).toBe(PNG_B);
  expect(series.cast[0].role).toBeUndefined();
  const base = raw.indexOf(bytes(PNG_A));
  expect(base).toBeGreaterThan(0);
  raw[base] ^= 1;
  await fs.writeFile(file,raw);
  await expect(readSeriesSource(entry.id)).rejects.toThrow('校验失败');
});

it('does not read a revoked photo from an older snapshot while keeping its ordinary portrait', async () => {
  const original = first();
  original.characters[0].readingRole = { name:'读者', photo:{dataUrl:PNG_C}, speech:true, narration:true, carry:true };
  const next = first();
  next.series = sequelOf(original);
  next.characters[0].seriesIdentity = next.series.cast[0].key;
  next.characters[0].basePortrait = null;
  await writeProjectBundle(file,next);
  await rememberProject(file,next);
  const [entry] = await listRecentProjects();
  const raw = await fs.readFile(file);
  const photo = raw.indexOf(bytes(PNG_C));
  expect(photo).toBeGreaterThan(0);
  raw[photo] ^= 1;
  await fs.writeFile(file,raw);
  const series = await readSeriesSource(entry.id);
  expect(series.cast).toHaveLength(1);
  expect(series.cast[0].base?.dataUrl).toBe(PNG_A);
  expect(series.cast[0].role).toBeUndefined();
});

it('accepts authorized legacy portraits, keeps absent cast, and rejects replaced series sources', async () => {
  const prior = first();
  const p = first();
  p.series = sequelOf(prior);
  p.characters[0].readingRole = { name:'林清', photo:{dataUrl:PNG_C}, speech:true,narration:true,carry:true };
  const json = file+'.json';
  await fs.writeFile(json, JSON.stringify(p));
  await rememberProject(json,p);
  const [entry] = await listRecentProjects();
  const series = await readSeriesSource(entry.id);
  expect(series).toEqual(sequelOf(p));
  expect(series.cast.map(c=>c.volume)).toEqual([1,2]);
  expect(series.cast[1].role?.photo?.dataUrl).toBe(PNG_C);
  for (const swap of [{...p, id:'swapped'}, {...p, series:{...p.series,volume:3}}, {...p, series:{...p.series,title:'另一个系列'}}]) {
    await fs.writeFile(json,JSON.stringify(swap));
    await expect(readSeriesSource(entry.id)).rejects.toThrow('前卷已变化');
  }
  await fs.unlink(json);
  await expect(readSeriesSource(entry.id)).rejects.toThrow('未找到前卷文件');
});

it('respects isolated duplicate IDs, keeps staged and active paths, and preserves only series metadata on the shelf', async () => {
  const p = first();
  const duplicate = path.join(dir,'copy.inkscene');
  const pending = path.join(dir,'pending.inkscene');
  await writeProjectBundle(file,p);
  await fs.copyFile(file,duplicate);
  await writeProjectBundle(pending,first());
  for (const fileName of [file,duplicate,pending]) showOpenDialog.mockResolvedValueOnce({filePaths:[fileName]});
  await openProjectFile();
  const copy = await openProjectFile();
  const [entry,original] = await listRecentProjects();
  const prepared = await openProjectFile(true);
  await expect(readSeriesSource(entry.id)).rejects.toThrow('重复副本');
  await expect(readSeriesSource(original.id)).rejects.toThrow('重复副本');
  await removeFromShelf(original.id);
  await fs.access(file);
  const source = await readSeriesSource(entry.id);
  expect(copy!.project.instanceId).toBeTruthy();
  expect(source.cast[0].key).toBe(copy!.project.instanceId+'/char-a');
  expect(getCurrentProjectPath()).toBe(duplicate);
  await resolveOpen(prepared!.token!,true);
  expect(getCurrentProjectPath()).toBe(pending);
  await saveProjectFile({...prepared!.project, series:source});
  const [updated] = await listRecentProjects();
  expect(updated.series).toEqual({title:'山海',id:source.id,volume:2});
  await expect(readSeriesSource(entry.id)).rejects.toThrow('前卷已变化');
  expect((await readSeriesSource(updated.id)).volume).toBe(3);
  expect(await fs.readFile(path.join(dir,'recent-projects.json'),'utf8')).not.toContain('data:image');
  expect(validateProject(await readProjectBundle(pending)).series).toEqual(source);
  expect(showSaveDialog).not.toHaveBeenCalled();
});

it('imports and resaves large portraits through the desktop storage worker with original bytes and cutout fingerprints', async () => {
  const worker = path.join(dir,'storage-worker.cjs');
  buildSync({entryPoints:[path.resolve('src/main/storage-worker.ts')],bundle:true,platform:'node',format:'cjs',outfile:worker});
  configureStorageWorker(worker);
  enableMedia();
  const p = first();
  const actor = p.characters[0];
  const image = padded(8);
  const cutout = testCutout(image);
  const base = actor.basePortrait!;
  actor.assetArchive.push({kind:'base',slot:null,asset:{dataUrl:image,cutout,meta:{...base.meta!,identityFingerprint:cutout.sourceFingerprint}}});
  actor.basePortrait = null;
  await writeProjectBundle(file,p);
  await rememberProject(file,p);
  const [entry] = await listRecentProjects();
  const series = await readSeriesSource(entry.id);
  const portrait = series.cast[0].base!;
  expect(portrait.dataUrl).toMatch(/^inkasset:/);
  expect(originalImage(portrait.dataUrl)).toBe(image);
  expect(portrait.cutout).toEqual(cutout);
  const second = path.join(dir,'second.inkscene');
  showSaveDialog.mockResolvedValueOnce({filePath:second});
  await saveProjectFile({...first(), series});
  expect((await fs.readFile(second)).includes('inkasset:')).toBe(false);
  const saved = validateProject(await readProjectBundle(second));
  expect(originalImage(saved.series!.cast[0].base!.dataUrl)).toBe(image);
});
