import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Project } from '../../src/shared/schema';
import { CharacterSchema, DialogueLineSchema } from '../../src/shared/schema';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { LiveReader } from '../../src/main/renpy/live-reader';
import {
  LIVE_SCRIPT_VERSION,
  LIVE_SESSION_FILE,
  createLiveStory,
  livePageIndex,
  liveUnitLabel,
  type LiveStory,
  type LiveStoryUnit
} from '../../src/main/renpy/live-story';
import { renpySha256 } from '../../src/main/renpy/story';
import { renpyTextLiteral } from '../../src/main/renpy/script';

let fixtureCounter = 0;

function project(text: string, title = '测试小说'): Project {
  const value = createProject(text, title);
  value.id = `proj-live-fixture-${++fixtureCounter}`;
  return value;
}

/**
 * 3 chapters, 124 paragraphs (>100), >24,000 characters and one paragraph
 * over 5,000 characters. It deliberately exceeds every legacy AI-window cap.
 */
function largeProject(): Project {
  const parts: string[] = [];
  let paragraph = 0;
  for (let chapter = 1; chapter <= 3; chapter++) {
    parts.push(`第${chapter}章 ${['开端', '转折', '终章'][chapter - 1]}`);
    for (let index = 0; index < 40; index++) {
      paragraph++;
      const body = `第${paragraph}段。${'夜色沉下来，风从窗外掠过。'.repeat(15)}`;
      parts.push(body);
    }
    if (chapter === 2) {
      paragraph++;
      parts.push(`第${paragraph}段。${'这是一段很长的原文。'.repeat(520)}`);
    }
  }
  return project(parts.join('\n'), '实时阅读长卷');
}

