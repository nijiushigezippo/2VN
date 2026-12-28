import type { DirectionRow, DirectionWindow, Project, Scene, SceneTimeline } from './schema';
import { exactSourceQuoteEnd, stableDigest } from './source-integrity';

type Span = SceneTimeline['spans'][number];
export type DirectionIndex = {
  windows: DirectionWindow[];
  spans: Span[];
  ids: Set<string>;
  full: boolean;
};

export function directionSource(book: Project, start: number, end: number) {
  return stableDigest(JSON.stringify(book.novel.paragraphs.slice(start,end).map(p => [p.id,p.text])));
}

// Source order, coverage, references and evidence are verifiable. No language-specific
// test should decide whether a sentence actually describes an arrival or a memory.
export function checkDirection(book: Project, w: DirectionWindow, scenes: Map<string, Scene>) {
  const ps = book.novel.paragraphs;
  if (w.start >= w.end || w.end > ps.length || directionSource(book,w.start,w.end) !== w.source)
    return '原文或范围已变化';
  let cursor = w.start;
  const chapters = new Set(book.novel.chapters.map(c => c.paragraphStartIdx));
  let lastQuoteEnd=-1;
  for (const row of w.rows) {
    const p = ps[row.from];
    if (row.fragmentStart!==undefined) {
      if (!p || lastQuoteEnd<0 || row.from<w.start || row.from+1!==cursor || row.to!==cursor ||
          p.start+row.fragmentStart<lastQuoteEnd || row.fragmentStart>=p.text.length)
        return '长段分片顺序无效';
      cursor=row.from;
    }
    if (!p || row.to <= row.from || row.to > w.end || row.from < cursor)
      return '区间逆序、重叠或越界';
    while (cursor < row.from) {
      if (ps[cursor].text.trim()) return '遗漏 ' + ps[cursor].id;
      cursor++;
    }
    const quoteEnd=exactSourceQuoteEnd(book,{paragraphId:p.id,quote:row.quote});
    if (quoteEnd===null || quoteEnd-row.quote.length<p.start+(row.fragmentStart??0))
      return p.id + ' 的入场引文不存在或不唯一';
    lastQuoteEnd=quoteEnd;
    for (let i=row.from+1; i<row.to; i++) {
      if (chapters.has(i)) return '章节交界须独立判定 ' + ps[i].id;
    }
    if (row.kind === 'unknown' || row.kind === 'blank') {
      if (row.sceneId || row.location) return p.id + ' 留白或待定区间不应绑定场景';
    } else {
      const scene = row.sceneId && scenes.get(row.sceneId);
      if (!scene || scene.type !== 'background' || scene.location !== row.location ||
          (scene.narrativeFrame ?? 'current') !== row.frame || scene.paragraphStartIdx > row.from ||
          !scene.evidenceRefs.some(ref => {
            const end = exactSourceQuoteEnd(book,ref);
            return end !== null && end <= p.end;
          })) return p.id + ' 缺少可引用的同叙事层场景或原文依据';
    }
    cursor = row.to;
  }
  for (;cursor < w.end;cursor++) if (ps[cursor].text.trim()) return '遗漏 ' + ps[cursor].id;
  return null;
}

export function buildDirectionIndex(book: Project, scenes: Map<string, Scene>): DirectionIndex | undefined {
  if (!book.sceneDirection?.length) return;
  const ps = book.novel.paragraphs;
  const windows: DirectionWindow[] = [];
  const spans: Span[] = [];
  const ids = new Set<string>();
  const manual = book.scenes.filter(s => s.type === 'background' && s.locationAuthority === 'manual' &&
    s.narrativeFrame !== 'mentioned' && s.paragraphStartIdx < s.paragraphEndIdx)
    .sort((a,b)=>a.paragraphStartIdx-b.paragraphStartIdx);
  const at = (i:number) => ps[i]?.start ?? book.novel.fullText.length;
  const push = (row: DirectionRow, from: number, to: number, override?: Scene) => {
    const sceneId = override?.id ?? row.sceneId;
    const frame = override?.narrativeFrame ?? (override ? 'current' : row.frame);
    if (sceneId) ids.add(sceneId);
    const start=at(from)+(row.fragmentStart??0);
    if (row.fragmentStart && spans.length) spans[spans.length-1].end=start;
    spans.push({ from, to, start, end:at(to), sceneId, frame,
      kind:override ? 'establish' : row.kind, directed:true, reason:override ? '手工指定场景' : row.reason });
  };
  let previousEnd = 0;
  let full = true;
  for (const window of book.sceneDirection) {
    if (window.start < previousEnd || checkDirection(book,window,scenes)) continue;
    if (window.start > previousEnd && ps.slice(previousEnd,window.start).some(p=>p.text.trim())) full=false;
    previousEnd=window.end;
    windows.push(window);
    for (const [n,row] of window.rows.entries()) {
      // Blank source lines between decisions have no page of their own.
      const end = Math.max(row.to,window.rows[n+1]?.from ?? window.end);
      let from = n === 0 ? window.start : row.from;
      for (const s of manual) {
        if (s.paragraphStartIdx >= end) break;
        if (s.paragraphEndIdx <= from) continue;
        if (s.paragraphStartIdx > from) push(row,from,s.paragraphStartIdx);
        push(row,Math.max(from,s.paragraphStartIdx), Math.min(end,s.paragraphEndIdx),s);
        from=Math.min(end,s.paragraphEndIdx);
        if (from===end) break;
      }
      if (from<end) push(row,from,end);
    }
  }
  if (!windows.length) return;
  return {windows,spans,ids,full:full && !ps.slice(previousEnd).some(p=>p.text.trim())};
}

export function directedAt(index: DirectionIndex | undefined, paragraph: number, offset=Infinity) {
  if (!index) return;
  let lo=0, hi=index.spans.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (index.spans[mid].from <= paragraph && index.spans[mid].start<=offset) lo=mid+1;
    else hi=mid;
  }
  const match=index.spans[lo-1];
  return match && paragraph < match.to ? match : undefined;
}

// Replace only the ranges that have passed validation. Never combine the legacy
// language heuristics with a model decision in the same source interval.
export function overlayDirection(index: DirectionIndex, legacy: Span[]) {
  if (index.full) return index.spans;
  const result: Span[]=[];
  let i=0;
  for (const span of index.spans) {
    while (i<legacy.length && legacy[i].end<=span.start) result.push(legacy[i++]);
    if (i<legacy.length && legacy[i].start<span.start)
      result.push({...legacy[i],end:span.start,to:span.from});
    result.push(span);
    while (i<legacy.length && legacy[i].end<=span.end) i++;
    if (i<legacy.length && legacy[i].start<span.end)
      legacy[i]={...legacy[i],start:span.end,from:span.to};
  }
  return result.concat(legacy.slice(i));
}
