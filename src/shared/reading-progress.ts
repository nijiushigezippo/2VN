import type { Project } from './schema';

export function projectInstance(project: Pick<Project, 'id' | 'instanceId'>) {
  return project.instanceId ?? project.id;
}

export function sameBook(a: Project, b: Project) {
  return a.id === b.id && a.instanceId === b.instanceId && a.novel.fullText === b.novel.fullText;
}

type Progress = Project['readingProgress'];

export function sourceOffset(project: Project) {
  const { paragraphIdx, liveSourceStart } = project.readingProgress;
  const p = project.novel.paragraphs[paragraphIdx];
  if (!p) return 0;
  return liveSourceStart !== undefined && liveSourceStart >= p.start && liveSourceStart < p.start + p.text.length
    ? liveSourceStart : p.start;
}

export type ReadRange = [number, number];
export type ReadingSource = Pick<Project, 'novel' | 'readingProgress'>;

// Old saves have a bookmark but no page history. Use the saved cursor as the
// boundary, never the furthest cursor (which may be a chapter jump).
export function readRanges({novel, readingProgress: pos}: ReadingSource): ReadRange[] {
  if (pos.readRanges) return pos.readRanges;
  if (pos.finished && novel.fullText.length) return [[0,novel.fullText.length]];
  if (!pos.timestamp && !pos.paragraphIdx) return [];
  const current = novel.paragraphs[pos.paragraphIdx];
  const end = pos.liveSourceStart ?? current?.end;
  return current && end && end >= current.start && end <= current.end ? [[0,end]] : [];
}

function recordPage(project: ReadingSource, prior:ReadRange[], start: number, end: number): ReadRange[] {
  if (end <= start || end > project.novel.fullText.length || start < 0) return prior;
  const ranges: ReadRange[] = [];
  const gap = (a:number,b:number) => b > a && (b-a > 128 || /\S/.test(project.novel.fullText.slice(a,b)));
  for (const [i,[from,to]] of prior.entries()) {
    if (from <= start && to >= end) return prior;
    if (gap(to,start)) ranges.push([from,to]);
    else if (gap(end,from)) {
      ranges.push([start,end],[from,to]);
      return ranges.concat(prior.slice(i+1));
    } else {
      start = Math.min(start,from);
      end = Math.max(end,to);
    }
  }
  ranges.push([start,end]);
  return ranges;
}

export function readingPosition(project: Project, paragraphIdx: number, start: number,
    furthest = start, finished = false, timestamp = new Date().toISOString(), pageEnd = start,
    displayed:ReadonlyArray<{sourceStart:number;sourceEnd:number}> = []): Progress {
  let prior=readRanges(project);
  for (const page of displayed) {
    if (page.sourceStart!==start || page.sourceEnd!==pageEnd)
      prior=recordPage(project,prior,page.sourceStart,page.sourceEnd);
  }
  const previous = project.readingProgress;
  return { paragraphIdx, liveSourceStart: start, timestamp, readRanges: recordPage(project,prior,start,pageEnd),
    furthestSourceStart: Math.max(previous.furthestSourceStart ?? 0, sourceOffset(project), start, furthest),
    ...((finished || previous.finished) && { finished: true }) };
}

export function samePosition(a: Project, b: Project) {
  const left = readRanges(a), right = readRanges(b);
  return sourceOffset(a) === sourceOffset(b) &&
    (left === right || (left.length === right.length && left.every(([x,y],i) => x === right[i][0] && y === right[i][1]))) &&
    (a.readingProgress.furthestSourceStart ?? sourceOffset(a)) === (b.readingProgress.furthestSourceStart ?? sourceOffset(b)) &&
    !!a.readingProgress.finished === !!b.readingProgress.finished;
}

export function readingPercent(project: Project) {
  const { finished, timestamp, paragraphIdx, liveSourceStart } = project.readingProgress;
  if (finished) return 100;
  if (!timestamp && !paragraphIdx) return 0;
  // Legacy saves have no offset. Never infer completion just from entering the last paragraph.
  const portion = liveSourceStart === undefined
    ? (paragraphIdx + 1) / Math.max(1, project.novel.paragraphs.length)
    : sourceOffset(project) / Math.max(1, project.novel.fullText.length);
  return Math.min(99, Math.floor(portion * 100));
}
