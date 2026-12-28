import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject } from '../../src/shared/project-utils';
import { openProjectFile, resolveOpen, saveProjectFile, getCurrentProjectPath, setCurrentProjectPath } from '../../src/main/project-io';
import { listRecentProjects } from '../../src/main/recent-projects';
import { snapshotKey } from '../../src/main/work-snapshots';
import { readProjectBundle, writeProjectBundle } from '../../src/main/project-bundle';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog }));
vi.mock('../../src/main/recent-projects', () => ({ rememberProject: vi.fn(), listRecentProjects: vi.fn(async () => []) }));
vi.mock('../../src/shared/constants', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/shared/constants')>(), PROJECT_MAX_FILE_SIZE_BYTES: 8192
}));

let dir: string;
let json: string;
let bundle: string;
const original = createProject('第一段。', '旧书');
const large = { ...createProject('甲'.repeat(4000), '大书'), id: original.id };
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-save-'));
  json = path.join(dir, 'book.inkscene.json');
  bundle = path.join(dir, 'book.2VN');
  await fs.writeFile(json, JSON.stringify(original));
  dialog.showOpenDialog.mockResolvedValue({ filePaths: [json] });
  await openProjectFile();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setCurrentProjectPath(null);
  await fs.rm(dir, { recursive: true, force: true });
});

it('uses .2VN for new books, including a name entered without an extension', async () => {
  setCurrentProjectPath(null);
  dialog.showSaveDialog.mockResolvedValueOnce({filePath:path.join(dir,'book')});
  expect((await saveProjectFile(original))?.filePath).toBe(bundle);
  expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({
    defaultPath:'旧书.2VN',filters:[expect.objectContaining({extensions:['2VN']}),expect.anything()]
  }));
  expect(await readProjectBundle(bundle)).toEqual(original);
  setCurrentProjectPath(null);
  dialog.showSaveDialog.mockResolvedValueOnce({filePath:path.join(dir,'book')});
  await expect(saveProjectFile(large)).rejects.toThrow();
  expect(await readProjectBundle(bundle)).toEqual(original);
});

it.each(['inkscene','INKSCENE','2vn'])('opens and updates .%s in place, then saves an independent .2VN copy', async suffix => {
  const old=path.join(dir,'legacy.'+suffix);
  await writeProjectBundle(old,original);
  dialog.showOpenDialog.mockResolvedValueOnce({filePaths:[old]});
  const loaded=(await openProjectFile())!;
  expect(loaded.project.novel.fullText).toBe(original.novel.fullText);
  expect(dialog.showOpenDialog.mock.lastCall![0].filters[0].extensions).toEqual(['2VN','inkscene','json']);
  const changed={...loaded.project,name:'更新的书'};
  expect((await saveProjectFile(changed))?.filePath).toBe(old);
  const bytes=await fs.readFile(old);
  dialog.showSaveDialog.mockResolvedValueOnce({filePath:bundle});
  const saved=await saveProjectFile(changed,true);
  expect(saved?.instanceId).toBeTruthy();
  expect(await fs.readFile(old)).toEqual(bytes);
  expect(await readProjectBundle(bundle)).toMatchObject({name:'更新的书',instanceId:saved?.instanceId});
});

it('does not convert a failed JSON write or touch a neighbouring bundle', async () => {
  await fs.writeFile(bundle, 'other');
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('file locked'));
  await expect(saveProjectFile(original)).rejects.toThrow('file locked');
  expect(await fs.readFile(bundle, 'utf8')).toBe('other');
  expect(await fs.readFile(json, 'utf8')).toBe(JSON.stringify(original));
  expect(getCurrentProjectPath()).toBe(json);
  expect(await fs.readdir(dir)).toHaveLength(2);
});
it('upgrades oversized legacy files exclusively and keeps the original JSON', async () => {
  expect(await saveProjectFile(large)).toEqual({ filePath: bundle });
  expect(await readProjectBundle(bundle)).toMatchObject({ name: large.name });
  expect(await fs.readFile(json, 'utf8')).toBe(JSON.stringify(original));
  expect(dialog.showSaveDialog).not.toHaveBeenCalled();
});
it('keeps both files and the active path when the user cancels, then saves to a chosen path', async () => {
  await fs.writeFile(bundle, 'other');
  const chosen = path.join(dir, 'chosen.2VN');
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ filePath: chosen });
  expect(await saveProjectFile(large)).toBeNull();
  expect(getCurrentProjectPath()).toBe(json);
  expect(await saveProjectFile(large)).toEqual({ filePath: chosen });
  expect(await readProjectBundle(chosen)).toMatchObject({ name: large.name });
  expect(await fs.readFile(bundle, 'utf8')).toBe('other');
});
it('honors an explicit JSON selection on the first save', async () => {
  setCurrentProjectPath(null);
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: json });
  await expect(saveProjectFile(large)).rejects.toThrow('256MB');
  expect(await fs.readdir(dir)).toEqual([path.basename(json)]);
});

