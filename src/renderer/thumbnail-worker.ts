// Decode at most two originals concurrently, even during rapid scrolling.
type Job = { id: number; key: string; size: number; blob: Blob };
let database: Promise<IDBDatabase> | undefined;
function cache() {
  return database ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('inkscene-previews', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('images').createIndex('age','age');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function read(key: string): Promise<Blob | undefined> {
  const db = await cache();
  return new Promise((resolve, reject) => {
    const request = db.transaction('images').objectStore('images').get(key);
    request.onsuccess = () => resolve(request.result?.blob);
    request.onerror = () => reject(request.error);
  });
}
async function save(key: string, blob: Blob) {
  if (blob.size > 512 * 1024) return;
  const db = await cache();
  const store = db.transaction('images','readwrite').objectStore('images');
  store.put({ blob, age: Date.now() }, key);
  const count = store.count();
  count.onsuccess = () => {
    if (count.result <= 480) return;
    let remove = count.result - 420;
    const cursor = store.index('age').openKeyCursor();
    cursor.onsuccess = () => {
      if (!cursor.result || !remove--) return;
      store.delete(cursor.result.primaryKey);
      cursor.result.continue();
    };
  };
}
const send = (message: unknown) => (self as unknown as Worker).postMessage(message);
self.onmessage = async (event: MessageEvent<Job>) => {
  const { id, key, size, blob } = event.data;
  try {
    if (!blob) {
      const cached = await read(key).catch(() => undefined);
      send({ id, blob: cached, fetch: !cached });
      return;
    }
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      const context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const result = await canvas.convertToBlob({ type: 'image/webp', quality: 0.88 });
      void save(key, result).catch(() => undefined);
      send({ id, blob: result });
    } finally { bitmap.close(); }
  } catch { send({ id }); }
};
export {};
