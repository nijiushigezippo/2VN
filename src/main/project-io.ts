import { bookPathKey, defaultBookPath } from './portable-profile';
import { PROJECT_EXTENSION, PROJECT_EXTENSIONS, PROJECT_SUFFIX, isProjectPath, isBundlePath, upgradedBundlePath } from '../shared/project-files';
import { dispatchStorage, storageEnabled } from './storage-bridge';
import { mapImages, mediaOf, originalImage } from './media-store';
import { copyInstanceId, snapshotKey } from './work-snapshots';
import { loadSeriesSnapshot, type SeriesSourceJob } from './series-source';
import { sequelSourceProblem } from '../shared/shelf-series';
import { projectInstance } from '../shared/reading-progress';
import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Project } from '../shared/schema';
import { validateProject, createProject } from '../shared/project-utils';
import { detectEncoding, decodeText } from '../shared/novel-parser';
import { packBackgroundImages } from '../shared/background-storage';
import {
  NOVEL_MAX_FILE_SIZE_BYTES,
  IMAGE_MAX_FILE_SIZE_BYTES,
  PROJECT_MAX_FILE_SIZE_BYTES,
  PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES
} from '../shared/constants';
import { isValidDataImageUrl } from '../shared/url-utils';
import { isProjectBundle, readProjectBundle, writeProjectBundle } from './project-bundle';
import { listRecentProjects, rememberProject } from './recent-projects';

let currentProjectPath: string | null = null;
let currentProjectId: string | null = null;
let activeKey: string | null = null;
export function currentRecoveryKey(instance: string) { return currentProjectId === instance ? activeKey : null; }

export function getCurrentProjectPath(): string | null { return currentProjectPath; }
export function setCurrentProjectPath(p: string | null): void { currentProjectPath = p; currentProjectId=null; }

