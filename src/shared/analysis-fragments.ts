import type { Paragraph, DialogueLine } from './schema';
import { ANALYSIS_MAX_PARAGRAPH_LENGTH } from './constants';

export interface AnalysisFragment {
  id: string;
  paragraphId: string;
  index: number;
  start: number;
  end: number;
  text: string;
}

/** Every output offset is an absolute UTF-16 index into the imported source. */
export function splitAnalysisParagraph(paragraph: Paragraph, limit = ANALYSIS_MAX_PARAGRAPH_LENGTH): AnalysisFragment[] {
  const result: AnalysisFragment[] = [];
  for (let start = 0; start < paragraph.text.length;) {
    let end = Math.min(start + limit, paragraph.text.length);
    if (end < paragraph.text.length) {
      const minimum = start + Math.floor(limit * 0.65);
      for (let index = end - 1; index >= minimum; index--) {
        if (/[。！？；！？.!?；]/u.test(paragraph.text[index])) { end = index + 1; break; }
      }
      if (/[\uD800-\uDBFF]/u.test(paragraph.text[end - 1])) end--;
    }
    result.push({
      id: `${paragraph.id}-f${result.length}`, paragraphId: paragraph.id, index: result.length,
      start: paragraph.start + start, end: paragraph.start + end, text: paragraph.text.slice(start, end)
    });
    start = end;
  }
  return result;
}

export function dialogueSegmentProblem(line: DialogueLine, text: string): string | null {
  if (!line.segments?.length) return null;
  let offset = 0;
  for (const segment of line.segments) {
    if (segment.start !== offset || segment.end <= segment.start || segment.end > text.length ||
        (segment.end < text.length && /[\uD800-\uDBFF]/u.test(text[segment.end - 1])) ||
        (segment.start > 0 && /[\uDC00-\uDFFF]/u.test(text[segment.start]))) {
      return '片段必须按原文 UTF-16 偏移完整连续覆盖，且不能拆开 Unicode 字符';
    }
    if (segment.type === 'narration' && (segment.speakerId || (segment.speakerName ?? '').trim())) {
      return '旁白片段不能绑定说话人';
    }
    offset = segment.end;
  }
  if (offset !== text.length) return '片段没有覆盖段尾原文';
  return line.segments.map(segment => text.slice(segment.start, segment.end)).join('') === text
    ? null : '片段拼接结果与原文不一致';
}

/**
 * 加载到无效演出元数据时的保守降级：只丢弃段内标注与角色归属，
 * 保留对话行本身及其段落位置，让阅读仍可继续。
 */
export function downgradeDialogueLineToNarration(line: DialogueLine): DialogueLine {
  if (!line.segments?.length && line.isNarration) return line;
  return {
    ...line,
    speakerId: null,
    speakerName: null,
    emotion: null,
    isNarration: true,
    isInternalThought: false,
    presentationIssue: 'invalid_segments',
    segments: undefined
  };
}

/** Preserve valid legacy spans and complete a contiguous prefix against the actual source. */
export function repairDialogueCoverage(line: DialogueLine, text: string): DialogueLine {
  const problem = dialogueSegmentProblem(line, text);
  if (!problem) return line;
  if (problem !== '片段没有覆盖段尾原文') {
    return { ...downgradeDialogueLineToNarration(line), presentationDiagnostic: {
      status: 'degraded', reason: `${problem}，已保留整段旁白`
    } };
  }
  const segments = line.segments!.slice();
  const last = segments.at(-1)!;
  const tail = text.slice(last.end);
  if (/^[\s\p{P}]+$/u.test(tail)) {
    segments[segments.length - 1] = { ...last, end: text.length };
  } else if (segments.length < 1000) {
    segments.push({ type: 'narration', start: last.end, end: text.length,
      speakerId: null, speakerName: null, emotion: null });
  } else {
    return { ...downgradeDialogueLineToNarration(line), presentationDiagnostic: {
      status: 'degraded', reason: '段尾遗漏且片段数已达上限，已保留整段旁白'
    } };
  }
  return { ...line, segments, presentationDiagnostic: {
    status: 'repaired', reason: `已按原文补齐 UTF-16 偏移 ${last.end}–${text.length} 的段尾`
  } };
}
