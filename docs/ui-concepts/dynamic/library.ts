import { BUNDLE_MAGIC, BUNDLE_VERSION, type BundleAssetRecord } from '../../../src/shared/asset-bundle';
import { PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES, IMAGE_MAX_FILE_SIZE_BYTES, NOVEL_MAX_PARAGRAPHS, NOVEL_MAX_FILE_SIZE_BYTES } from '../../../src/shared/constants';
import { safeSplitOffsets } from '../../../src/shared/reading-pages';
import { isChapterLine } from '../../../src/shared/novel-parser';
import type { Project, Scene } from '../../../src/shared/schema';
import { samples, type Story } from '../glass/stories';

declare const gallery: Record<string, string>;
export type Frame = {
  tag: string;
  page: number;
  x: number;
  y: number;
  source?: string | (() => Promise<Blob>);
  tile?: number;
};
export type Volume = Story & {
  id: string;
  scene: Frame;
  shots: Frame[];
  choice?: Frame;
  loaded?: boolean;
};
const cast = [
  ['alley', 4, 68, 34], ['radio', 5, 76, 48], ['stag', 0, 70, 35],
  ['violin', 5, 73, 33], ['oasis', 3, 75, 37], ['snow', 3, 74, 32],
] as const;

export function volume(story: Story, sample = false): Volume {
  const {cover} = story;
  const [tag, page, x, y] = cast[cover];
  const scene = { tag: 'scene-' + cover, page: -1, x: cover === 0 ? 72 : 50, y: 45,
    ...(cover === 0 ? {source: gallery.rain} : {tile: cover}) };
  return { ...story, id: crypto.randomUUID(), scene,
    shots: sample ? [{tag, page, x, y, source: gallery[tag]}] : [] };
}

export const initial = samples.map(b => volume(b, true));

export function available(b: Volume) {
  return b.shots.filter(frame => frame.page <= b.page);
}

export function imageFor(b: Volume, reading = false): Frame {
  if (!reading && b.choice && b.choice.page <= b.page) return b.choice;
  for (let i = b.shots.length - 1; i >= 0; i--) {
    if (b.shots[i].page <= b.page) return b.shots[i];
  }
  return b.scene;
}

// Cache compressed file slices, not every decoded bitmap. A mounted layer owns its URL.
const cache = new Map<Frame, Promise<Blob>>();
export function readFrame(frame: Frame) {
  const entry = cache.get(frame) ?? (frame.source as () => Promise<Blob>)();
  cache.delete(frame);
  cache.set(frame, entry);
  if (cache.size > 3) cache.delete(cache.keys().next().value!);
  return entry;
}

type StoredScene = Omit<Scene, 'image'> & { image?: { bundleRef: string; camera?: Scene['compositionHint']; meta?: {status?: string; reusedFromSceneId?: string} } };
type StoredProject = Pick<Project, 'novel'|'readingProgress'> & {scenes: StoredScene[]};

