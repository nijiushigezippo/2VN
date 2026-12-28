import { createHash, randomBytes } from 'node:crypto';
import { MEDIA_PREFIX, setMediaValidator } from '../shared/media-ref';
import { assetSourceFingerprint } from '../shared/portrait-cutout';
import { IMAGE_MAX_FILE_SIZE_BYTES } from '../shared/constants';
import { dataUrlFromBase64 } from '../shared/asset-bundle';
import { isValidDataImageUrl } from '../shared/url-utils';

export type MediaRecord = { url: string; bytes: SharedArrayBuffer; hash: string; mime: string };
const assets = new Map<string, MediaRecord>();
const byHash = new Map<string, MediaRecord>();
let nonce = randomBytes(16).toString('hex');
let enabled = false;
type Fingerprint = (bytes: SharedArrayBuffer, mime: string) => Promise<string>;
let calculate: Fingerprint | undefined;
export function enableMedia(session?: string, hash?: Fingerprint) {
  if (session) nonce = session;
  calculate = hash;
  enabled = true;
  setMediaValidator(url => assets.has(url));
}
export function acceptMedia(items: MediaRecord[]) {
  for (const item of items) {
    assets.set(item.url, item);
    byHash.set(item.hash, item);
  }
}
// A worker may reuse already verified immutable bytes only after hashing the new input.
let known = new Map<string, MediaRecord>();
let fingerprints: ReadonlyMap<string,string> | undefined;
export function rememberMedia(cache: MediaRecord[], index?: ReadonlyMap<string,string>) {
  fingerprints = index;
  known = new Map(cache.map(record => [record.hash, record]));
}
export function cachedMedia() { return Array.from(byHash.values()); }
export function mediaRecord(url: string) {
  return assets.get(url);
}

export function mediaOf(input: unknown) {
  const result = new Set<MediaRecord>();
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const row = value as Record<string, unknown>;
    if (typeof row.dataUrl === 'string' && row.dataUrl.startsWith(MEDIA_PREFIX)) {
      const asset = mediaRecord(row.dataUrl);
      if (!asset) throw new Error('图片资源引用已失效，请重新打开作品。');
      result.add(asset);
    }
    for (const item of Object.values(row)) visit(item);
  }
  visit(input);
  return Array.from(result);
}

export function dropUnusedMedia(retain: Set<string>) {
  const candidates = [...assets].filter(([url]) => !retain.has(url));
  return () => {
    for (const [url, asset] of candidates) {
      if (assets.get(url) !== asset) continue;
      assets.delete(url);
      if (byHash.get(asset.hash) === asset) byHash.delete(asset.hash);
    }
  };
}

// Bound in-flight reads and refill each slot separately. Large portraits must
// not delay the next group of small images. Drain reads before closing a file.
export async function readMediaRows<T>(rows: T[], read: (row: T) => Promise<void>) {
  if (!Array.isArray(rows)) throw new Error('无效的图片清单。');
  let next = 0;
  let failure: { error: unknown } | undefined;
  async function consume() {
    while (!failure && next < rows.length) {
      try { await read(rows[next++]); }
      catch (error) { failure ??= { error }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, rows.length) }, consume));
  if (failure) throw failure.error;
}

export async function loadBytes(bytes: Buffer, mime: string, hash: string) {
  const prior = known.get(hash);
  if (prior && prior.mime === mime && prior.bytes.byteLength === bytes.length) {
    acceptMedia([prior]);
    return prior.url;
  }
  if (!calculate || bytes.length < 32768 || bytes.length > IMAGE_MAX_FILE_SIZE_BYTES || byHash.has(hash))
    return registerBytes(bytes, mime, hash);
  const shared = new SharedArrayBuffer(bytes.length);
  new Uint8Array(shared).set(bytes);
  const cached = fingerprints?.get(mime + ':' + hash);
  const length = dataUrlFromBase64(mime,'').length + Math.ceil(bytes.length / 3) * 4;
  const fingerprint = cached?.startsWith('src1-' + length + '-') ? cached : await calculate(shared, mime);
  return registerBytes(bytes, mime, hash, fingerprint, shared);
}

export function registerBytes(bytes: Buffer, mime: string, hash: string, fingerprint?: string, memory?: SharedArrayBuffer) {
  if (!enabled || bytes.length < 32768) return dataUrlFromBase64(mime, bytes.toString('base64'));
  const existing = byHash.get(hash);
  if (existing && existing.mime === mime) {
    // A just-imported copy must survive an older scheduled book cleanup.
    acceptMedia([{ ...existing }]);
    return existing.url;
  }
  const valid = mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    : mime === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : mime === 'image/webp' && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP';
  if (!valid || bytes.length > IMAGE_MAX_FILE_SIZE_BYTES) throw new Error('项目图片格式或大小不正确。');
  const id = fingerprint ?? assetSourceFingerprint(dataUrlFromBase64(mime, bytes.toString('base64')));
  const url = [MEDIA_PREFIX + nonce, hash, mime.slice(6), bytes.length, id].join('/');
  const shared = memory ?? new SharedArrayBuffer(bytes.length);
  if (!memory) new Uint8Array(shared).set(bytes);
  acceptMedia([{ url, bytes: shared, mime, hash }]);
  return url;
}

export function registerImage(url: string) {
  if (!enabled || url.length < 43690 || !url.startsWith('data:image/') || !isValidDataImageUrl(url)) return url;
  const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  const mime = url.slice(5, url.indexOf(';'));
  return registerBytes(bytes, mime, createHash('sha256').update(bytes).digest('hex'));
}

export function originalImage(url: string) {
  const asset = assets.get(url);
  if (asset) return dataUrlFromBase64(asset.mime, Buffer.from(asset.bytes).toString('base64'));
  if (url.startsWith(MEDIA_PREFIX)) throw new Error('找不到当前图片资源。');
  return url;
}

// Input is a fresh, owned object (never a live renderer state tree).
export function mapImages<T>(input: T, transform: (url: string) => string): T {
  if (!input || typeof input !== 'object') return input;
  for (const [key, item] of Object.entries(input)) {
    if (key === 'dataUrl' && typeof item === 'string') (input as Record<string,unknown>)[key] = transform(item);
    else if (item && typeof item === 'object') mapImages(item, transform);
  }
  return input;
}
