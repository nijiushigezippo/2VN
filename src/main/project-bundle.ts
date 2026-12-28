import { planShelfPreview, type PreviewSource, type StoredPreview } from '../shared/shelf-preview';
import type { Project, VisualAsset } from '../shared/schema';
import type { RecentProject } from '../shared/bookshelf';
import { snapshotKey } from './work-snapshots';
import { sourceOffset } from '../shared/reading-progress';
import { sceneAssetIssue } from '../shared/scene-asset-quality';
import { readMediaRows, mediaRecord, loadBytes } from './media-store';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import {
  BUNDLE_MAGIC,
  BUNDLE_VERSION,
  base64OfDataImage,
  dataUrlFromBase64,
  dehydrateProjectAssets,
  hydrateProjectAssets,
  type BundleAssetRecord,
  type BundleManifest
} from '../shared/asset-bundle';
import { IMAGE_MAX_FILE_SIZE_BYTES, PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES } from '../shared/constants';

const MAGIC_BYTES = Buffer.from(BUNDLE_MAGIC, 'utf8');
const HEADER_BYTES = MAGIC_BYTES.length + 4;

async function readExact(handle: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const result = await handle.read(buffer, read, length - read, position + read);
    if (result.bytesRead <= 0) throw new Error('项目文件提前结束，资产数据不完整。');
    read += result.bytesRead;
  }
  return buffer;
}

function assetBuffer(dataUrl: string): { mime: string; bytes: Buffer } {
  const media = mediaRecord(dataUrl);
  if (media) return { mime: media.mime, bytes: Buffer.from(media.bytes) };
  const { mime, base64 } = base64OfDataImage(dataUrl);
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length) throw new Error('项目资产为空。');
  return { mime, bytes };
}

async function writeExact(handle: fs.FileHandle, data: Buffer, position: number): Promise<number> {
  let written = 0;
  while (written < data.length) {
    const { bytesWritten } = await handle.write(data, written, data.length - written, position + written);
    if (bytesWritten <= 0) throw new Error('项目写入未完成，请检查磁盘空间。');
    written += bytesWritten;
  }
  return position + written;
}

/**
 * 原子写入单文件 bundle。
 * 第一遍只计算摘要/长度，第二遍再逐张解码写入，避免把所有图片 Buffer 同时留在内存。
 */
