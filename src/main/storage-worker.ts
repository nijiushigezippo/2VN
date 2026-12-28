import { workerData, parentPort, Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { readFile } from 'node:fs/promises';
import { rememberMedia, acceptMedia, enableMedia, mapImages, mediaOf, registerImage, type MediaRecord } from './media-store';
import { type StorageJob } from './storage-bridge';
import { readSeriesDisk } from './series-storage';
import { loadSeriesSnapshot } from './series-source';
import { readProjectPoster, readProjectBundle, writeProjectBundle, readShelfPreview, readBundleKey } from './project-bundle';
import { WorkSnapshots, snapshotKey } from './work-snapshots';
import { validateProject } from '../shared/project-utils';
import { mergeSelectedCharacters } from '../shared/character-identity';
import { fingerprintCharacters } from '../shared/portrait-cutout';
import { dataUrlFromBase64 } from '../shared/asset-bundle';

const pool: Worker[] = [];
function fingerprints() {
  const workers = Math.max(1, Math.min(6, availableParallelism() - 2));
  const loads = Array<number>(workers).fill(0);
  let index = 0;
  return (buffer: SharedArrayBuffer, mime: string) => {
    const slot = loads.indexOf(Math.min(...loads));
    loads[slot] += buffer.byteLength;
    const worker = pool[slot] ??= new Worker(__filename, { workerData: { hash: true } }).setMaxListeners(16);
    return new Promise<string>((resolve, reject) => {
      const id = ++index;
      function finish() {
        loads[slot] -= buffer.byteLength;
        worker.off('message', done);
        worker.off('error', fail);
      }
      function fail(error: Error) { finish(); reject(error); }
      function done(result: { id: number; value: string }) {
        if (result.id !== id) return;
        finish();
        resolve(result.value);
      }
      worker.on('error', fail);
      worker.on('message', done);
      worker.postMessage({ id, buffer, mime });
    });
  };
}

async function run() {
  const { job, media, sessionId } = workerData as { job: StorageJob; media: MediaRecord[]; sessionId: string };
  enableMedia(sessionId, fingerprints());
  if ('project' in job || job.kind==='seriesDesk') acceptMedia(media);
  else rememberMedia(media, workerData.index);
  switch (job.kind) {
    case 'verifyShelfBook': {
      const key = /\.json$/i.test(job.file)
        ? snapshotKey(validateProject(JSON.parse(await readFile(job.file, 'utf8'))))
        : await readBundleKey(job.file);
      if (key !== job.key) throw new Error('项目文件与书库记录不匹配。');
      return null;
    }
    case 'poster': return readProjectPoster(job.file);
    case 'preview': return readShelfPreview(job.file,job.pin,job.recent);
    case 'seriesDesk': return readSeriesDisk(job);
    case 'seriesSource': return loadSeriesSnapshot(job);
    case 'open': {
      const raw = job.bundle ? await readProjectBundle(job.file) : JSON.parse(await readFile(job.file, 'utf8'));
      return mapImages(validateProject(raw), registerImage);
    }
    case 'resume': return new WorkSnapshots(job.root).read(job.key);
    case 'merge': return mergeSelectedCharacters(validateProject(job.project), job.choice);
    case 'save': await writeProjectBundle(job.file, validateProject(job.project), job.mode); return null;
  }
}

if (workerData.hash) {
  parentPort!.on('message', ({ id, buffer, mime }) => {
    const bytes = Buffer.from(buffer);
    const prefix = dataUrlFromBase64(mime, '');
    const input = Buffer.allocUnsafe(prefix.length + Math.ceil(bytes.length / 3) * 4);
    input.write(prefix, 0, 'ascii');
    input.write(bytes.toString('base64'), prefix.length, 'ascii');
    const value = fingerprintCharacters(input);
    parentPort!.postMessage({ id, value });
  });
} else {
  run().then(project => parentPort!.postMessage({ project, media: ['open', 'resume', 'seriesSource', 'seriesDesk'].includes(workerData.job.kind)
    ? mediaOf(project) : [] })).catch(error => parentPort!.postMessage({ error: error.message, code: error.code }))
    .finally(() => pool.forEach(worker => void worker.terminate()));
}
