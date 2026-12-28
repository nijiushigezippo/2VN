import { expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject } from '../../src/shared/project-utils';
import { listRecentProjects, rememberPosition, rememberProject, removeFromShelf } from '../../src/main/recent-projects';

const { getPath, trashItem, verify } = vi.hoisted(() => ({
  getPath: vi.fn(), trashItem: vi.fn(), verify: vi.fn()
}));
vi.mock('electron', () => ({ app: { getPath }, shell: { trashItem } }));
vi.mock('../../src/main/storage-bridge', () => ({ dispatchStorage: verify }));

it('persists the lightweight shelf, serializes concurrent updates and updates an existing entry on access', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-bookshelf-'));
  getPath.mockReturnValue(directory);
  const indexFile = path.join(directory, 'recent-projects.json');
  try {
    const first = createProject('第一段。\n\n第二段。\n\n第三段。', '旧小说');
    const second = createProject('另一部小说正文。', '新小说');
    const firstPath = path.join(directory, 'old.inkscene.json');
    const secondPath = path.join(directory, 'new.inkscene');
    expect(await listRecentProjects()).toEqual([]);
    await Promise.all([rememberProject(firstPath, first), rememberProject(secondPath, second)]);
    expect((await listRecentProjects()).map(item => item.title)).toEqual(['新小说', '旧小说']);
    const prior = (await listRecentProjects())[1];
    first.readingProgress = { paragraphIdx: 1, timestamp: '2026-12-03T10:00:00Z' };
    await rememberProject(firstPath, first);
    const saved = await listRecentProjects();
    expect(saved.map(item => item.id)).toEqual([prior.id, expect.any(String)]);
    expect(saved[0]).toMatchObject({ title: '旧小说', progress: 66, filePath: firstPath });
    expect(await fs.readFile(indexFile, 'utf8')).not.toContain('另一部小说正文。');
  } finally {
    await fs.unlink(indexFile).catch(() => undefined);
    await fs.unlink(`${indexFile}.tmp`).catch(() => undefined);
    await fs.rmdir(directory);
  }
});

it('removes only the selected shelf entry by default, including when two titles match', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-shelf-'));
  getPath.mockReturnValue(dir);
  const first = path.join(dir, 'first.inkscene');
  const other = path.join(dir, 'missing.inkscene');
  try {
    await fs.writeFile(first, 'untouched');
    await rememberProject(first, createProject('第一部', '同名'));
    await rememberProject(other, createProject('第二部', '同名'));
    const [missing, saved] = await listRecentProjects();
    await removeFromShelf(saved.id);
    expect(await fs.readFile(first, 'utf8')).toBe('untouched');
    expect(await listRecentProjects()).toEqual([missing]);
    await expect(removeFromShelf(missing.id, missing.recoveryKey)).rejects.toThrow('找不到');
    await removeFromShelf(missing.id);
    expect(await listRecentProjects()).toEqual([]);
    expect(trashItem).not.toHaveBeenCalled();
  } finally {
    await fs.rm(dir, { recursive:true, force:true });
  }
});

it('retains the latest read time through saves, late position updates and legacy index migration', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-last-read-'));
  getPath.mockReturnValue(dir);
  const file = path.join(dir, 'story.inkscene');
  const index = path.join(dir, 'recent-projects.json');
  const book = createProject('第一段。\n\n第二段。\n\n第三段。', '续集');
  const older = { paragraphIdx: 0, timestamp: '2026-11-03T08:15:00Z' };
  const recent = { paragraphIdx: 1, timestamp: '2026-11-04T10:00:00Z' };
  const summary = { chapter: '第 2 段', progress: 66 };
  try {
    await rememberProject(file, book);
    const [entry] = await listRecentProjects();
    expect(entry.lastReadAt).toBeUndefined();
    const key = entry.recoveryKey!;
    expect(await rememberPosition(key, recent, summary)).toBe(true);
    expect((await listRecentProjects())[0].lastReadAt).toBe(recent.timestamp);
    // Old shelf entries have only a position timestamp.
    await fs.writeFile(index, JSON.stringify([{ ...entry, position: recent }]));
    await rememberProject(file, { ...book, readingProgress: older });
    expect((await listRecentProjects())[0]).toMatchObject({ lastReadAt: recent.timestamp, position: recent });
    await rememberProject(file, { ...book, readingProgress: recent });
    const [saved] = await listRecentProjects();
    expect(saved.position).toBeUndefined();
    expect(saved.lastReadAt).toBe(recent.timestamp);
    expect(await rememberPosition(key, older, { chapter: '旧进度', progress: 1 })).toBe(false);
    expect((await listRecentProjects())[0]).toEqual(saved);
    await rememberProject(file, { ...book, readingProgress: older });
    expect((await listRecentProjects())[0].lastReadAt).toBe(recent.timestamp);
    await rememberProject(file, createProject('另一本书', '新作品'));
    expect((await listRecentProjects())[0].lastReadAt).toBeUndefined();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('refuses a stale identity or a text source and rolls back a rejected recycle request before later writes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-recycle-'));
  getPath.mockReturnValue(dir);
  const text = path.join(dir,'source.txt'), file = path.join(dir,'book.inkscene');
  try {
    await fs.writeFile(text, 'original');
    await fs.writeFile(file, 'project');
    await rememberProject(text, createProject('文本', '原文'));
    await rememberProject(file, createProject('正文', '项目'));
    const [book, source] = await listRecentProjects();
    await expect(removeFromShelf(source.id, source.recoveryKey)).rejects.toThrow('无法确认');
    await expect(removeFromShelf(book.id, source.recoveryKey)).rejects.toThrow('无法确认');
    expect(verify).not.toHaveBeenCalled();
    verify.mockRejectedValueOnce(new Error('replaced'));
    await expect(removeFromShelf(book.id, book.recoveryKey)).rejects.toThrow('无法验证');
    expect(trashItem).not.toHaveBeenCalled();
    trashItem.mockRejectedValueOnce(new Error('locked'));
    const failed = removeFromShelf(book.id, book.recoveryKey);
    const later = rememberProject(text, createProject('原文', '更新'));
    await expect(failed).rejects.toThrow('仍在书库');
    await later;
    expect(await listRecentProjects()).toEqual([expect.objectContaining({title:'更新'}),book]);
    await removeFromShelf(book.id, book.recoveryKey);
    expect(verify).toHaveBeenLastCalledWith({kind:'verifyShelfBook',file,key:book.recoveryKey});
    expect(trashItem).toHaveBeenCalledTimes(2);
    expect(trashItem).toHaveBeenLastCalledWith(file);
    expect(await fs.readFile(text,'utf8')).toBe('original');
    await expect(removeFromShelf(book.id,book.recoveryKey)).rejects.toThrow('书库记录已变化');
  } finally {
    await fs.rm(dir, { recursive:true, force:true });
  }
});
