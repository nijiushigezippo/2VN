import type { Project } from '../../shared/schema';
import { compilePresentationSegments } from '../../shared/novel-presentation';
import type { LiveStory } from '../renpy/live-story';
import { createRenpyStory } from '../renpy/story';

export interface SourceFault { paragraphId: string | null; unitId: string | null; expected: string; actual: string }
const displayBreaks = (text: string) => text.replace(/\r\n?/g, '\n');

/** Invert the escapes written by renpyTextLiteral, independently of that writer. */
export function decodeSayLiteral(literal: string): string {
  return literal.replace(/\\(?:u[0-9a-f]{4}|[n"\\ ])|\{\{|\[\[|%%|〖〖/gi, part => {
    if (!part.startsWith('\\')) return part[0];
    if (part[1] === 'u') return String.fromCharCode(Number.parseInt(part.slice(2), 16));
    return part[1] === 'n' ? '\n' : part[1];
  });
}

export function assessSourceIntegrity(project: Project, live: LiveStory) {
  const source = project.novel.fullText;
  const faults: SourceFault[] = [];
  let segmentTotal = 0;
  for (const paragraph of project.novel.paragraphs) {
    let offset = 0;
    for (const segment of compilePresentationSegments(project, paragraph)) {
      segmentTotal++;
      if (!Number.isInteger(segment.start) || !Number.isInteger(segment.end) ||
          segment.start !== offset || segment.end <= segment.start || segment.end > paragraph.text.length) {
        faults.push({ paragraphId: paragraph.id, unitId: segment.id, expected: `连续的合法 UTF-16 区间，从 ${offset} 开始`,
          actual: `${segment.start}–${segment.end}` });
      }
      offset = segment.end;
    }
    if (offset !== paragraph.text.length) faults.push({ paragraphId: paragraph.id, unitId: null,
      expected: String(paragraph.text.length), actual: String(offset) });
  }
  // Static export emits its own ordered text events. Verify that view as well as the live script.
  const exportStory = (() => {
    try { return createRenpyStory(project, 'text'); }
    catch (error) {
      faults.push({ paragraphId: null, unitId: null, expected: '可生成并重建静态导出',
        actual: error instanceof Error ? error.message : String(error) });
      return null;
    }
  })();
  const exportPositions = new Map<string, number>();
  const paragraphs = new Map(project.novel.paragraphs.map(paragraph => [paragraph.id, paragraph]));
  let previous = -1;
  for (const event of exportStory?.events ?? []) {
    if (!('text' in event)) continue;
    const position = exportPositions.get(event.paragraphId);
    const paragraph = paragraphs.get(event.paragraphId);
    if (event.sourceStart < previous || (position ?? paragraph?.start) !== event.sourceStart ||
        source.slice(event.sourceStart, event.sourceEnd) !== event.text) faults.push({
      paragraphId: event.paragraphId, unitId: event.id, expected: '导出事件按顺序引用连续原文', actual: event.text
    });
    exportPositions.set(event.paragraphId, event.sourceEnd);
    previous = event.sourceEnd;
  }
  for (const p of project.novel.paragraphs) if (p.text.trim() && exportPositions.get(p.id) !== p.end) {
    faults.push({ paragraphId: p.id, unitId: null, expected: '导出事件覆盖段尾', actual: String(exportPositions.get(p.id)) });
  }
  const sayLines: Array<{ label: string; text: string }> = [];
  let issueCount = 0;
  for (const [, script] of live.files) {
    if (typeof script !== 'string') continue;
    for (const line of script.split('\n')) {
      if (!/^\s+inkscene_narrator\s+"/u.test(line)) continue;
      const say = /^\s+inkscene_narrator "((?:[^"\\]|\\.)*)" id (inkscene_live_u\d+)\s*$/u.exec(line);
      if (say) sayLines.push({ label: say[2], text: decodeSayLiteral(say[1]) });
      else if (/inkscene_live_u/u.test(line)) issueCount++;
    }
  }
  if (issueCount || sayLines.length !== live.units.length) faults.push({ paragraphId: null, unitId: null,
    expected: `${live.units.length} 条可解析的实际 Ren’Py 语句`, actual: `${sayLines.length} 条，${issueCount} 条语句无法解析` });
  let cursor = 0;
  let matched = 0;
  let layoutWhitespace = 0;
  const rebuilt: string[] = [];
  for (const [i, unit] of live.units.entries()) {
    const gap = source.slice(cursor, unit.sourceStart);
    const valid = Number.isSafeInteger(unit.sourceStart) && Number.isSafeInteger(unit.sourceEnd) &&
      unit.sourceStart >= cursor && unit.sourceEnd > unit.sourceStart && unit.sourceEnd <= source.length;
    const expected = source.slice(unit.sourceStart, unit.sourceEnd);
    const say = sayLines[i];
    if (!valid || gap.trim() || say?.label !== unit.label || say.text !== displayBreaks(expected)) faults.push({
      paragraphId: unit.paragraphId, unitId: unit.label, expected, actual: say?.text ?? '缺少语句或偏移无效'
    });
    else {
      matched++;
      layoutWhitespace += gap.length;
      // Layout separators and CRLF are restored only after validating the actual rendered payload.
      rebuilt.push(gap, expected === say.text ? say.text : expected);
    }
    cursor = Math.max(cursor, unit.sourceEnd);
  }
  const tail = source.slice(cursor);
  if (tail.trim()) faults.push({ paragraphId: null, unitId: null, expected: tail, actual: '末尾内容未进入实时剧本' });
  else { rebuilt.push(tail); layoutWhitespace += tail.length; }
  const exact = faults.length === 0 && rebuilt.join('') === source;
  return { faults, exact, matched, total: Math.max(live.units.length, sayLines.length), segmentTotal, layoutWhitespace };
}
