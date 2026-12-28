import type { Project, Scene, VisualAsset } from './schema';
import { revealIndex, spoilerEnabled } from './spoiler-protection';
import { isChapterLine } from './novel-parser';

type Picture = Pick<VisualAsset, 'meta' | 'camera'>;
type Shot<T> = Pick<Scene, 'id' | 'type' | 'closeup' | 'cgPresentation' | 'paragraphStartIdx' | 'paragraphEndIdx' | 'transitionEvidence' | 'closeupBeat' |
  'evidenceRefs' | 'promptStatus' | 'imageReplacementReviewRequired' | 'compositionHint'> & {image?: T | null};
export type PreviewSource<T> = Pick<Project,'novel'|'readingProgress'|'readingMode'|'spoilerProtection'> & { scenes: Shot<T>[] };
export type ShelfInfo = {
  excerpt: string;
  fullPreview?: boolean;
  choices: {id:string; label:string}[];
  selected: string;
  x: number;
  y: number;
};
export type StoredPreview = ShelfInfo & { bytes?: Uint8Array };

// Same policy for an in-memory work and the metadata of an unopened bundle.
// A remembered pin can only choose among images eligible at this position.
export function planShelfPreview<T extends Picture>(book: PreviewSource<T>, pin = '') {
  const {paragraphs} = book.novel;
  const pos = book.readingProgress;
  const seen = spoilerEnabled(book) ? revealIndex(book) : null;
  // Only authoring mode or an explicit opt-out unlocks the whole shelf.
  // Keep the original position-based policy for legacy books with no mode.
  const fullPreview = !seen && (book.readingMode === 'production' || book.spoilerProtection === false);
  const started = Boolean(pos.timestamp || pos.paragraphIdx > 0 || pos.finished);
  const cursor = !seen && pos.finished ? paragraphs.length-1 : started && paragraphs[pos.paragraphIdx] ? pos.paragraphIdx : -1;
  const first = paragraphs.findIndex(p=>p.text.trim() && !isChapterLine(p.text));
  const current = paragraphs[cursor];
  const offset = pos.liveSourceStart;
  const partial = !pos.finished && current && offset != null && offset >= current.start && offset < current.end;
  const limit = fullPreview ? paragraphs.length-1 : cursor;
  const through = fullPreview ? paragraphs[limit]?.end ?? 0 : partial ? offset : current?.end ?? 0;
  const excerpt = seen ? (current && seen.whole(current.id) && !isChapterLine(current.text) ? current.text.trim().slice(0,86) : '') : ((current && !isChapterLine(current.text) ? current.text.slice(partial ? offset-current.start : 0)
    : paragraphs[first]?.text) ?? '').trim().slice(0,86);
  const frames: {id:string; label:string; index:number; image:T; x:number; y:number}[] = [];
  let cover: typeof frames[number] | undefined;
  for (const scene of book.scenes) {
    const image=scene?.image;
    const index=scene?.paragraphStartIdx;
    if (!image || !Number.isInteger(index) || !paragraphs[index] || scene.promptStatus==='rejected' ||
        scene.imageReplacementReviewRequired || image.meta?.status!=='approved' || image.meta.reusedFromSceneId) continue;
    if (seen && !seen.scene(scene)) continue;
    const bg=scene.type==='background';
    const bound=bg ? Math.max(limit,first) : limit;
    if (index>bound) continue;
    if (bg) {
      if (cover && index>=cover.index) continue;
    } else if (scene.type!=='illustration' || !(scene.closeup || scene.cgPresentation==='closeup')) continue;
    if (scene.evidenceRefs?.some(ref=>{
      const n=/^p-(\d+)$/.exec(ref.paragraphId);
      if (!n || Number(n[1])>bound) return true;
      if (fullPreview || !partial || Number(n[1])!==cursor || !ref.quote) return false;
      const hit=current.text.lastIndexOf(ref.quote);
      return hit<0 || current.start+hit>through;
    })) continue;
    const reveal=image.meta?.reveal;
    if (reveal?.safeToShowAtOffset!=null && reveal.safeToShowAtOffset>through) continue;
    if (reveal?.reviewStatus==='manual' && (reveal.safeToShowAtOffset===null ||
        reveal.visualFacts?.some(f=>f.evidenceParagraphIds.some(id=>{
          const n=/^p-(\d+)$/.exec(id);
          return !n || !paragraphs[Number(n[1])] || paragraphs[Number(n[1])].end>through;
        })))) continue;
    const camera=image.camera ?? scene.compositionHint;
    const focus=(n?:number)=>Number.isFinite(n) ? Math.min(1,Math.max(0,n!)) : .5;
    const entry={ index, image, x:focus(camera?.focusX), y:focus(camera?.focusY),
      id:bg?'cover':scene.id+'@'+image.meta.id, label:bg?'场景封面':'第 '+(index+1)+' 段'+(seen?'':' · '+paragraphs[index].text.trim().slice(0,26)) };
    if (bg) cover=entry;
    else frames.push(entry);
  }
  // Never default an unopened production book to the ending. A pin can
  // override the hero, while the small poster remains stable across seeks.
  frames.sort((a,b)=>b.index-a.index);
  const opening = fullPreview ? frames.at(-1) : undefined;
  const poster = cover?.image ?? opening?.image;
  const automatic = frames.find(frame=>frame.index<=cursor) ?? opening;
  if (fullPreview) frames.reverse();
  if (cover) frames.push(cover);
  const chosen = frames.find(f=>f.id===pin) ?? automatic ?? cover;
  const info:ShelfInfo = {excerpt, fullPreview, selected:chosen?.id ?? '', x:chosen?.x ?? .5, y:chosen?.y ?? .5,
    choices:frames.map(({id,label})=>({id,label}))};
  return {info,image:chosen?.image,cover:cover?.image,poster};
}
