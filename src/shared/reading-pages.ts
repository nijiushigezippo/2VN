import { sourcePresentationSpans } from './novel-presentation';
import { sourceFrameReadingCuts } from './presentation-scene';

export const RENPY_SAY_MAX_CHARS = 90;

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export function safeSplitOffsets(text: string, maxChars: number): Array<{ start: number; end: number }> {
  if (text.length <= maxChars) return [{ start: 0, end: text.length }];
  // Keep UTF-16 offsets for manifests, but never split a combined glyph or emoji.
  const boundaries = Array.from(graphemes.segment(text), part => part.index + part.segment.length);
  const parts: Array<{ start: number; end: number }> = [];
  let start = 0;
  let cursor = 0;
  while (text.length - start > maxChars) {
    const limit = start + maxChars;
    let best = cursor;
    let score = -Infinity;
    for (let i = cursor; i < boundaries.length && boundaries[i] <= limit; i++) {
      const end = boundaries[i];
      const prev = text[end - 1];
      const next = text[end];
      const sentence = /[。！？!?…]/u.test(prev) ||
        (/[”’」』】）]/u.test(prev) && /[。！？!?…]/u.test(text[end - 2]));
      const pause = /[\s；;，,、：:]/u.test(prev);
      const orphan = text.length - end < 10;
      const badBreak = /[。！？!?…；;，,、：:）”’」』】]/u.test(next) || /[（“‘「『【]/u.test(prev);
      const rank = (sentence ? 80 : pause ? 32 : 0) + end - start
        - (badBreak ? 200 : 0) - (orphan ? 90 : 0) - (end - start < maxChars / 3 ? 150 : 0);
      if (rank > score) { score = rank; best = i; }
    }
    parts.push({ start, end: boundaries[best] });
    start = boundaries[best];
    cursor = best + 1;
  }
  if (start < text.length) parts.push({ start, end: text.length });
  return parts;
}

/** Source-only stops shared with the immutable live script, including long text splits. */
export function renpySourceReadingEnds(text: string): number[] {
  return [...new Set([
    ...safeSplitOffsets(text, RENPY_SAY_MAX_CHARS).map(span => span.end),
    ...sourceFrameReadingCuts(text),
    ...sourcePresentationSpans(text).map(span => span.end)
  ])].sort((a, b) => a - b);
}

