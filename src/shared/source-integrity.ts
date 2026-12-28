import type { Project, SceneEvidenceRef } from './schema';
import { idToIndex } from './novel-parser';

/** 无依赖、稳定的 64 位风格摘要（两个 32 位 FNV 变体拼接）。 */
export function stableDigest(input: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export function exactSourceQuoteEnd(project: Pick<Project, 'novel'>, ref: SceneEvidenceRef): number | null {
  const paragraph = project.novel.paragraphs[idToIndex(ref.paragraphId)];
  if (paragraph?.id !== ref.paragraphId || !ref.quote.trim()) return null;
  const start = paragraph.text.indexOf(ref.quote);
  if (start < 0 || paragraph.text.indexOf(ref.quote, start + 1) !== -1) return null;
  const end = paragraph.start + start + ref.quote.length;
  const splitsSurrogatePair = (offset: number) =>
    /[\uD800-\uDBFF]/u.test(project.novel.fullText.charAt(offset - 1)) &&
    /[\uDC00-\uDFFF]/u.test(project.novel.fullText.charAt(offset));
  return splitsSurrogatePair(paragraph.start + start) || splitsSurrogatePair(end) ? null : end;
}

