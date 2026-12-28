import { describe, it, expect } from 'vitest';
import { parseNovelText, decodeText, detectEncoding, isChapterLine } from '../../src/shared/novel-parser';

describe('novel-parser', () => {
  describe('source preservation', () => {
    it('LF text: paragraph.text === fullText.slice(start, end)', () => {
      const text = '第一行\n第二行\n第三行';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.length).toBe(3);
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
    });

    it('CRLF text: preserves original offsets and text', () => {
      const text = '第一章 测试\r\n\r\n第一段落\r\n第二段落';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.length).toBe(3); // chapter + 2 paras
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
      // Verify CRLF is preserved in fullText
      expect(result.fullText).toBe(text);
      expect(result.fullText.includes('\r\n')).toBe(true);
    });

    it('CR-only line endings', () => {
      const text = 'para1\rpara2\rpara3';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.length).toBe(3);
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
    });

    it('preserves leading/trailing spaces in paragraphs', () => {
      const text = '  带前导空格  \n\t带制表符\n　　全角空格开头';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.length).toBe(3);
      expect(result.paragraphs[0].text).toBe('  带前导空格  ');
      expect(result.paragraphs[1].text).toBe('\t带制表符');
      expect(result.paragraphs[2].text).toBe('　　全角空格开头');
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
    });

    it('handles emoji and mixed scripts correctly', () => {
      const text = 'Hello世界👋\n第二段落🎨测试';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.length).toBe(2);
      expect(result.paragraphs[0].text).toBe('Hello世界👋');
      expect(result.paragraphs[1].text).toBe('第二段落🎨测试');
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
    });

    it('skips truly empty lines but preserves non-empty whitespace-only lines', () => {
      const text = 'para1\n\n   \npara2';
      const result = parseNovelText(text, 'test', 'utf-8');
      // Empty line skipped, whitespace-only line ("   ") NOT skipped
      expect(result.paragraphs.length).toBe(3);
      expect(result.paragraphs[0].text).toBe('para1');
      expect(result.paragraphs[1].text).toBe('   ');
      expect(result.paragraphs[2].text).toBe('para2');
      for (const p of result.paragraphs) {
        expect(p.text).toBe(text.slice(p.start, p.end));
      }
    });
  });

  describe('chapter detection', () => {
    it('accepts chapter punctuation and rejects ordinary numbered prose', () => {
      for (const title of ['第一章：夜雨', '第一章　夜雨', '第十二回', '第三卷', 'Chapter 12']) expect(isChapterLine(title)).toBe(true);
      for (const body of ['1、带伞', '2. 林乔推门走进来', 'Chapter 125th is a note']) expect(isChapterLine(body)).toBe(false);
    });
    it('detects Chinese chapter headings', () => {
      const text = '第一章 初遇\n\n雨后清晨\n\n第二章 离别\n夕阳西下';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.chapters.length).toBe(2);
      expect(result.chapters[0].title).toBe('第一章 初遇');
      expect(result.chapters[1].title).toBe('第二章 离别');
    });

    it('creates default chapter when none detected', () => {
      const text = 'just some\nplain text';
      const result = parseNovelText(text, '我的标题', 'utf-8');
      expect(result.chapters.length).toBe(1);
      expect(result.chapters[0].title).toBe('我的标题');
    });
  });

  describe('encoding detection', () => {
    it('round-trips UTF-16 LE and BE BOM text and rejects undecidable binary text', () => {
      const payload = Buffer.from('第一章：夜雨\r\n林乔说：“你好。”', 'utf16le');
      const le = Buffer.concat([Buffer.from([0xff, 0xfe]), payload]);
      const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(payload).swap16()]);
      expect(detectEncoding(le)).toBe('utf-16le');
      expect(detectEncoding(be)).toBe('utf-16be');
      expect(decodeText(le, 'utf-16le')).toBe(decodeText(be, 'utf-16be'));
      expect(() => detectEncoding(new Uint8Array([0, 0, 1, 0, 0]))).toThrow(/指定/);
    });
    it('detects UTF-8 BOM', () => {
      const buf = new Uint8Array([0xEF, 0xBB, 0xBF, 0x48, 0x69]);
      expect(detectEncoding(buf)).toBe('utf-8-bom');
    });

    it('detects UTF-8 without BOM', () => {
      const buf = new TextEncoder().encode('Hello 世界');
      expect(detectEncoding(buf)).toBe('utf-8');
    });

    it('decodes UTF-8 BOM correctly', () => {
      const buf = new Uint8Array([0xEF, 0xBB, 0xBF, 0x48, 0x69]);
      expect(decodeText(buf, 'utf-8-bom')).toBe('Hi');
    });
  });

  describe('paragraph IDs', () => {
    it('generates sequential p-N IDs', () => {
      const text = 'a\nb\nc';
      const result = parseNovelText(text, 'test', 'utf-8');
      expect(result.paragraphs.map(p => p.id)).toEqual(['p-0', 'p-1', 'p-2']);
    });
  });
});
