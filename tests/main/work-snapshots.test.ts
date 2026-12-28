import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkSnapshots, snapshotKey } from '../../src/main/work-snapshots';
import { randomUUID } from 'node:crypto';
import { prepareCheckpoint } from '../../src/shared/checkpoint';
import { approvedBaseProject, PNG_B } from '../helpers/visual-fixture';

describe('本地任务恢复点', () => {
  let directory: string;
  let snapshots: WorkSnapshots;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-snapshot-'));
    snapshots = new WorkSnapshots(directory);
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('keeps the last committed plan and images, isolating books and deleting only selected work', async () => {
    const book = approvedBaseProject();
    const key = snapshotKey(book);
    const other = { ...book, id: book.id + '-copy' };
    await Promise.all([snapshots.save(book), snapshots.save(other),
      snapshots.save({ ...book, readingMode: 'production' })]);
    expect(await snapshots.list()).toHaveLength(2);
    const recovered = await snapshots.read(key);
    expect(recovered.readingMode).toBe('production');
    expect(recovered.characters[0].basePortrait).toEqual(book.characters[0].basePortrait);
    await snapshots.save({ ...book, characters: [] });
    expect((await fs.readdir(path.join(directory, key))).sort()).toEqual(['project.json', 'summary.json']);
    await snapshots.forget(key);
    expect((await snapshots.list()).map(item => item.key)).toEqual([snapshotKey(other)]);
    expect((await snapshots.read(snapshotKey(other))).id).toEqual(other.id);
  });

  it('rejects invalid keys and corrupt image bytes without replacing the current project', async () => {
    const book = approvedBaseProject();
    const key = snapshotKey(book);
    await snapshots.save(book);
    await expect(snapshots.forget('../outside')).rejects.toThrow('无效');
    await expect(snapshots.read('../outside')).rejects.toThrow('无效');
    const folder = path.join(directory, key);
    const hash = (await fs.readdir(folder)).find(file => file.length === 64)!;
    await fs.writeFile(path.join(folder, hash), 'damaged');
    await expect(snapshots.read(key)).rejects.toThrow('校验失败');
  });

  it('transfers only new images and retries from a full manifest when a base disappears', async () => {
    const project = approvedBaseProject();
    const initial = prepareCheckpoint(project);
    const receipt = (await snapshots.saveChanges(initial.transfer))!;
    const base = { ids: initial.ids, token: receipt.token };
    const next = prepareCheckpoint({ ...project, name: '新标题' }, base);
    expect(initial.transfer.assets.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.transfer)).not.toContain('base64,');
    const updated = (await snapshots.saveChanges(next.transfer))!;
    expect((await snapshots.read(receipt.key)).name).toBe('新标题');
    const changed = structuredClone(project);
    changed.characters[0].referenceImages.front = { dataUrl: PNG_B };
    const delta = prepareCheckpoint(changed, { ids: next.ids, token: updated.token });
    expect(delta.transfer.assets.filter(asset => asset.dataUrl)).toHaveLength(1);
    await snapshots.saveChanges(delta.transfer);
    expect((await snapshots.read(updated.key)).characters[0].referenceImages.front?.dataUrl).toBe(PNG_B);
    expect(await snapshots.saveChanges(next.transfer)).toBeNull();
    await snapshots.forget(receipt.key);
    expect(await snapshots.saveChanges(delta.transfer)).toBeNull();
    expect(await snapshots.saveChanges(initial.transfer)).toBeTruthy();
  });

  it('separates instances and rejects a bad transfer while keeping the prior revision readable', async () => {
    const book = approvedBaseProject();
    const other = { ...book, instanceId: randomUUID() };
    await snapshots.save(book);
    await snapshots.save(other);
    expect(await snapshots.list()).toHaveLength(2);
    const batch = prepareCheckpoint(other);
    batch.transfer.assets[0].dataUrl = 'invalid';
    await expect(snapshots.saveChanges(batch.transfer)).rejects.toThrow();
    expect((await snapshots.read(snapshotKey(other))).instanceId).toBe(other.instanceId);
    expect((await snapshots.read(snapshotKey(book))).instanceId).toBeUndefined();
  });
});
