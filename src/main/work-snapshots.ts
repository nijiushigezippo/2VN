import { dispatchStorage, storageEnabled } from './storage-bridge';
import { readMediaRows, mediaRecord, loadBytes } from './media-store';
import { z } from 'zod';
import { INDEX_LIMIT } from '../shared/checkpoint';
import { projectInstance } from '../shared/reading-progress';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dehydrateProjectAssets, hydrateProjectAssets, base64OfDataImage, dataUrlFromBase64 } from '../shared/asset-bundle';
import { validateProject } from '../shared/project-utils';
import type { Project } from '../shared/schema';

export function snapshotKey(project: Project) {
  return createHash('sha256').update(projectInstance(project)).update('\0').update(project.novel.fullText).digest('hex');
}

// Unsaved physical copies of older projects can share the original file ID.
// The main process supplies its normalized path key, including portable paths.
export function copyInstanceId(original: string, normalizedPath: string) {
  const hex = createHash('sha256').update(original).update(normalizedPath).digest('hex');
  return [hex.slice(0,8), hex.slice(8,12), '4' + hex.slice(13,16), '8' + hex.slice(17,20), hex.slice(20,32)].join('-');
}

function digest(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }

async function atomicWrite(file: string, data: string | Buffer) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, data, { flag: 'wx' });
    await fs.rename(temp, file);
  } finally { await fs.unlink(temp).catch(() => undefined); }
}

// Each book has its own private directory. Write immutable image blobs first, then atomically
// replace the metadata. A partial write leaves the previous checkpoint usable.
const transferSchema = z.object({
  project: z.record(z.unknown()), base: z.string().optional(),
  assets: z.array(z.object({ id: z.string(), dataUrl: z.string().optional(), previous: z.string().optional() }))
});

export class WorkSnapshots {
  private hashes = new Map<string, string>();
  private base?: { token: string; key: string; urls: Map<string, string>; checked: Set<string> };

  saveChanges(input: unknown) {
    return this.enqueue(async () => {
      const data = transferSchema.parse(input);
      const prior = data.base && this.base?.token === data.base ? this.base : undefined;
      if (data.base && !prior) return null;
      const urls = new Map<string, string>();
      const keep = new Map<string, string>();
      let size = 0;
      for (const asset of data.assets) {
        const url = asset.previous ? prior?.urls.get(asset.previous) : asset.dataUrl;
        if (!url || urls.has(asset.id)) throw new Error('恢复点图片引用失效');
        urls.set(asset.id, url);
        if ((size += url.length) <= INDEX_LIMIT) keep.set(asset.id, url);
      }
      const checked = new Set<string>();
      const project = validateProject(hydrateProjectAssets(data.project, id => {
        const url = urls.get(id);
        if (!url) throw new Error('恢复点缺少图片');
        return url;
      }), { known: prior?.checked ?? new Set<string>(), checked });
      const key = snapshotKey(project);
      if (prior && prior.key !== key) return null;
      await this.write(project, key);
      const token = randomUUID();
      this.base = { token, key, urls: keep, checked: new Set([...keep.values()].filter(url => checked.has(url))) };
      return { token, key, name: project.name, updatedAt: project.updatedAt };
    });
  }

