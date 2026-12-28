import { bookPathKey, resolveBookPath, storedBookPath } from './portable-profile';
import { isProjectPath } from '../shared/project-files';
import { snapshotKey } from './work-snapshots';
import { samePosition, sourceOffset } from '../shared/reading-progress';
import { ProjectSchema, ReadingModeSchema, SeriesInfoSchema } from '../shared/schema';
import { app, shell } from 'electron';
import { dispatchStorage } from './storage-bridge';
import { PROJECT_MAX_FILE_SIZE_BYTES } from '../shared/constants';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { summarizeBook, type RecentProject } from '../shared/bookshelf';
import type { Project } from '../shared/schema';

const entry = z.object({ seriesRank:z.number().int().positive().optional(), series:SeriesInfoSchema.optional(), id: z.string().regex(/^[a-f0-9]{32}$/), filePath: z.string().refine(path.isAbsolute), recoveryKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  lastReadAt: z.string().optional(),
  position: ProjectSchema.shape.readingProgress.optional(), started: z.boolean().optional(), readingMode: ReadingModeSchema.optional(), title: z.string(), chapter: z.string(), progress: z.number().int().min(0).max(100) });
const maximumEntries = 60;
let writes: Promise<void> = Promise.resolve();

function indexPath() { return path.join(app.getPath('userData'), 'recent-projects.json'); }

async function writeIndex(items: RecentProject[]) {
  const file = indexPath();
  const records = items.map(item => ({ ...item, filePath: storedBookPath(item.filePath) }));
  await fs.writeFile(file + '.tmp', JSON.stringify(records), 'utf8');
  await fs.rename(file + '.tmp', file);
}

async function readIndex(): Promise<RecentProject[]> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(indexPath(), 'utf8'));
    if (Array.isArray(raw)) return raw.slice(0, maximumEntries).flatMap(value => {
      const parsed = entry.safeParse(typeof value?.filePath === 'string'
        ? { ...value, filePath: resolveBookPath(value.filePath) } : value);
      return parsed.success ? [parsed.data] : [];
    });
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return [];
}

export async function listRecentProjects(): Promise<RecentProject[]> {
  await writes;
  return readIndex();
}

// A saved bookmark may already be in the project, in which case the local
// position override is discarded. Keep its timestamp for series selection.
function lastRead(item?: RecentProject, incoming?: string | null): string | undefined {
  let latest: string | undefined;
  for (const time of [item?.lastReadAt, item?.position?.timestamp, incoming]) {
    if (time && Date.parse(time) > (latest ? Date.parse(latest) : 0)) latest = time;
  }
  return latest;
}

export function rememberProject(filePath: string, project: Project): Promise<void> {
  const absolute = path.resolve(filePath);
  const key = bookPathKey(absolute);
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32);
  const item: RecentProject = { ...summarizeBook(project), recoveryKey: snapshotKey(project), id, filePath: absolute };
  const operation = writes.then(async () => {
    const recent = await readIndex();
    const previous = recent.find(book => book.id === id && book.recoveryKey === item.recoveryKey);
    if (item.series && previous?.series?.id===item.series.id) item.seriesRank=previous.seriesRank;
    item.lastReadAt = lastRead(previous, project.readingProgress.timestamp);
    if (previous?.position && newer(previous.position, project)) {
      Object.assign(item, summarizeBook({ ...project, readingProgress: previous.position }), { position: previous.position });
    }
    const next = [item, ...recent.filter(record => record.id !== id)].slice(0, maximumEntries);
    await writeIndex(next);
  });
  // The library is auxiliary. A failed index write may not block project I/O.
  writes = operation.catch(() => undefined);
  return writes;
}

function newer(position: Project['readingProgress'], book: Project) {
  return (Date.parse(position.timestamp ?? '') || 0) > (Date.parse(book.readingProgress.timestamp ?? '') || 0);
}

// Small, serialized position updates never rewrite a user's project or transfer its images.
export function rememberPosition(key: string, input: unknown, summary: unknown) {
  const position = ProjectSchema.shape.readingProgress.parse(input);
  const display = entry.pick({ chapter: true, progress: true, started: true }).parse(summary);
  const operation = writes.then(async () => {
    const items = await readIndex();
    const item = items.find(row => row.recoveryKey === key);
    if (!item) return false;
    const lastReadAt = lastRead(item, position.timestamp);
    if (lastReadAt && Date.parse(lastReadAt) > (Date.parse(position.timestamp ?? '') || 0)) return false;
    Object.assign(item, display, { position, lastReadAt, started: true });
    await writeIndex(items);
    return true;
  });
  writes = operation.then(() => undefined, () => undefined);
  return operation;
}

export async function withRecentPosition(saved: Project, recovery: Project | null) {
  const candidate = recovery ?? saved;
  const key = snapshotKey(saved);
  const position = (await listRecentProjects()).find(item => item.recoveryKey === key)?.position;
  if (!position || !newer(position, candidate) || !candidate.novel.paragraphs[position.paragraphIdx]) return recovery;
  const next = { ...candidate, readingProgress: position };
  if (sourceOffset(next) !== position.liveSourceStart || (position.furthestSourceStart ?? 0) >= saved.novel.fullText.length) return recovery;
  return !recovery && samePosition(saved, next) ? null : next;
}

// The renderer supplies an index ID, never a path. A file move additionally
// requires the identity shown at confirmation and a matching project on disk.
async function verifyTrashTarget(book: RecentProject, key: string) {
  const file = book.filePath;
  if (!key || key !== book.recoveryKey || !isProjectPath(file))
    throw new Error('无法确认项目文件，请仅将作品从书库移除。');
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || (/\.json$/i.test(file) && stat.size > PROJECT_MAX_FILE_SIZE_BYTES))
    throw new Error('找不到可移至回收站的项目文件。可以取消勾选，仅从书库移除。');
  try {
    await dispatchStorage({ kind: 'verifyShelfBook', file, key });
  } catch {
    throw new Error('文件已更换或无法验证，未移至回收站。请重新打开项目，或仅从书库移除。');
  }
  return stat;
}

export function removeFromShelf(id: string, trashKey?: string) {
  const operation = writes.then(async () => {
    const items = await readIndex();
    const book = items.find(item => item.id === id);
    if (!book) throw new Error('书库记录已变化，请刷新后重试。');
    const stat = trashKey === undefined ? null : await verifyTrashTarget(book, trashKey);
    await writeIndex(items.filter(item => item !== book));
    if (stat) {
      try {
        const current = await fs.lstat(book.filePath);
        if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev ||
            current.size !== stat.size || current.mtimeMs !== stat.mtimeMs)
          throw new Error('项目文件已变化。');
        await shell.trashItem(book.filePath);
      } catch {
        await writeIndex(items);
        throw new Error('无法移至系统回收站，作品仍在书库中。请检查文件是否被占用，或仅从书库移除。');
      }
    }
    return book.filePath;
  });
  writes = operation.then(() => undefined, () => undefined);
  return operation;
}

export function reorderSeries(seriesId:string, ids:string[]) {
  const operation=writes.then(async()=>{
    const items=await readIndex();
    const group=items.filter(b=>b.series?.id===seriesId);
    if(!group.length || group.length!==ids.length || new Set(ids).size!==ids.length ||
        group.some(b=>!ids.includes(b.id))) throw Error('系列成员已变化，请重新打开系列管理。');
    for(const item of group) item.seriesRank=ids.indexOf(item.id)+1;
    await writeIndex(items);
  });
  writes=operation.catch(()=>undefined);
  return operation;
}