// Only the user-selected file is held. No project is hydrated or written back.
export async function loadVolume(file: File): Promise<Volume> {
  const header = new TextEncoder().encode(BUNDLE_MAGIC);
  const start = header.length + 4;
  const bytes = new Uint8Array(await file.slice(0,start).arrayBuffer());
  if (bytes.length !== start || !header.every((v,i) => v === bytes[i])) throw Error('请选择当前版本保存的 .inkscene 单文件作品。');
  const length = new DataView(bytes.buffer).getUint32(header.length,true);
  const base = start + length;
  if (length > 64*1024*1024 || base > file.size || file.size > PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES) throw Error('项目清单过大或不完整。');
  const data = JSON.parse(await file.slice(start,base).text());
  const project: StoredProject = data?.project;
  if (data?.version !== BUNDLE_VERSION || !Array.isArray(data.assets) || !Array.isArray(project?.scenes) ||
      !Array.isArray(project.novel?.paragraphs) || !Array.isArray(project.novel.chapters)) throw Error('无法识别该项目的正文或素材清单。');
  const { novel, readingProgress: pos } = project;
  if (novel.paragraphs.length > NOVEL_MAX_PARAGRAPHS || typeof novel.fullText!=='string' ||
      new TextEncoder().encode(novel.fullText).length > NOVEL_MAX_FILE_SIZE_BYTES) throw Error('作品正文过长或不完整。');
  const chapters: Story['chapters'] = [], pages: Story['pages'] = [];
  const mapping = new Map<number,number>();
  const names = new Map(novel.chapters.map(c => [c.paragraphStartIdx, c.title]));
  let chapter = '序言', newChapter = true;
  let page = -1;
  const cursor = pos && Number.isInteger(pos.paragraphIdx) && pos.paragraphIdx < novel.paragraphs.length &&
    (pos.timestamp || pos.paragraphIdx > 0 || pos.finished) ? pos.paragraphIdx : -1;
  let firstBody = -1;
  for (let i=0; i<novel.paragraphs.length; i++) {
    const par = novel.paragraphs[i];
    if (names.has(i)) { chapter = String(names.get(i)); newChapter = true; }
    const line = par.text;
    if (!line.trim() || (names.has(i) && isChapterLine(line))) continue;
    if (newChapter) { chapters.push({name: chapter,start:pages.length}); newChapter = false; }
    if (firstBody === -1) firstBody=i;
    for (const part of safeSplitOffsets(line,72)) {
      if (i < cursor || (i === cursor && par.start + part.start <= (pos.liveSourceStart ?? par.start))) page=pages.length;
      pages.push({text:line.slice(part.start,part.end),chapter:chapters.length-1});
    }
    mapping.set(i,pages.length-1);
  }
  if (!pages.length) throw Error('没有可试读的正文。');
  if (pos?.finished) page=pages.length-1;

  const assets = new Map<string,BundleAssetRecord>(data.assets.map((a:BundleAssetRecord)=>[a.id,a]));
  const shots: Frame[] = [];
  let scene: Frame | undefined;
  const sorted = project.scenes.filter(s => s?.image && !s.imageReplacementReviewRequired &&
    s.promptStatus !== 'rejected' && s.image.meta?.status === 'approved' && !s.image.meta.reusedFromSceneId &&
    Number.isInteger(s.paragraphStartIdx) && s.paragraphStartIdx >= 0 && s.paragraphStartIdx < novel.paragraphs.length)
    .sort((a,b) => a.paragraphStartIdx-b.paragraphStartIdx);
  for (const s of sorted) {
    const art = s.image!;
    const record = assets.get(art.bundleRef);
    if (!record || !['image/jpeg','image/png','image/webp'].includes(record.mime) ||
        !Number.isSafeInteger(record.offset) || record.offset < 0 || !Number.isSafeInteger(record.length) ||
        record.length <= 0 || record.length > IMAGE_MAX_FILE_SIZE_BYTES || base+record.offset+record.length > file.size) continue;
    const camera = art.camera || s.compositionHint;
    const coordinate = (n?:number) => Number.isFinite(n) ? Math.max(0, Math.min(100,n!*100)) : 50;
    const frame: Frame = {
      tag: record.id, x:coordinate(camera?.focusX), y:coordinate(camera?.focusY), page:-1,
      source: async () => {
        const blob=file.slice(base+record.offset,base+record.offset+record.length,record.mime);
        const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
        if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('') !== record.sha256) throw Error('素材校验失败');
        return blob;
      }
    };
    // Use paragraph positions, never an approximate percentage, for spoiler protection.
    let last=s.paragraphStartIdx;
    for (const ref of s.evidenceRefs ?? []) {
      const n = /^p-(\d+)$/.exec(ref.paragraphId);
      last = n ? Math.max(last, Number(n[1])) : Infinity;
    }
    if (s.type === 'background' && !scene && last <= Math.max(firstBody,cursor)) scene=frame;
    if (s.type !== 'illustration' || !s.closeup) continue;
    const threshold = mapping.get(last);
    if (threshold !== undefined) shots.push({...frame,page:threshold});
  }
  return { title: String(novel.title || file.name.replace(/\.inkscene$/i,'')), subtitle:'', loaded:true,
    id:crypto.randomUUID(), chapters, pages, page, cover:-1, liked:false,
    scene:scene ?? {tag:'empty',page:-1,x:50,y:50}, shots:shots.sort((a,b)=>a.page-b.page) };
}