  private queue = Promise.resolve();
  constructor(private root: string) {}
  directory(key: string) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('无效的恢复编号');
    return path.join(this.root, key);
  }
  private enqueue<T>(task: () => Promise<T>) {
    const operation = this.queue.then(task);
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  // Serialize the final rename/undo with automatic saves. Never reuse a delta
  // token based on a manifest that was replaced outside saveChanges.
  withSeriesLock<T>(keys:string[], task:()=>Promise<T>) {
    return this.enqueue(async()=>{
      try { return await task(); }
      finally {
        if(this.base && keys.includes(this.base.key))this.base=undefined;
      }
    });
  }
  save(project: Project) {
    return this.enqueue(() => this.write(project, snapshotKey(project)));
  }
  // The series worker has verified these immutable blobs in load(). Keep the
  // old directory intact until every book in the batch has been staged.
  async stageSeries(project:Project,key:string,destination:string,verified:Set<string>) {
    if(snapshotKey(project)!==key)throw Error('恢复文件与项目不匹配');
    await fs.mkdir(destination);
    await this.write(project,key,destination,verified);
  }
  private async write(project: Project, key: string, directory=this.directory(key), verified?:Set<string>) {
      await fs.mkdir(directory, { recursive: true });
      const data = dehydrateProjectAssets(project, this.hashes);
      const hashes = new Map<string, string>();
      let size = 0;
      const assets: { id: string; hash: string; mime: string }[] = [];
      const written = new Set(await fs.readdir(directory));
      for (const item of data.assets) {
        const media = mediaRecord(item.dataUrl);
        let hash = media?.hash ?? this.hashes.get(item.dataUrl);
        if (!hash || !written.has(hash)) {
          const bytes = media ? Buffer.from(media.bytes) : Buffer.from(base64OfDataImage(item.dataUrl).base64, 'base64');
          hash = media?.hash ?? digest(bytes);
          if (!written.has(hash)) {
            const target=path.join(directory,hash);
            if(verified?.has(hash)) {
              await fs.link(path.join(this.directory(key),hash),target).catch(()=>atomicWrite(target,bytes));
            } else await atomicWrite(target,bytes);
          }
        }
        if ((size += item.dataUrl.length) <= INDEX_LIMIT) hashes.set(item.dataUrl, hash);
        assets.push({ id: item.id, hash, mime: item.mime });
      }
      await atomicWrite(path.join(directory, 'project.json'), JSON.stringify({ project: data.project, assets }));
      await atomicWrite(path.join(directory, 'summary.json'), JSON.stringify({ name: project.name, updatedAt: project.updatedAt }));
      // Only collect files left behind by old snapshots after committing the new manifest.
      const keep = new Set(assets.map(asset => asset.hash));
      for (const file of written) {
        if (/^[a-f0-9]{64}$/.test(file) && !keep.has(file))
          await fs.unlink(path.join(directory, file)).catch(() => undefined);
      }
      this.hashes = hashes;
  }
  forget(key: string) {
    return this.enqueue(async () => {
      const directory = this.directory(key);
      if (this.base?.key === key) { this.base = undefined; this.hashes.clear(); }
      if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('无效的恢复目录');
      for (const file of await fs.readdir(directory)) {
        if (/^(?:[a-f0-9]{64}|project\.json|summary\.json)(?:\.[a-f0-9-]{36}\.tmp)?$/.test(file))
          await fs.unlink(path.join(directory, file));
      }
      await fs.rmdir(directory);
    });
  }
  async list() {
    await this.queue;
    const files = await fs.readdir(this.root).catch(() => [] as string[]);
    const entries = await Promise.all(files.filter(f => /^[a-f0-9]{64}$/.test(f)).map(async key => {
      const meta = await fs.readFile(path.join(this.directory(key), 'summary.json'),'utf8').then(s => JSON.parse(s)).catch(() => null);
      if (typeof meta?.name !== 'string' || typeof meta.updatedAt !== 'string') return [];
      return [{ key, name: String(meta.name), updatedAt: String(meta.updatedAt) }];
    }));
    return entries.flat().sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  read(key: string) {
    return this.enqueue(() => storageEnabled() ? dispatchStorage({ kind: 'resume', root: this.root, key }) : this.load(key));
  }
  async load(key: string, verified?:Set<string>) {
    const directory = this.directory(key);
    const data = JSON.parse(await fs.readFile(path.join(directory, 'project.json'), 'utf8'));
    const urls = new Map<string, string>();
    await readMediaRows(data.assets, async ({id, hash, mime}: {id:string; hash:string; mime:string}) => {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('无效的资产标识');
      const source=path.join(directory,hash);
      if (verified && !(await fs.lstat(source)).isFile())throw Error('恢复图片不是常规文件');
      const bytes = await fs.readFile(source);
      if (digest(bytes) !== hash) throw new Error('恢复图片校验失败');
      verified?.add(hash);
      urls.set(id, await loadBytes(bytes, mime, hash));
    });
    const project = validateProject(hydrateProjectAssets(data.project, id => {
      const url = urls.get(id);
      if (!url) throw new Error('恢复文件缺少图片');
      return url;
    }));
    if (snapshotKey(project) !== key) throw new Error('恢复文件与项目不匹配');
    return project;
  }
}
