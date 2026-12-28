import { promises as fs } from 'node:fs';
import { mediaInfo } from '../shared/media-ref';
import { Worker } from 'node:worker_threads';
import { cachedMedia, acceptMedia, mediaOf, type MediaRecord } from './media-store';
import type { Project, Series } from '../shared/schema';
import type { SeriesSourceJob } from './series-source';
import type { MergeChoice } from '../shared/character-identity';
import { randomBytes } from 'node:crypto';
import type { StoredPreview } from '../shared/shelf-preview';
import type { RecentProject } from '../shared/bookshelf';

import type { SeriesDiskJob } from './series-storage';
import type { SeriesResponse } from '../shared/series-library';

export type StorageJob =
  | SeriesDiskJob
  | SeriesSourceJob
  | { kind: 'verifyShelfBook'; file: string; key: string }
  | { kind: 'poster'; file:string }
  | { kind: 'preview'; file:string; pin:string; recent:Pick<RecentProject,'position'|'recoveryKey'> }
  | { kind: 'open'; file: string; bundle: boolean }
  | { kind: 'resume'; root: string; key: string }
  | { kind: 'save'; file: string; project: Project; mode: 'replace' | 'create' }
  | { kind: 'merge'; project: Project; choice: MergeChoice };

let script = '';
const sessionId = randomBytes(16).toString('hex');
// Persist only derived fingerprints, never image bytes or book metadata. The
// lookup key includes the SHA-256 recomputed from the file on every open.
let cacheFile: string | undefined;
let indexReady = Promise.resolve();
const index = new Map<string,string>();
let flush = Promise.resolve();
export function configureStorageWorker(entry: string, file?: string) {
  script = entry;
  cacheFile = file;
  if (!file) return;
  indexReady = (async () => {
    if ((await fs.stat(file)).size > 2_000_000) return;
    const rows = JSON.parse(await fs.readFile(file,'utf8'));
    if (Array.isArray(rows)) for (const row of rows.slice(-4096)) {
      if (Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string' &&
          /^image\/(png|jpeg|webp):[a-f0-9]{64}$/.test(row[0]) && /^src1-\d{1,9}-[a-f0-9]{28}$/.test(row[1])) index.set(row[0],row[1]);
    }
  })().catch(() => undefined);
}
function rememberFingerprints(records: MediaRecord[]) {
  const file = cacheFile;
  if (!file || !records.length) return;
  let changed = false;
  for (const asset of records) {
    const key = asset.mime + ':' + asset.hash;
    const fp = mediaInfo(asset.url)?.fingerprint;
    if (!fp || index.get(key) === fp) continue;
    index.set(key,fp);
    changed = true;
  }
  if (!changed) return;
  while (index.size > 4096) index.delete(index.keys().next().value!);
  flush = flush.then(async () => {
    const tmp = file + '.' + sessionId + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify([...index]));
      await fs.rename(tmp, file);
    } finally { await fs.unlink(tmp).catch(() => undefined); }
  }).catch(() => undefined);
}
export function storageEnabled() { return !!script; }

type StorageResult = SeriesResponse | Project | Series | Uint8Array | StoredPreview | null;
export function dispatchStorage(job: Extract<StorageJob, {kind:'save'|'verifyShelfBook'}>): Promise<null>;
export function dispatchStorage(job: Extract<StorageJob, {kind:'poster'}>): Promise<Uint8Array|null>;
export function dispatchStorage(job: Extract<StorageJob,{kind:'preview'}>): Promise<StoredPreview|null>;
export function dispatchStorage(job: SeriesDiskJob): Promise<SeriesResponse>;
export function dispatchStorage(job: SeriesSourceJob): Promise<Series>;
export function dispatchStorage(job: Exclude<StorageJob, {kind:'save'|'poster'|'preview'|'verifyShelfBook'|'seriesSource'|'seriesDesk'}>): Promise<Project>;
export async function dispatchStorage(job: StorageJob): Promise<StorageResult> {
  await indexReady;
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const shelf = job.kind==='poster' || job.kind==='preview' || job.kind==='verifyShelfBook';
    const media = job.kind==='seriesDesk' ? mediaOf(job.changes) : 'project' in job ? mediaOf(job.project) : shelf ? [] : cachedMedia();
    const worker = new Worker(script, { workerData: { job, sessionId, media, index: 'project' in job || shelf ? undefined : index } });
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error('项目处理线程意外退出 ' + code)));
    worker.once('message', (reply: { project: StorageResult; media: MediaRecord[]; error?: string; code?: string }) => {
      if (reply.error) return reject(Object.assign(new Error(reply.error), { code: reply.code }));
      acceptMedia(reply.media);
      rememberFingerprints(job.kind === 'save' ? media : reply.media);
      if (process.env.INKSCENE_PERF) console.info('[storage]', job.kind, Math.round(performance.now() - started), 'ms');
      resolve(reply.project);
    });
  });
}
