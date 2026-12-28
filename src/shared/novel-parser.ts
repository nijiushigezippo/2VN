import { NovelSource, Paragraph, Chapter } from './schema';
import { NOVEL_MAX_FILE_SIZE_BYTES, NOVEL_MAX_PARAGRAPHS } from './constants';

const LEGACY_CHAPTER_PATTERNS = [
  /^第\s*[\d零一二三四五六七八九十百千万]+\s*[章节回卷][\s　].*$/,
  /^第\s*[\d零一二三四五六七八九十百千万]+\s*[章节回卷]$/,
  /^Chapter\s*\d+.*$/i,
  /^\d+\s*[、.．].*$/
];
const CHAPTER_PATTERNS = [
  /^第\s*[\d０-９零〇一二三四五六七八九十百千万两]+\s*[章节回卷](?:$|[\s　:：]+\S)/u,
  /^chapter\s+\d+(?:$|[\s:：.–—-])/iu
];
export type NovelEncoding = NovelSource['encoding'];
export type NovelEncodingChoice = 'auto' | Exclude<NovelEncoding, 'utf-8-bom'>;

export function detectEncoding(arr: Uint8Array): NovelEncoding {
  if (arr[0] === 0xff && arr[1] === 0xfe) return 'utf-16le';
  if (arr[0] === 0xfe && arr[1] === 0xff) return 'utf-16be';
  if (arr.length >= 3 && arr[0] === 0xEF && arr[1] === 0xBB && arr[2] === 0xBF) return 'utf-8-bom';
  if (arr.includes(0)) {
    let even = 0, odd = 0;
    const pairs = Math.min(Math.floor(arr.length / 2), 512);
    for (let index = 0; index < pairs * 2; index += 2) {
      if (arr[index] === 0) even++;
      if (arr[index + 1] === 0) odd++;
    }
    if (arr.length % 2 === 0 && pairs > 1) {
      if (odd / pairs > 0.55 && even === 0) return 'utf-16le';
      if (even / pairs > 0.55 && odd === 0) return 'utf-16be';
    }
    throw new Error('无法自动确认 TXT 编码，请用文件选择器指定 UTF-8、GB18030 或 UTF-16。');
  }
  try { new TextDecoder('utf-8', { fatal: true }).decode(arr); return 'utf-8'; } catch { return 'gb18030'; }
}

export function decodeText(buffer: Uint8Array, encoding: NovelEncoding): string {
  try {
    const label = encoding === 'utf-8-bom' ? 'utf-8' : encoding;
    const text = new TextDecoder(label, { fatal: true }).decode(buffer);
    if (text.includes('\0') || text.charCodeAt(0) === 0xfffe) throw new Error('invalid text');
    return text;
  } catch {
    throw new Error(`无法按 ${encoding.toUpperCase()} 解码，请在文件选择器中指定编码后重试。`);
  }
}

export function isChapterLine(line: string, legacy = false): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.length > 100) return false;
  return (legacy ? LEGACY_CHAPTER_PATTERNS : CHAPTER_PATTERNS).some(p => p.test(trimmed));
}

interface LineBoundary {
  start: number;
  end: number;
  text: string;
}

function* iterLines(text: string): Generator<LineBoundary> {
  let i = 0;
  while (i < text.length) {
    const start = i;
    let end = text.length;
    let lineEndLen = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === '\n') { end = j; lineEndLen = 1; break; }
      if (text[j] === '\r') {
        end = j;
        lineEndLen = (j + 1 < text.length && text[j + 1] === '\n') ? 2 : 1;
        break;
      }
    }
    yield { start, end, text: text.slice(start, end) };
    i = end + lineEndLen;
  }
}

export function parseNovelText(
  fullText: string,
  title: string,
  encoding: NovelEncoding,
  legacyChapterHeadings = false
): NovelSource {
  if (new TextEncoder().encode(fullText).byteLength > NOVEL_MAX_FILE_SIZE_BYTES) {
    throw new Error(`文本过大，限制 ${NOVEL_MAX_FILE_SIZE_BYTES} 字节`);
  }
  const paragraphs: Paragraph[] = [];
  const chapters: Chapter[] = [];
  let currentChapter: Chapter | null = null;
  let chapterNum = 0;
  let paraId = 0;

  for (const line of iterLines(fullText)) {
    // Skip truly empty lines
    if (line.text.length === 0) continue;
    if (paragraphs.length >= NOVEL_MAX_PARAGRAPHS) {
      throw new Error(`段落过多，限制 ${NOVEL_MAX_PARAGRAPHS} 段`);
    }
    const trimmed = line.text.trim();

    if (isChapterLine(trimmed, legacyChapterHeadings)) {
      if (!currentChapter && paragraphs.length > 0) chapters.push({id:'ch-0',title:'序言',paragraphStartIdx:0,paragraphEndIdx:paragraphs.length});
      chapterNum++;
      if (currentChapter) currentChapter.paragraphEndIdx = paragraphs.length;
      currentChapter = {
        id: `ch-${chapterNum}`,
        title: trimmed,
        paragraphStartIdx: paragraphs.length,
        paragraphEndIdx: paragraphs.length
      };
      chapters.push(currentChapter);
    }
    paragraphs.push({
      id: `p-${paraId}`,
      text: line.text,
      start: line.start,
      end: line.end
    });
    paraId++;
  }

  if (currentChapter) currentChapter.paragraphEndIdx = paragraphs.length;
  if (chapters.length === 0 && paragraphs.length > 0) {
    chapters.push({
      id: 'ch-1',
      title: title || '全文',
      paragraphStartIdx: 0,
      paragraphEndIdx: paragraphs.length
    });
  }
  return {
    title: title || '未命名小说',
    encoding,
    fullText,
    paragraphs,
    chapters
  };
}

export function getChapterParagraphs(novel: NovelSource, chapterId: string): Paragraph[] {
  const chapter = novel.chapters.find(c => c.id === chapterId);
  if (!chapter) return [];
  return novel.paragraphs.slice(chapter.paragraphStartIdx, chapter.paragraphEndIdx);
}

export function getParagraphById(novel: NovelSource, id: string): Paragraph | undefined {
  const idx = idToIndex(id);
  if (idx < 0 || idx >= novel.paragraphs.length) return undefined;
  const p = novel.paragraphs[idx];
  return p.id === id ? p : undefined;
}

export function idToIndex(id: string): number {
  const m = id.match(/^p-(\d+)$/);
  return m ? parseInt(m[1], 10) : -1;
}

export function indexToId(idx: number): string { return `p-${idx}`; }