export async function pickNovelFile(encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be'): Promise<Project | null> {
  const result = await dialog.showOpenDialog({
    title: '选择小说文件',
    filters: [{ name: '文本文件', extensions: ['txt'] }, { name: '所有文件', extensions: ['*'] }],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  if((await fs.stat(filePath)).size>NOVEL_MAX_FILE_SIZE_BYTES) throw new Error('小说文件超过 10MB 限制');
  const buf = await fs.readFile(filePath);
  if (buf.length > NOVEL_MAX_FILE_SIZE_BYTES) {
    throw new Error(`文件过大，限制 ${NOVEL_MAX_FILE_SIZE_BYTES} 字节`);
  }
  const enc = encoding === 'auto' ? detectEncoding(new Uint8Array(buf)) : encoding;
  const text = decodeText(new Uint8Array(buf), enc);
  const title = path.basename(filePath, path.extname(filePath));
  const project = createProject(text, title, enc);
  // Picking a novel is provisional until the mode dialog is confirmed.
  return validateProject(project);
}

function isJsonProjectPath(filePath: string): boolean {
  return /\.json$/i.test(filePath);
}

async function saveBundle(file: string, project: Project, mode: 'create' | 'replace' = 'replace') {
  if (storageEnabled()) await dispatchStorage({ kind: 'save', file, project, mode });
  else await writeProjectBundle(file, project, mode);
}

async function writeLegacyJsonProject(filePath: string, project: Project): Promise<'saved' | 'oversize'> {
  const media = mediaOf(project);
  if (media.reduce((n, m) => n + Math.ceil(m.bytes.byteLength / 3) * 4, 0) > PROJECT_MAX_FILE_SIZE_BYTES) return 'oversize';
  const exportData: Record<string, unknown> = { ...packBackgroundImages(media.length
    ? mapImages(structuredClone(project), originalImage) : project) };
  // Ensure no secrets in export (defense in depth - project shouldn't contain keys anyway)
  delete exportData.apiKey;
  delete exportData.keys;
  const serialized = JSON.stringify(exportData, null, 2);
  if (Buffer.byteLength(serialized) > PROJECT_MAX_FILE_SIZE_BYTES) return 'oversize';
  const tmpPath = filePath + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmpPath, serialized, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(tmpPath, filePath);
    return 'saved';
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

async function upgradeLegacyProject(original: string, project: Project): Promise<string | null> {
  const target = upgradedBundlePath(original);
  try {
    await saveBundle(target, project, 'create');
    return target;
  } catch (error) {
    // 不支持硬链接的卷也走显式另存为，绝不在自动升级时替换目标文件。
    if (!['EEXIST', 'ENOTSUP', 'EPERM', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  const result = await dialog.showSaveDialog({
    title: '旧版 JSON 已超出容量，无法自动创建同名项目，请另存为',
    defaultPath: target.slice(0,-PROJECT_SUFFIX.length) + '-升级' + PROJECT_SUFFIX,
    filters: [{ name: '2VN 项目（单文件）', extensions: [PROJECT_EXTENSION] }]
  });
  if (result.canceled || !result.filePath) return null;
  if (!isBundlePath(result.filePath)) throw new Error('请选择 .2VN 单文件项目路径。');
  await saveBundle(result.filePath, project);
  return result.filePath;
}

export async function openProjectFile(stage = false): Promise<(Opened & { token?: string }) | null> {
  const result = await dialog.showOpenDialog({
    title: '打开项目',
    filters: [
      { name: '2VN 项目（含旧版）', extensions: PROJECT_EXTENSIONS },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return readProjectFile(result.filePaths[0], stage);
}

export async function openRecentProject(id: string, stage = false): Promise<Opened & { token?: string }> {
  const item = (await listRecentProjects()).find(record => record.id === id);
  if (!item) throw new Error('书架上找不到该项目。可以通过「打开项目」重新选择文件。');
  try {
    return await readProjectFile(item.filePath, stage);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error('项目文件可能已移动。请用「打开项目」选择新位置。');
    throw error;
  }
}

type Opened = { project: Project; filePath: string };
let staged: (Opened & { token: string }) | undefined;

async function activate({ project, filePath }: Opened) {
  currentProjectPath = filePath;
  currentProjectId = projectInstance(project);
  activeKey = snapshotKey(project);
  await rememberProject(filePath, project);
}

// Only a main-process file picker / validated shelf entry can bind a writable path.
export async function resolveOpen(token: string, accept: boolean) {
  if (!staged || staged.token !== token) throw new Error('打开请求已失效。');
  const selected = staged;
  staged = undefined;
  if (accept) await activate(selected);
}

// Before v0.10 two physical files could contain the same id. Preserve a moved file's
// identity, but keep a second existing file separate even before its first explicit save.
async function isolateCopy(project: Project, filePath: string) {
  const recent = await listRecentProjects();
  const original = snapshotKey(project);
  const current = recent.find(entry => !path.relative(entry.filePath, filePath));
  if (current?.recoveryKey === original) return project;
  const instanceId = copyInstanceId(original, bookPathKey(filePath));
  const copy = { ...project, instanceId };
  if (current?.recoveryKey === snapshotKey(copy)) return copy;
  const other = recent.find(entry => entry.recoveryKey === original && path.relative(entry.filePath, filePath));
  if (other && (await fs.stat(other.filePath).catch(() => null))?.isFile()) return copy;
  return project;
}

async function readProjectFile(filePath: string, stage: boolean): Promise<Opened & { token?: string }> {
  const project = await loadBook(filePath);
  staged = undefined;
  if (stage) {
    staged = { project, filePath, token: randomUUID() };
    return staged;
  }
  await activate({ project, filePath });
  return { project, filePath };
}

// Looking up a prequel must not rebind the current Save path or staged recovery.
export async function readSeriesSource(id:string) {
  const books = await listRecentProjects();
  const entry = books.find(item=>item.id===id);
  if (!entry?.series || !entry.recoveryKey) throw Error('请先保存前卷并刷新书架。');
  const problem = sequelSourceProblem(books, entry);
  if (problem) throw Error(problem);
  try {
    const job: SeriesSourceJob = {
      kind: 'seriesSource', file: entry.filePath, bundle: await checkBookFormat(entry.filePath),
      pathKey: bookPathKey(entry.filePath), recoveryKey: entry.recoveryKey, series: entry.series
    };
    return await (storageEnabled() ? dispatchStorage(job) : loadSeriesSnapshot(job));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw Error('未找到前卷文件，请用「打开项目」重新选择前卷。');
    throw error;
  }
}

async function checkBookFormat(filePath:string) {
  const size = (await fs.stat(filePath)).size;
  const bundle = await isProjectBundle(filePath);
  if (bundle && size > PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES) throw new Error('项目 bundle 超过 4GB 限制');
  if (!bundle && size > PROJECT_MAX_FILE_SIZE_BYTES) throw new Error('旧版 JSON 项目超过 256MB 限制，请使用 .2VN 单文件项目。');
  return bundle;
}

async function loadBook(filePath:string) {
  const bundle = await checkBookFormat(filePath);
  const data = storageEnabled() ? await dispatchStorage({ kind: 'open', file: filePath, bundle })
    : validateProject(bundle ? await readProjectBundle(filePath) : JSON.parse(await fs.readFile(filePath, 'utf-8')));
  return isolateCopy(data, filePath);
}

export async function saveProjectFile(project: Project, saveAs: boolean = false): Promise<{ filePath: string; instanceId?: string } | null> {
  let validated = validateProject(project);
  let filePath = saveAs || currentProjectId !== projectInstance(validated) ? null : currentProjectPath;
  const existingPath = filePath;
  let appendSuffix = false;
  if (!filePath) {
    const result = await dialog.showSaveDialog({
      title: '保存项目',
      defaultPath: defaultBookPath(`${(validated.name || 'project').replace(/[<>:"/\\|?*]/g,'_').slice(0,100)}${PROJECT_SUFFIX}`),
      filters: [
        { name: '2VN 项目（单文件）', extensions: [PROJECT_EXTENSION] },
        { name: '旧版 JSON 项目', extensions: ['json'] }
      ]
    });
    if (result.canceled || !result.filePath) return null;
    // A suffix added outside the system dialog did not get an overwrite prompt.
    appendSuffix = !isProjectPath(result.filePath);
    filePath = result.filePath + (appendSuffix ? PROJECT_SUFFIX : '');
  }
  const originalInstance = validated.instanceId;
  if (saveAs && (!currentProjectPath || path.relative(currentProjectPath, filePath) !== '')) {
    validated = { ...validated, instanceId: randomUUID() };
  } else if (!existingPath) {
    validated = await isolateCopy(validated, filePath);
  }
  const fork = originalInstance !== validated.instanceId;
  if (isJsonProjectPath(filePath)) {
    if (await writeLegacyJsonProject(filePath, validated) === 'oversize') {
      if (!existingPath) throw new Error('旧版 JSON 项目超过 256MB，请保存为 .2VN 单文件项目。');
      filePath = await upgradeLegacyProject(existingPath, validated);
      if (!filePath) return null;
    }
  } else {
    await saveBundle(filePath, validated, appendSuffix ? 'create' : 'replace');
  }
  await activate({ project: validated, filePath });
  return { filePath, ...(fork && { instanceId: validated.instanceId }) };
}

export async function pickImageFile(): Promise<{ dataUrl: string } | null> {
  const result = await dialog.showOpenDialog({
    title: '选择图片',
    filters: [
      { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  if((await fs.stat(filePath)).size>IMAGE_MAX_FILE_SIZE_BYTES) throw new Error('图片超过 32MB 限制');
  const buf = await fs.readFile(filePath);
  const maxSize = IMAGE_MAX_FILE_SIZE_BYTES;
  if (buf.length > maxSize) throw new Error(`图片过大，限制 ${maxSize} 字节`);
  const ext = path.extname(filePath).toLowerCase();
  let mime = 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') mime = 'image/jpeg';
  else if (ext === '.webp') mime = 'image/webp';
  const b64 = buf.toString('base64');
  const dataUrl=`data:${mime};base64,${b64}`;
  if(!isValidDataImageUrl(dataUrl)) throw new Error('请选择有效的 PNG/JPEG/WebP 图片');
  return { dataUrl };
}
