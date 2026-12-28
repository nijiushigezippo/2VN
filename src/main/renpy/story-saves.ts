import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as yauzl from 'yauzl';
import type { SlotCatalog, SlotChoice, SlotPreview, StoryBook, StorySlot } from '../../shared/live-reader-api';
import { revealIndex, spoilerEnabled } from '../../shared/spoiler-protection';
import { imageHeaderDimensions } from '../image-dimensions';

const slotName = /^((?:auto|quick|[1-9]\d*)-[1-9]\d*)-LT1\.save$/;
type Entry = StorySlot & { file: string; size: number };
const expired = '存档已变化，请重新打开存档列表。';

// Match Ren'Py MultiLocation, including its tie break in favour of the first directory.
async function index(dirs: string[], target?: string) {
  const entries = new Map<string, Entry>();
  for (const dir of dirs) {
    const files = target ? [target + '-LT1.save'] : await fs.readdir(dir).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const name of files) {
      const slot = name.length < 42 && slotName.exec(name)?.[1];
      if (!slot) continue;
      const file = path.join(dir, name);
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile() || stat.mtimeMs <= (entries.get(slot)?.time ?? -1)) continue;
      entries.set(slot, { file, slot, time: stat.mtimeMs, size: stat.size });
    }
  }
  return entries;
}

// Never extract the archive or deserialize Ren'Py's Python rollback log in Electron.
function inspect(file: string) {
  return new Promise<{ metadata: Buffer; image?: Buffer }>((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) return reject(error);
      let metadata: Buffer | undefined, image: Buffer | undefined, hasLog = false;
      const fail = () => { zip.close(); reject(new Error('存档格式异常')); };
      if (zip.entryCount > 64) return fail();
      zip.on('error', fail);
      zip.once('end', () => {
        if (!metadata || !hasLog) return fail();
        zip.close();
        resolve({ metadata, image });
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        const name = entry.fileName;
        if (name === 'log' && entry.uncompressedSize) hasLog = true;
        if (name !== 'json' && name !== 'screenshot.png') return zip.readEntry();
        const limit = name === 'json' ? 65536 : 2097152;
        if (entry.uncompressedSize > limit || entry.compressedSize > limit + 4096) return zip.readEntry();
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail();
          const chunks: Buffer[] = [];
          stream.on('error', fail);
          stream.on('data', (b: Buffer) => chunks.push(b));
          stream.on('end', () => {
            if (name === 'json') metadata = Buffer.concat(chunks);
            else image = Buffer.concat(chunks);
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

type Catalog = {
  ticket: string; identity: string; dirs: string[]; entries: Map<string, Entry>;
  novel: StoryBook['novel']; seen?: ReturnType<typeof revealIndex>;
};

export class StorySaves {
  private current?: Catalog;

  async catalog(book: StoryBook, dirs: string[], identity: string): Promise<SlotCatalog> {
    const entries = await index(dirs);
    const ticket = randomUUID();
    this.current = { ticket, identity, dirs, entries, novel: book.novel,
      seen: spoilerEnabled(book) ? revealIndex(book) : undefined };
    const slots = [...entries.values()].map(({slot, time}) => ({slot, time})).sort((a,b) => b.time - a.time);
    return { ticket, slots };
  }

  private async read(ticket: string, slot: string, identity?: string) {
    const scope = this.current;
    const item = scope?.entries.get(slot);
    if (!scope || scope.ticket !== ticket || !item || (identity && scope.identity !== identity)) throw new Error(expired);
    const latest = (await index(scope.dirs, slot)).get(slot);
    if (latest?.file !== item.file || latest.size !== item.size || latest.time !== item.time) throw new Error(expired);
    const { metadata, image } = await inspect(item.file);
    const json = JSON.parse(metadata.toString('utf8'));
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('存档信息异常');
    const { start, end, paragraph } = json.inkscene ?? {};
    const { novel, seen } = scope;
    const p = novel.paragraphs[paragraph];
    const known = Number.isSafeInteger(paragraph) && p && Number.isSafeInteger(start) && Number.isSafeInteger(end)
      && start >= p.start && end > start && end <= p.end;
    const result: SlotPreview = { slot, time: item.time };
    if (known) {
      result.paragraph = paragraph + 1;
      result.percent = Math.min(99, Math.floor(start * 100 / novel.fullText.length));
    }
    if (seen && (!known || !seen.contains(start, end))) result.hidden = true;
    else {
      if (known) result.chapter = novel.chapters.find(c => c.paragraphStartIdx <= paragraph && paragraph < c.paragraphEndIdx)?.title;
      const size = image && imageHeaderDimensions(image);
      if (image && image[0] === 137 && size && size.width <= 2048 && size.height <= 2048)
        result.preview = 'data:image/png;base64,' + image.toString('base64');
    }
    return result;
  }

  async previews(ticket: string, slots: string[]): Promise<SlotPreview[]> {
    if (this.current?.ticket !== ticket || slots.length > 6) throw new Error(expired);
    return Promise.all(slots.map(slot => this.read(ticket, slot).catch(() => ({slot, time: 0, invalid: true}))));
  }

  async select(choice: SlotChoice, identity: string) {
    await this.read(choice.ticket, choice.slot, identity);
    return choice.slot;
  }
}
