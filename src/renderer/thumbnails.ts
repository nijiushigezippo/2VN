import Decoder from './thumbnail-worker?worker&inline';
import { mediaInfo } from '@shared/media-ref';

interface Request {
  id: number; key: string; size: number; url: string;
  listeners: Set<(value: Blob | undefined) => void>;
}
const queued: Request[] = [];
const pending = new Map<string, Request>();
const active = new Map<number, Request>();
let worker: Worker | undefined;
let sequence = 0;
function finish(item: Request, result?: Blob) {
  active.delete(item.id);
  pending.delete(item.key);
  for (const fn of item.listeners) fn(result);
  pump();
}
function decoder() {
  if (worker) return worker;
  const created = new Decoder();
  created.onmessage = async ({ data }) => {
    const item = active.get(data.id);
    if (!item) return;
    if (!data.fetch || !item.listeners.size) return finish(item, data.blob);
    try {
      const response = await fetch(item.url);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      created.postMessage({ id: item.id, key: item.key, size: item.size, blob });
    } catch { finish(item); }
  };
  created.onerror = () => {
    worker = undefined;
    created.terminate();
    for (const item of [...active.values()]) finish(item);
  };
  return worker = created;
}
function pump() {
  while (active.size < 2 && queued.length) {
    const item = queued.shift()!;
    if (!item.listeners.size) { pending.delete(item.key); continue; }
    active.set(item.id, item);
    try { decoder().postMessage({ id: item.id, key: item.key }); }
    catch { finish(item); }
  }
}
export function requestPreview(url: string, size: number, receive: (url: string) => void) {
  const info = mediaInfo(url);
  if (!info) { receive(url); return () => {}; }
  const key = [info.hash, size].join('-');
  let item = pending.get(key);
  if (!item) {
    item = { id: ++sequence, key, size, url, listeners: new Set() };
    pending.set(key, item);
    if (size > 360) queued.unshift(item); else queued.push(item);
  }
  let object: string | undefined;
  const ready = (blob?: Blob) => {
    object = blob && URL.createObjectURL(blob);
    receive(object ?? url);
  };
  item.listeners.add(ready);
  pump();
  return () => { item.listeners.delete(ready); if (object) URL.revokeObjectURL(object); };
}