it.each(['partial', 'zero', 'missing'])('handles %s disk writes before replacing the last good copy', async mode => {
  await writeProjectBundle(bundle, original);
  const open = fs.open.bind(fs);
  vi.spyOn(fs, 'open').mockImplementation(async (file, flags, permissions) => {
    const handle = await open(file, flags, permissions);
    if (flags === 'wx') {
      const write = handle.write.bind(handle);
      handle.write = (async (buffer: Buffer, offset: number, length: number, position: number) => {
        if (mode === 'zero') return { bytesWritten: 0, buffer };
        if (mode === 'missing') return { bytesWritten: length, buffer };
        return write(buffer, offset, Math.min(13, length), position);
      }) as typeof handle.write;
    }
    return handle;
  });
  const updated = { ...original, name: '已更新', image: { dataUrl: 'data:image/png;base64,AAECAwQFBgcICQoLDA0ODw==' } };
  if (mode === 'partial') {
    await writeProjectBundle(bundle, updated);
    expect(await readProjectBundle(bundle)).toEqual(updated);
  } else {
    await expect(writeProjectBundle(bundle, updated)).rejects.toThrow(/写入/);
    expect(await readProjectBundle(bundle)).toEqual(original);
  }
  expect(await fs.readdir(dir)).toHaveLength(2);
});

it('forks a different destination and binds subsequent ordinary saves only to that copy', async () => {
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: bundle });
  const saved = await saveProjectFile(original, true);
  expect(saved?.instanceId).toBeTruthy();
  const copy = { ...original, instanceId: saved!.instanceId, name: '独立副本' };
  await saveProjectFile(copy);
  expect(await readProjectBundle(bundle)).toMatchObject({ instanceId: copy.instanceId, name: '独立副本' });
  expect(JSON.parse(await fs.readFile(json, 'utf8'))).toEqual(original);
  dialog.showSaveDialog.mockResolvedValueOnce({ filePath: bundle });
  await saveProjectFile(copy, true);
  expect(await readProjectBundle(bundle)).toMatchObject({ instanceId: copy.instanceId });
});

it('keeps the old write destination through cancellation or a rejected staged open', async () => {
  await writeProjectBundle(bundle, large);
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [bundle] });
  const staged = await openProjectFile(true);
  expect(getCurrentProjectPath()).toBe(json);
  const token = staged!.token!;
  await resolveOpen(token, false);
  await expect(resolveOpen(token, true)).rejects.toThrow('失效');
  await saveProjectFile({ ...original, name: '已确认' });
  expect(JSON.parse(await fs.readFile(json, 'utf8')).name).toBe('已确认');
  expect(await readProjectBundle(bundle)).toMatchObject({ name: large.name });
});

it('recognizes a second pre-upgrade file without modifying either file on open', async () => {
  await writeProjectBundle(bundle, original);
  const item = { filePath: json, id: 'old', recoveryKey: snapshotKey(original), title: '旧书', chapter: '', progress: 0 };
  vi.mocked(listRecentProjects).mockResolvedValueOnce([item]);
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [bundle] });
  const copy = (await openProjectFile())!.project;
  expect(copy.instanceId).toBeTruthy();
  expect(snapshotKey(copy)).not.toBe(snapshotKey(original));
  expect(await readProjectBundle(bundle)).toEqual(original);
  vi.mocked(listRecentProjects).mockResolvedValueOnce([{ ...item, filePath: bundle, recoveryKey: snapshotKey(copy) }]);
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [bundle] });
  expect((await openProjectFile())!.project.instanceId).toBe(copy.instanceId);
});