export async function writeProjectBundle(filePath: string, project: unknown, mode: 'replace' | 'create' = 'replace'): Promise<void> {
  const dehydrated = dehydrateProjectAssets(project);
  const records: BundleAssetRecord[] = [];
  let offset = 0;
  for (const entry of dehydrated.assets) {
    const { mime, bytes } = assetBuffer(entry.dataUrl);
    records.push({
      id: entry.id,
      mime,
      sha256: mediaRecord(entry.dataUrl)?.hash ?? createHash('sha256').update(bytes).digest('hex'),
      offset,
      length: bytes.length
    });
    offset += bytes.length;
  }
  const manifest: BundleManifest = {
    version: BUNDLE_VERSION,
    project: dehydrated.project,
    assets: records
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (manifestBytes.length >= 0xffffffff) throw new Error('项目清单过大，无法保存。');
  const expected = HEADER_BYTES + manifestBytes.length + offset;
  if (expected > PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES) throw new Error('项目资产超过单文件上限。');
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx');
  try {
    try {
      const header = Buffer.alloc(HEADER_BYTES);
      MAGIC_BYTES.copy(header);
      header.writeUInt32LE(manifestBytes.length, MAGIC_BYTES.length);
      let position = await writeExact(handle, header, 0);
      position = await writeExact(handle, manifestBytes, position);
      for (const entry of dehydrated.assets) {
        position = await writeExact(handle, assetBuffer(entry.dataUrl).bytes, position);
      }
      if (position !== expected || (await handle.stat()).size !== expected) throw new Error('项目写入长度校验失败。');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // 自动升级时只允许创建新文件，避免检查路径后又被其他保存操作占用。
    if (mode === 'create') await fs.link(temporary, filePath);
    else await fs.rename(temporary, filePath);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

export async function isProjectBundle(filePath: string): Promise<boolean> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, 'r');
    const head = await readExact(handle, 0, MAGIC_BYTES.length);
    return head.equals(MAGIC_BYTES);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

type BundlePicture = Omit<VisualAsset,'dataUrl'> & {bundleRef:string};
type Reader = (picture?:BundlePicture|null)=>Promise<Uint8Array|null>;

// Read the directory plus the requested image only. No full project hydration on hover.
export function readSeriesThumb(file:string,series:string,key:string,actor:string) {
  return withShelfFile(file,async(raw,read)=>{
    const source=raw as unknown as Project;
    if(source.series?.id!==series || snapshotKey(source)!==key)return null;
    const asset=source.characters.find(c=>c.id===actor)?.basePortrait;
    if(!asset)return null;
    return await read((asset.cutout ?? asset) as unknown as BundlePicture);
  });
}
async function withShelfFile<T>(file:string, visit:(book:PreviewSource<BundlePicture>, read:Reader)=>Promise<T|null>):Promise<T|null> {
  const handle = await fs.open(file, 'r');
  try {
    const {size} = await handle.stat();
    const head = await readExact(handle,0,HEADER_BYTES);
    if (!head.subarray(0,MAGIC_BYTES.length).equals(MAGIC_BYTES) || size>PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES) return null;
    const length = head.readUInt32LE(MAGIC_BYTES.length);
    if(length>64*1024*1024 || length+HEADER_BYTES>size) return null;
    const manifest: BundleManifest = JSON.parse((await readExact(handle,HEADER_BYTES,length)).toString('utf8'));
    const book = manifest.project as unknown as PreviewSource<BundlePicture>;
    if(manifest.version !== BUNDLE_VERSION || !Array.isArray(book?.scenes) || !Array.isArray(manifest.assets)) return null;
    const read:Reader=async picture=>{
      const ref = picture?.bundleRef;
      if(typeof ref!=='string') return null;
      const asset = manifest.assets.find(a=>a.id===ref);
      if (!asset || !['image/jpeg','image/png','image/webp'].includes(asset.mime) ||
          !Number.isSafeInteger(asset.offset) || asset.offset<0 || !Number.isSafeInteger(asset.length) ||
          asset.length<=0 || asset.length>IMAGE_MAX_FILE_SIZE_BYTES || HEADER_BYTES+length+asset.offset+asset.length>size) return null;
      const bytes = await readExact(handle,HEADER_BYTES+length+asset.offset,asset.length);
      if (createHash('sha256').update(bytes).digest('hex')!==asset.sha256) return null;
      const project=manifest.project as unknown as Project;
      if (project.sceneAssetIssues && Object.keys(project.sceneAssetIssues).length &&
          sceneAssetIssue(project,{ dataUrl:dataUrlFromBase64(asset.mime,bytes.toString('base64')) })) return null;
      return bytes;
    };
    return await visit(book,read);
  } finally { await handle.close(); }
}

export function readProjectPoster(file:string) {
  return withShelfFile(file, (book,read)=>read(planShelfPreview(book).poster));
}

// Check the identity of a shelf entry without decoding or loading its artwork.
export function readBundleKey(file: string) {
  return withShelfFile(file, async book => snapshotKey(book as Project));
}

export function readShelfPreview(file:string, pin:string, recent:Pick<RecentProject,'recoveryKey'|'position'>):Promise<StoredPreview|null> {
  return withShelfFile<StoredPreview>(file,async (book,read)=>{
    const {position,recoveryKey}=recent;
    if (position && recoveryKey && Date.parse(position.timestamp??'') > (Date.parse(book.readingProgress.timestamp??'')||0) &&
        book.novel.paragraphs[position.paragraphIdx] && snapshotKey(book as Project)===recoveryKey &&
        (position.furthestSourceStart??0)<book.novel.fullText.length &&
        sourceOffset({...book,readingProgress:position} as Project)===position.liveSourceStart) {
      book.readingProgress=position;
    }
    const {info,image,cover}=planShelfPreview(book,pin);
    let bytes=await read(image);
    if (!bytes && cover && image!==cover) {
      bytes=await read(cover);
      info.selected='cover';
      info.x=info.y=.5;
    }
    return {...info,bytes:bytes??undefined};
  });
}

// A scoped reader (series import) supplies a projection of the manifest. Keep
// directory validation and the checksum/identity checks for every selected image
// identical to a full open. Missing selected references still fail hydration.
export async function readProjectBundle(
  filePath: string,
  projectFields?: (project: Record<string, unknown>) => Record<string, unknown>
): Promise<unknown> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    if (size > PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES) throw new Error('项目资产超过单文件上限。');
    const head = await readExact(handle, 0, MAGIC_BYTES.length);
    if (!head.equals(MAGIC_BYTES)) throw new Error('无法识别 2VN 项目文件。');
    const lengthBytes = await readExact(handle, MAGIC_BYTES.length, 4);
    const manifestLength = lengthBytes.readUInt32LE(0);
    if (HEADER_BYTES + manifestLength > size) throw new Error('项目清单不完整。');
    const manifestBytes = await readExact(handle, HEADER_BYTES, manifestLength);
    let manifest: BundleManifest;
    try {
      manifest = JSON.parse(manifestBytes.toString('utf8')) as BundleManifest;
    } catch {
      throw new Error('项目 bundle 清单损坏。');
    }
    if (manifest.version !== BUNDLE_VERSION || !manifest.project || !Array.isArray(manifest.assets)) {
      throw new Error('项目 bundle 版本不受支持。');
    }
    const project = projectFields ? projectFields(manifest.project) : manifest.project;
    const needed = projectFields ? new Set<string>() : undefined;
    if (needed) hydrateProjectAssets(project, id => { needed.add(id); return ''; });
    const dataUrls = new Map<string, string>();
    const assetBase = HEADER_BYTES + manifestLength;
    const ids = new Set<string>();
    let total = 0;
    await readMediaRows(manifest.assets, async asset => {
      if (!asset || typeof asset.id !== 'string' || typeof asset.mime !== 'string' ||
          !Number.isSafeInteger(asset.offset) || asset.offset < 0 ||
          !Number.isSafeInteger(asset.length) || asset.length <= 0 || assetBase + asset.offset + asset.length > size) {
        throw new Error('项目 bundle 资产清单无效。');
      }
      if (ids.has(asset.id) || (total += asset.length) > size - assetBase || asset.length > IMAGE_MAX_FILE_SIZE_BYTES)
        throw new Error('项目资产 ID 重复或长度异常。');
      ids.add(asset.id);
      if (needed && !needed.has(asset.id)) return;
      const bytes = await readExact(handle, assetBase + asset.offset, asset.length);
      if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
        throw new Error('项目 bundle 资产校验失败。');
      }
      dataUrls.set(asset.id, await loadBytes(bytes, asset.mime, asset.sha256));
    });
    return hydrateProjectAssets(project, id => {
      const dataUrl = dataUrls.get(id);
      if (!dataUrl) throw new Error('项目 bundle 缺少资产引用。');
      return dataUrl;
    });
  } finally {
    await handle.close().catch(() => {});
  }
}