function unitFiles(live: LiveStory): string {
  return [...live.files.entries()]
    .filter(([file]) => file.startsWith('game/chapters/'))
    .map(([, contents]) => String(contents))
    .join('\n');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function paragraphUnits(units: LiveStoryUnit[], paragraphId: string): LiveStoryUnit[] {
  return units.filter(unit => unit.paragraphId === paragraphId);
}

describe('2VN live reader M1 base story', () => {
  it('recovers exactly the live ordinals from source alone and stops one page past the high water mark', async () => {
    const value = project(['第一章 归来', '四周一片漆黑。', '　', '他说：“等一下。”她梦见自己来到湖边，醒来后他打开了手电。',
      '山路漫长。👩‍🚀'.repeat(124), ...Array.from({length: 270}, () => '前方的路还很长。'), '　'].join('\n'));
    const expected = createLiveStory(value).units.map(({ ordinal, paragraphIndex, sourceStart, sourceEnd }) =>
      ({ ordinal, paragraphIndex, sourceStart, sourceEnd }));
    const input = { novel: value.novel };
    expect(await livePageIndex(input)).toEqual(expected);
    expect(await livePageIndex(input, 0)).toEqual(expected.slice(0, 2));
    expect(await livePageIndex(input, 91)).toEqual(expected.slice(0, 93));
    expect(await livePageIndex(input, expected.length - 1)).toEqual(expected);
  });

  it('preserves a long source and keeps sentence endings and joined emoji together', () => {
    const first = '林间的小路蜿蜒向前，'.repeat(5) + '风停了。';
    const text = first + '雾'.repeat(33) + '👩‍🚀' + '云'.repeat(96);
    const live = createLiveStory(project(text));
    const pages = live.units.map(unit => text.slice(unit.sourceStart, unit.sourceEnd));
    expect(pages.join('')).toBe(text);
    expect(pages[0]).toBe(first);
    expect(pages.some(page => page.includes('👩‍🚀'))).toBe(true);
    expect(pages.every(page => page.length <= 90 && page.length > 9)).toBe(true);
  });

  it.each([
    { version: 'live-v5', text: '山路延伸到河岸。'.repeat(30) + '\n第二段。', ordinal: 1, expectedParagraph: 1 },
    { version: 'live-v4', text: '女生反映：隔壁宿舍的灯还亮着，后来她梦到自己走到走廊，门开了。\n第二段。', ordinal: 1, expectedParagraph: 1 },
    { version: 'live-v3', text: '“请进。”沈青说，“快进来。”\n第二段。', ordinal: 1, expectedParagraph: 1 },
    { version: 'live-v1', text: '沈青说：“等等。”\n第二段。\n第三段。', ordinal: 1, expectedParagraph: 1 },
    { version: 'live-v2', text: '甲。\n　\n乙。\n丙。', ordinal: 2, expectedParagraph: 2 },
    { version: 'live-v2', text: '甲。\n　\n乙。', ordinal: 1, expectedParagraph: 2 },
    { version: 'live-v2', text: '甲。\n乙。\n　', ordinal: 2, expectedParagraph: 1 }
  ])('recovers $version ordinal $ordinal by original offset (paragraph $expectedParagraph)', async ({ version, text, ordinal, expectedParagraph }) => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-migration-'));
    const value = project(text);
    value.version = '0.2.1';
    const source = renpySha256(value.novel.fullText);
    const projectKey = renpySha256(value.id);
    const root = path.join(dataDirectory, 'runtime-reader');
    const legacy = path.join(root, projectKey, `${version}-${source}`);
    const oldUnits = value.novel.paragraphs.map(paragraph => ({ paragraphId: paragraph.id, sourceStart: paragraph.start }));
    const timestamp = Date.now();
    const reader = new LiveReader({ dataDirectory, validateProject, validateImage: () => null,
      resolveSdk: async () => { throw new Error('recovery does not launch the game'); } });
    try {
      await fs.mkdir(legacy, { recursive: true });
      await Promise.all([
        fs.writeFile(path.join(root, 'last-reader.json'), JSON.stringify({ projectKey, source,
          scriptVersion: version === 'live-v1' ? undefined : version })),
        fs.writeFile(path.join(legacy, 'inkscene-recovery.json'), JSON.stringify(value)),
        fs.writeFile(path.join(legacy, 'source_manifest.json'), JSON.stringify({
          projectId: value.id, sourceSha256: source, units: oldUnits
        })),
        fs.writeFile(path.join(legacy, 'inkscene-reader-checkpoint.json'), JSON.stringify({
          ordinal, furthestOrdinal: oldUnits.length - 1, timestamp, sourceFingerprint: source
        }))
      ]);
      expect(LIVE_SCRIPT_VERSION).not.toBe(version);
      expect(await reader.recoverLast()).toMatchObject({ id: value.id, version: '0.2.1',
        readingProgress: { paragraphIdx: expectedParagraph, timestamp: new Date(timestamp).toISOString() } });
    } finally {
      const actual = await fs.realpath(dataDirectory);
      const temporaryRoot = await fs.realpath(os.tmpdir());
      if (path.dirname(actual) !== temporaryRoot || !path.basename(actual).startsWith('inkscene-live-migration-')) {
        throw new Error('Invalid migration fixture cleanup path');
      }
      await fs.rm(actual, { recursive: true, force: true });
    }
  });

  it('creates a contiguous zero-based unit chain covering every source paragraph', () => {
    const value = largeProject();
    expect(value.novel.fullText.length).toBeGreaterThan(24_000);
    expect(value.novel.paragraphs.length).toBeGreaterThan(100);
    expect(value.novel.chapters).toHaveLength(3);

    const live = createLiveStory(value);
    expect(live.units.length).toBeGreaterThan(120);
    expect(live.units.map(unit => unit.ordinal)).toEqual(
      Array.from({ length: live.units.length }, (_, index) => index)
    );
    expect(live.units.length).toBe(live.story.events.length);
    expect(live.story.mode).toBe('text');
    expect(live.story.assets).toEqual([]);
    expect(live.story.characters).toEqual([]);
    expect(live.story.scenes).toEqual([]);

    for (let index = 1; index < live.units.length; index++) {
      const previous = live.units[index - 1];
      const current = live.units[index];
      expect(current.paragraphIndex).toBeGreaterThanOrEqual(previous.paragraphIndex);
      if (current.paragraphId === previous.paragraphId) {
        expect(current.segmentIndex).toBe(previous.segmentIndex + 1);
        expect(current.sourceStart).toBe(previous.sourceEnd);
      } else {
        expect(current.segmentIndex).toBe(0);
        expect(current.sourceStart).toBe(
          live.story.paragraphs[current.paragraphIndex].start
        );
      }
    }

    for (const paragraph of live.story.paragraphs) {
      const units = paragraphUnits(live.units, paragraph.id);
      expect(units[0].segmentIndex).toBe(0);
      expect(units[0].sourceStart).toBe(paragraph.start);
      expect(units[units.length - 1].sourceEnd).toBe(paragraph.end);
      expect(units.map(unit => value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd)).join(''))
        .toBe(paragraph.text);
    }

    const source = live.files.get('source.txt');
    expect(Buffer.isBuffer(source)).toBe(true);
    expect((source as Buffer).toString('utf8')).toBe(value.novel.fullText);
  });

  it('skips legacy whitespace-only paragraphs instead of emitting blank narration units', () => {
    const value = project('第一段。\n第二段。');
    value.novel = {
      ...value.novel,
      fullText: '第一段。\n \n第二段。',
      paragraphs: [
        { id: 'p-0', text: '第一段。', start: 0, end: 4 },
        { id: 'p-1', text: ' ', start: 5, end: 6 },
        { id: 'p-2', text: '第二段。', start: 7, end: 11 }
      ],
      chapters: [{ id: 'ch-1', title: '测试小说', paragraphStartIdx: 0, paragraphEndIdx: 3 }]
    };
    const live = createLiveStory(value);
    expect(live.units.map(unit => value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd)))
      .toEqual(['第一段。', '第二段。']);
    expect(live.units.every(unit => value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd).trim().length > 0))
      .toBe(true);
  });

  it('keeps source offsets and only emits readable labels across whitespace splits and an empty preface', () => {
    const original = ['　', '第一章 开端', ' '.repeat(90) + '正文。', '末尾。' + '　'.repeat(100),
      '甲。' + ' '.repeat(180) + '乙。'].join('\n');
    const live = createLiveStory(project(original));
    const manifest = JSON.parse(String(live.files.get('source_manifest.json')));
    const slices = live.units.map(unit => original.slice(unit.sourceStart, unit.sourceEnd));
    expect(slices.map(slice => slice.trim())).toEqual(['第一章 开端', '正文。', '末尾。', '甲。', '乙。']);
    expect(live.files.get('source.txt')?.toString()).toBe(original);
    expect(manifest.events).toHaveLength(slices.length);
    expect(unitFiles(live)).toContain(`label ${manifest.chapters[0].label}:\n    jump ${liveUnitLabel(0)}`);
    for (const [index, unit] of live.units.entries()) {
      expect(unit.ordinal).toBe(index);
      expect(manifest.events[index]).toMatchObject({ paragraphId: unit.paragraphId,
        label: liveUnitLabel(index), sourceStart: unit.sourceStart, sourceEnd: unit.sourceEnd });
      expect(unitFiles(live)).toContain(`inkscene_narrator ${renpyTextLiteral(slices[index])} id ${unit.label}`);
    }
  });

  it('splits a paragraph over 5,000 characters without rewriting any slice', () => {
    const value = largeProject();
    const longParagraph = value.novel.paragraphs.find(paragraph => paragraph.text.length > 5_000);
    expect(longParagraph).toBeDefined();

    const live = createLiveStory(value);
    const units = paragraphUnits(live.units, longParagraph!.id);
    expect(units.length).toBeGreaterThan(50);
    for (const unit of units) {
      expect(value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd))
        .toBe(live.story.events[unit.ordinal].type === 'narration'
          ? (live.story.events[unit.ordinal] as { text: string }).text
          : '');
      expect(unit.sourceStart).toBeGreaterThanOrEqual(longParagraph!.start);
      expect(unit.sourceEnd).toBeLessThanOrEqual(longParagraph!.end);
    }
    expect(units.map(unit =>
      value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd)).join(''))
      .toBe(longParagraph!.text);
  });

  it('emits native say statements with one stable explicit label/id and a position hook', () => {
    const value = project('第一段。\n第二段。');
    const live = createLiveStory(value);
    const script = String(live.files.get('game/script.rpy'));
    const chapters = unitFiles(live);

    expect(script).toContain('default inkscene_position = -1');
    expect(script).toContain('label start:');
    expect(script).toContain('jump expression ("inkscene_live_u%08d" % inkscene_start_ordinal)');
    expect(script).toContain(LIVE_SESSION_FILE);
    expect(script).toContain('label inkscene_finish:');
    // Ren'Py's store shadows `dict` with RevertableDict, so a plain
    // `isinstance(session, dict)` check rejects data loaded by json.load.
    expect(script).toContain('if not hasattr(session, "get"):');
    expect(script).not.toContain('isinstance(session, dict)');

    for (const unit of live.units) {
      const next = live.units[unit.ordinal + 1]?.label ?? 'inkscene_finish';
      const block = new RegExp([
        `label ${escapeRegExp(unit.label)}:`,
        `    \\$ inkscene_position = ${unit.ordinal}`,
        `    inkscene_narrator .+ id ${escapeRegExp(unit.label)}`,
        `    jump ${escapeRegExp(next)}`
      ].join('\\n'));
      expect(chapters).toMatch(block);
    }
    expect(chapters.match(/inkscene_narrator /g)).toHaveLength(live.units.length);
    expect(chapters).not.toMatch(/^\s*(scene|show|hide|image|play|stop)\b/m);
    expect(chapters).not.toContain('inkscene_char_');
    expect(live.units[0].label).toBe(liveUnitLabel(0));
    expect(live.units.every(unit => liveUnitLabel(unit.ordinal) === unit.label)).toBe(true);
  });

  it('preserves Chinese punctuation, brackets, braces, quotes and backslashes as inert text', () => {
    const original = '甲说：“A "B" [变量] {b} 100% C:\\temp 〖注〗”';
    const value = project(original);
    const live = createLiveStory(value);
    const chapters = unitFiles(live);
    const literal = renpyTextLiteral(original);
    const pieces = live.units.map(unit => original.slice(unit.sourceStart, unit.sourceEnd));
    expect(pieces).toEqual(['甲说：', '“A "B" [变量] {b} 100% C:\\temp 〖注〗”']);
    live.units.forEach((unit, index) => {
      expect(chapters).toContain(`inkscene_narrator ${renpyTextLiteral(pieces[index])} id ${unit.label}`);
    });

    // Same documented Ren'Py say-lexer round-trip used by the export tests.
    const lexed = literal.slice(1, -1).replace(/[ \n]+/g, ' ').replace(/\\(?:u([0-9a-f]{4})|(.))/gi, (_all, hex, escaped) => {
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      return escaped === 'n' ? '\n' : escaped;
    });
    const presented = lexed.replaceAll('%%', '%').replaceAll('[[', '[').replaceAll('{{', '{').replaceAll('〖〖', '〖');
    expect(presented).toBe(original);
  });

  it('writes the shared source manifest shape plus stable live units at parity offsets', () => {
    const value = largeProject();
    const live = createLiveStory(value);
    const contents = live.files.get('source_manifest.json');
    expect(typeof contents).toBe('string');
    const manifest = JSON.parse(String(contents));

    expect(manifest).toMatchObject({
      schemaVersion: 1,
      generator: '2VN',
      projectId: value.id,
      title: value.novel.title,
      mode: 'text',
      sourceSha256: renpySha256(value.novel.fullText),
      originalSource: {
        encoding: value.novel.encoding,
        path: 'source.txt',
        paragraphCount: value.novel.paragraphs.length,
        fullTextSha256: renpySha256(value.novel.fullText)
      },
      live: {
        schemaVersion: 1,
        scriptVersion: LIVE_SCRIPT_VERSION,
        unitCount: live.units.length,
        sessionFile: LIVE_SESSION_FILE
      }
    });
    expect(manifest.assets).toEqual([]);
    expect(manifest.characters).toEqual([]);
    expect(manifest.scenes).toEqual([]);
    expect(manifest.units).toEqual(live.units);
    expect(manifest.events).toHaveLength(live.units.length);

    for (const unit of live.units) {
      const paragraph = live.story.paragraphs[unit.paragraphIndex];
      expect(paragraph.id).toBe(unit.paragraphId);
      expect(manifest.paragraphs[unit.paragraphIndex]).toMatchObject({
        id: unit.paragraphId,
        chapterId: unit.chapterId,
        start: paragraph.start,
        end: paragraph.end
      });
      const event = manifest.events[unit.ordinal];
      expect(event).toMatchObject({
        chapterId: unit.chapterId,
        paragraphId: unit.paragraphId,
        sourceStart: unit.sourceStart,
        sourceEnd: unit.sourceEnd,
        label: unit.label,
        type: 'narration',
        technical: false
      });
      expect(value.novel.fullText.slice(unit.sourceStart, unit.sourceEnd))
        .toBe((live.story.events[unit.ordinal] as { text: string }).text);
    }
  });

  it('writes the separate session file with a safe default start and no secrets', () => {
    const value = largeProject();
    const live = createLiveStory(value);
    const session = JSON.parse(String(live.files.get(LIVE_SESSION_FILE)));

    expect(session).toEqual({
      schemaVersion: 1,
      mode: LIVE_SCRIPT_VERSION,
      scriptVersion: LIVE_SCRIPT_VERSION,
      projectId: value.id,
      sourceSha256: renpySha256(value.novel.fullText),
      unitCount: live.units.length,
      startingOrdinal: 0
    });
    expect(live.files.has('game/script.rpy')).toBe(true);
    expect([...live.files.keys()].some(file => file.startsWith('game/chapters/'))).toBe(true);
    expect([...live.files.keys()].some(file => /\.(?:png|jpg|webp)$/i.test(file))).toBe(false);
    expect([...live.files.keys()].some(file => file.startsWith('game/audio/'))).toBe(false);
  });

  it('keeps byte-identical output when mutable dialogue and plan metadata change', () => {
    const value = project('甲说：“你好。”\n雪落下来。\n第三段。');
    const first = createLiveStory(value);

    value.characters.push(CharacterSchema.parse({ id: 'char-a', name: '甲' }));
    value.dialogueLines.push(DialogueLineSchema.parse({
      paragraphId: 'p-0',
      speakerId: 'char-a',
      speakerName: '甲',
      emotion: 'happy',
      isNarration: false,
      isInternalThought: false
    }));
    value.visualStyle.status = 'approved';
    value.visualStyle.version = 7;
    value.visualStyle.evidenceParagraphIds = ['p-0'];
    value.readingPlan = {
      status: 'approved',
      startIdx: 0,
      endIdx: 2,
      styleVersion: 7,
      designVersions: {},
      sceneVersions: {},
      sceneKeys: {},
      autoContinue: false,
      paused: true,
      approvedAt: '2026-11-19T00:00:00.000Z'
    };

    const second = createLiveStory(value);
    expect(second.units).toEqual(first.units);
    expect([...second.files.keys()]).toEqual([...first.files.keys()]);
    for (const [file, contents] of first.files) {
      const changed = second.files.get(file);
      if (Buffer.isBuffer(contents)) {
        expect(changed).toEqual(contents);
      } else {
        expect(changed).toBe(contents);
      }
    }

    const script = String(second.files.get('game/script.rpy'));
    const chapters = unitFiles(second);
    expect(script).not.toContain('define c_');
    expect(script).not.toContain('happy');
    expect(chapters).not.toMatch(/^\s*(dialogue|show|scene)\b/m);
    expect(second.story.characters).toEqual([]);
  });
});
