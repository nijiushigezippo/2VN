import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import type { Project } from '../../src/shared/schema';
import { CharacterSchema, SceneSchema } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import { createRenpyStory, renpySha256, type RenpyStory, type RenpyEvent } from '../../src/main/renpy/story';
import { renderRenpyFiles, renpyTextLiteral } from '../../src/main/renpy/script';

it('compiles a shared paragraph into original narration and two source-confirmed speakers', () => {
  // Cue prose is narration; only the quoted span is dialogue. The exact source
  // partition is preserved byte-for-byte.
  const parts = ['远处响过钟声。林乔说：', '“到了。”', '沈青问：', '“几点？”'];
  const speakerIds: Array<string | null> = [null, 'char-lin', null, 'char-shen'];
  const original = parts.join('');
  const project = createProject(original, '多人对白');
  project.characters = [
    CharacterSchema.parse({ id: 'char-lin', name: '林乔' }),
    CharacterSchema.parse({ id: 'char-shen', name: '沈青' })
  ];
  project.dialogueLines = [{
    paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
    isNarration: true, isInternalThought: false,
    segments: parts.map((part, index) => {
      const start = parts.slice(0, index).join('').length;
      return { type: speakerIds[index] ? 'dialogue' : 'narration', start, end: start + part.length,
        speakerId: speakerIds[index], speakerName: null, emotion: null };
    })
  }];
  const story = createRenpyStory(project, 'text');
  const lines = story.events.filter(event => event.type === 'narration' || event.type === 'dialogue');
  expect(lines.map(event => event.text)).toEqual(parts);
  expect(lines.map(event => event.type === 'dialogue'
    ? story.characters.find(character => character.id === event.characterId)?.name : null)).toEqual([null, '林乔', null, '沈青']);
  expect(String(renderRenpyFiles(story).get('source.txt'))).toBe(original);
  project.dialogueLines[0].segments![1].start++;
  // Invalid persisted segment metadata degrades losslessly to full narration.
  const fallback = createRenpyStory(project, 'text');
  expect(sayTexts(fallback)).toEqual([original]);
});

// ---------- minimal, valid PNG fixture builder (distinct bytes per colour) ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data]), 0), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngDataUrl(color: [number, number, number, number]): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(Buffer.from([0, ...color]));
  const bytes = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

// ---------- project fixtures ----------
let fixtureCounter = 0;

function project(text: string, title = '测试小说'): Project {
  const value = createProject(text, title);
  value.id = `proj-fixture-${++fixtureCounter}`;
  return value;
}

function approveStyle(value: Project): Project {
  value.visualStyle.status = 'approved';
  return value;
}

interface CharacterOptions {
  aliases?: string[];
  base?: 'approved' | 'missing' | 'legacy' | 'unapproved' | 'stale';
  color?: [number, number, number, number];
  expressions?: Record<string, { color?: [number, number, number, number]; stale?: boolean }>;
}

function addCharacter(value: Project, id: string, name: string, options: CharacterOptions = {}): void {
  const color = options.color ?? [40, 80, 120, 255];
  const baseMetaId = `meta-${id}-base`;
  const basePortrait = options.base === 'missing'
    ? null
    : options.base === 'legacy'
      ? { dataUrl: pngDataUrl(color) }
      : {
          dataUrl: pngDataUrl(color),
          meta: {
            id: baseMetaId,
            kind: 'base',
            status: options.base === 'unapproved' ? 'unreviewed' : 'approved',
            styleVersion: options.base === 'stale' ? 1 : 0,
            designVersion: 0,
            baseId: null,
            referenceId: null,
            createdAt: '',
            prompt: ''
          }
        };
  const expressionPortraits: Record<string, unknown> = {};
  for (const [slot, expression] of Object.entries(options.expressions ?? {})) {
    expressionPortraits[slot] = {
      dataUrl: pngDataUrl(expression.color ?? [0, 180, 0, 255]),
      meta: {
        id: `meta-${id}-${slot}`,
        kind: 'expression',
        status: expression.stale ? 'unreviewed' : 'approved',
        styleVersion: expression.stale ? 1 : 0,
        designVersion: 0,
        baseId: baseMetaId,
        referenceId: null,
        createdAt: '',
        prompt: ''
      }
    };
  }
  value.characters.push(CharacterSchema.parse({
    id,
    name,
    aliases: options.aliases ?? [],
    basePortrait,
    expressionPortraits,
    visualDesign: { status: 'unreviewed', version: 0 }
  }));
}

function addScene(
  value: Project,
  id: string,
  start: number,
  end: number,
  options: {
    type?: 'background' | 'illustration';
    evidence?: number[];
    present?: string[];
    location?: string;
    image?: 'approved' | 'missing' | 'legacy' | 'unapproved' | 'stale';
    color?: [number, number, number, number];
  } = {}
): void {
  const imageStatus = options.image ?? 'approved';
  const color = options.color ?? [20, 60, 100, 255];
  const image = imageStatus === 'missing'
    ? null
    : {
        dataUrl: pngDataUrl(color),
        meta: {
          id: `meta-${id}`,
          kind: options.type === 'illustration' ? 'illustration' : 'background',
          status: imageStatus === 'unapproved' ? 'unreviewed' : 'approved',
          styleVersion: imageStatus === 'stale' ? 1 : 0,
          designVersion: 0,
          promptVersion: 0,
          createdAt: '',
          prompt: ''
        }
      };
  value.scenes.push(SceneSchema.parse({
    id,
    paragraphStartIdx: start,
    paragraphEndIdx: end,
    type: options.type ?? 'background',
    location: options.location,
    promptStatus: 'approved',
    promptVersion: 0,
    presentCharacters: options.present ?? [],
    evidenceRefs: (options.evidence ?? []).map(index => ({
      paragraphId: `p-${index}`,
      quote: value.novel.paragraphs[index].text
    })),
    image
  }));
}

function addDialogue(value: Project, paragraphIndex: number, speakerId: string, name: string, emotion: string | null = null): void {
  value.dialogueLines.push({
    paragraphId: `p-${paragraphIndex}`,
    speakerId,
    speakerName: name,
    emotion,
    isNarration: false,
    isInternalThought: false
  });
}

function eventTypes(story: RenpyStory): string[] {
  return story.events.map(event => event.type);
}

function sayTexts(story: RenpyStory): string[] {
  return story.events
    .filter((event): event is Extract<RenpyEvent, { type: 'narration' | 'dialogue' }> =>
      event.type === 'narration' || event.type === 'dialogue')
    .map(event => event.text);
}

// ---------- tests ----------
describe('RenPy story projection', () => {
  it('rejects an empty/invalid project and corrupted source coverage', () => {
    expect(() => createRenpyStory({}, 'text')).toThrow();
    const value = project('甲说：“你好。”\r\n乙回答：“再见。”');
    value.novel.paragraphs[0].text = '被篡改';
    expect(() => createRenpyStory(value, 'text')).toThrow(/覆盖|偏移|不匹配/);
  });

  it('preserves a single chapter and all paragraphs in order', () => {
    const value = project('第一段。\r\n第二段。');
    const story = createRenpyStory(value, 'text');
    expect(story.chapters).toHaveLength(1);
    expect(story.paragraphCount).toBe(2);
    expect(story.paragraphs.map(item => item.text)).toEqual(['第一段。', '第二段。']);
    expect(sayTexts(story)).toEqual(['第一段。', '第二段。']);
    expect(story.assets).toEqual([]);
    expect(story.issues).toEqual([]);
  });

  it('creates one ordered jump chain across multiple chapters', () => {
    const value = project('第1章 开端\n甲说：“你好。”\n第2章 转折\n乙回答：“再见。”');
    const story = createRenpyStory(value, 'text');
    expect(story.chapters.map(item => item.title)).toEqual(['第1章 开端', '第2章 转折']);
    const files = renderRenpyFiles(story);
    const chapterFiles = [...files.keys()].filter(key => key.startsWith('game/chapters/').valueOf());
    expect(chapterFiles).toHaveLength(2);
    const script = files.get('game/script.rpy') as string;
    expect(script).toContain(`label start:\n    jump inkscene_chapter_${story.chapters[0].key}`);
    const first = files.get(`game/chapters/${story.chapters[0].key}.rpy`) as string;
    const second = files.get(`game/chapters/${story.chapters[1].key}.rpy`) as string;
    expect(first).toContain(`jump inkscene_chapter_${story.chapters[1].key}`);
    expect(second).toContain('jump inkscene_finish');
  });

  it('keeps duplicate role names safe with distinct stable ASCII identifiers', () => {
    const value = project('甲说：“一。”\n甲说：“二。”');
    addCharacter(value, 'char-a', '甲');
    addCharacter(value, 'char-b', '甲');
    addDialogue(value, 0, 'char-a', '甲');
    addDialogue(value, 1, 'char-b', '甲');
    const story = createRenpyStory(value, 'text');
    expect(story.characters.map(item => item.name)).toEqual(['甲', '甲']);
    expect(story.characters.map(item => item.id)).toHaveLength(2);
    expect(new Set(story.characters.map(item => item.id)).size).toBe(2);
    const dialogue = story.events.filter(event => event.type === 'dialogue');
    expect(dialogue).toHaveLength(2);
    const ids = new Map(story.characters.map(item => [item.sourceId, item.id]));
    expect(dialogue[0]).toMatchObject({ characterId: ids.get('char-a') });
    expect(dialogue[1]).toMatchObject({ characterId: ids.get('char-b') });
  });

  it('deduplicates identical portrait bytes while retaining both character references', () => {
    const value = project('甲说：“一。”\n乙说：“二。”');
    addCharacter(value, 'char-a', '甲', { color: [10, 20, 30, 255] });
    addCharacter(value, 'char-b', '乙', { color: [10, 20, 30, 255] });
    addDialogue(value, 0, 'char-a', '甲');
    addDialogue(value, 1, 'char-b', '乙');
    const story = createRenpyStory(value, 'visual');
    const portraits = story.assets.filter(asset => asset.kind === 'portrait');
    expect(portraits).toHaveLength(1);
    expect(portraits[0].sourceRefs.map(ref => ref.characterId).sort())
      .toEqual(story.characters.map(item => item.id).sort());
    expect(story.events.filter(event => event.type === 'character_show')).toHaveLength(2);
  });

  it('maps chapter scenes and backgrounds to stable source events', () => {
    const value = approveStyle(project(
      '第1章 开端\n甲说：“你好。”\n第2章 转折\n乙走进大厅。\n乙回答：“再见。”'
    ));
    addCharacter(value, 'char-a', '甲');
    addCharacter(value, 'char-b', '乙');
    addScene(value, 'scene-1', 0, 2, { evidence: [0], present: ['char-a'] });
    addScene(value, 'scene-2', 3, 5, { evidence: [3], location: '大厅', present: ['char-b'], color: [78, 56, 35, 255] });
    addDialogue(value, 1, 'char-a', '甲');
    addDialogue(value, 4, 'char-b', '乙');
    const story = createRenpyStory(value, 'visual');
    const changes = story.events.filter(event => event.type === 'scene_change');
    expect(changes).toHaveLength(3);
    expect(changes.map(event => event.chapterId)).toEqual(['ch-1', 'ch-1', 'ch-2']);
    const files = renderRenpyFiles(story);
    for (const chapter of story.chapters) {
      const contents = files.get(`game/chapters/${chapter.key}.rpy`) as string;
      expect(contents).toMatch(/show inkscene_bg_a_[0-9a-f]{16} as inkscene_backdrop at inkscene_bg onlayer inkscene_background/);
      expect(contents).toContain('inkscene_layer_mix("inkscene_background"');
    }
  });

  it('keeps narration when a speaker annotation is not confirmed in the same paragraph', () => {
    const value = approveStyle(project('“你好。”\n甲点点头。'));
    addCharacter(value, 'char-a', '甲');
    addScene(value, 'scene-1', 0, 2, { evidence: [1], present: ['char-a'] });
    addDialogue(value, 0, 'char-a', '甲');
    const story = createRenpyStory(value, 'visual');
    const first = story.events.find(event => event.type === 'narration' || event.type === 'dialogue');
    expect(first).toMatchObject({ type: 'narration', paragraphId: 'p-0' });
    const shows = story.events.filter(event => event.type === 'character_show');
    expect(shows.every(event => event.paragraphId === 'p-1')).toBe(true);
  });

  it('keeps the previous backdrop until the next one is evidence-confirmed and never emits a naked scene', () => {
    const value = approveStyle(project('书房。\n她合上书。\n她走到街道。\n雨落在街上。\n她撑起伞。'));
    addScene(value, 'scene-1', 0, 2, { evidence: [0] });
    addScene(value, 'scene-2', 2, 5, { evidence: [2, 3], location: '街道', color: [76, 51, 30, 255] });
    const story = createRenpyStory(value, 'visual');
    const changes = story.events.filter(event => event.type === 'scene_change');
    expect(changes.map(event => [event.paragraphId, !!event.assetId, event.placeholder === true])).toEqual([
      ['p-0', true, true], ['p-1', true, false], ['p-4', true, false]
    ]);
    const chapter = renderRenpyFiles(story).get(`game/chapters/${story.chapters[0].key}.rpy`) as string;
    expect(chapter).not.toMatch(/^    scene$/m);
    expect(chapter).toMatch(/^    show inkscene_bg_a_[0-9a-f]{16} as inkscene_backdrop at inkscene_bg onlayer inkscene_background$/m);
  });

  it('uses actual annotated speakers only when source confirms them and keeps mixed prose intact', () => {
    const text = '甲说：“你好。”然后甲笑了。';
    const value = project(text);
    addCharacter(value, 'char-a', '甲');
    addDialogue(value, 0, 'char-a', '甲');
    const story = createRenpyStory(value, 'text');
    expect(story.events.map(event => event.type)).toEqual(['narration', 'dialogue', 'narration']);
    expect(story.events.map(event => event.text).join('')).toBe(text);
    expect(story.events[1]).toMatchObject({ type: 'dialogue', text: '“你好。”' });
  });

  it('gates CG display on evidence-confirmed source timing instead of scene-start guesses', () => {
    const value = approveStyle(project('开场。\n铺垫。\n画面出现。\n她驻足。\n收束。'));
    addScene(value, 'scene-2', 0, 4, { type: 'illustration', evidence: [2] });
    const story = createRenpyStory(value, 'visual');
    const show = story.events.find(event => event.type === 'cg_show');
    expect(show).toMatchObject({ paragraphId: 'p-3', sourceStart: value.novel.paragraphs[3].start });
    const hide = story.events.find(event => event.type === 'cg_hide');
    expect(hide).toMatchObject({ paragraphId: 'p-4' });
    expect(story.events.filter(event => event.type === 'cg_show')).toHaveLength(1);
  });

  it('does not invent CG when an illustration has no source evidence', () => {
    const value = approveStyle(project('开场。\n收束。'));
    addScene(value, 'scene-2', 0, 2, { type: 'illustration' });
    const story = createRenpyStory(value, 'visual');
    expect(story.events.some(event => event.type === 'cg_show')).toBe(false);
    expect(story.issues).toContainEqual(expect.objectContaining({
      code: 'cg_evidence_missing', resourceId: 'scene-2', paragraphId: 'p-0'
    }));
  });

  it('refuses legacy, unapproved and stale visual assets with concrete issues', () => {
    const value = approveStyle(project('甲说：“你好。”'));
    addCharacter(value, 'char-a', '甲', { base: 'legacy' });
    addScene(value, 'scene-1', 0, 1, { image: 'unapproved', evidence: [0] });
    addDialogue(value, 0, 'char-a', '甲');
    const story = createRenpyStory(value, 'visual');
    expect(story.events.filter(event => event.type === 'character_show')).toHaveLength(0);
    // The frame still shows a neutral background-layer placeholder, never a
    // claimed scene image and never a naked `scene`.
    const changes = story.events.filter(event => event.type === 'scene_change');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ placeholder: true, assetId: expect.any(String) });
    expect(story.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'portrait_legacy_unreviewed', 'background_not_approved'
    ]));
    expect(story.issues.every(issue => issue.resourceId !== '' && issue.paragraphId !== '')).toBe(true);
  });

  it('reports missing resources with code, resourceId and paragraphId and can explicitly downgrade to text', () => {
    const value = approveStyle(project('甲说：“你好。”\n雪落下来。'));
    addCharacter(value, 'char-a', '甲', { base: 'missing' });
    addScene(value, 'scene-1', 0, 2, { image: 'missing', evidence: [1] });
    addDialogue(value, 0, 'char-a', '甲');
    const visual = createRenpyStory(value, 'visual');
    expect(visual.issues).toContainEqual({
      code: 'portrait_missing', resourceId: 'char-a', paragraphId: 'p-0',
      message: expect.stringContaining('甲')
    });
    expect(visual.issues).toContainEqual(expect.objectContaining({
      code: 'background_missing', resourceId: 'scene-1', paragraphId: 'p-1'
    }));
    const text = createRenpyStory(value, 'text');
    expect(text.mode).toBe('text');
    expect(text.assets).toEqual([]);
    expect(text.issues).toEqual([]);
    expect(text.events.filter(event => event.type !== 'narration' && event.type !== 'dialogue')).toEqual([]);
    expect(text.events.map(event => event.text).join('')).toContain('雪落下来。');
  });

  it('preserves literal text through Ren’Py-style lexing, interpolation and text tags', () => {
    const original = '  甲说：“A "B" [var] {b} 100% C:\\temp\n下一行 — … 〖字〗”';
    const literal = renpyTextLiteral(original);
    expect(literal).toMatch(/^"(?:[^"\\]|\\.)*"$/u);
    // The engine's native say lexer collapses raw spaces before expanding escapes.
    const lexed = literal.slice(1, -1).replace(/[ \n]+/g, ' ').replace(/\\(?:u([0-9a-f]{4})|(.))/gi, (_all, hex, escaped) => {
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      return escaped === 'n' ? '\n' : escaped;
    });
    const presented = lexed.replaceAll('%%', '%').replaceAll('[[', '[').replaceAll('{{', '{').replaceAll('〖〖', '〖');
    expect(presented).toBe(original);
  });

  it('never uses a later canonical name when only an alias is present', () => {
    const value = project('客人说：“晚上好。”\n林雨说：“我是林雨。”');
    addCharacter(value, 'char-a', '林雨', { aliases: ['客人'] });
    addDialogue(value, 0, 'char-a', '客人');
    addDialogue(value, 1, 'char-a', '林雨');
    const story = createRenpyStory(value, 'text');
    expect(story.events.map(event => event.type)).toEqual(['narration', 'dialogue', 'narration', 'dialogue']);
    expect(story.events.filter(event => event.type === 'dialogue')[0]).toMatchObject({ speakerName: '客人' });
    expect(story.events.filter(event => event.type === 'dialogue')[1]).toMatchObject({ speakerName: '林雨' });
  });

  it('splits only at safe contiguous offsets without rewriting a long paragraph', () => {
    const paragraph = '甲。'.repeat(200);
    const value = project(paragraph);
    const story = createRenpyStory(value, 'text');
    const says = story.events.filter(event => event.type === 'narration');
    expect(says.length).toBeGreaterThan(1);
    expect(says.map(event => event.text).join('')).toBe(paragraph);
    for (let index = 1; index < says.length; index++) {
      expect(says[index].sourceStart).toBe(says[index - 1].sourceEnd);
    }
    expect(() => renderRenpyFiles(story)).not.toThrow();
  });

  it('writes a lossless manifest with CRLF, blank lines, offsets and sha256 checks', () => {
    const fullText = '甲说：“你好。”\r\n\r\n第二段。\r\n';
    const value = project(fullText);
    const story = createRenpyStory(value, 'text');
    const files = renderRenpyFiles(story);
    const source = files.get('source.txt');
    expect(Buffer.isBuffer(source)).toBe(true);
    expect((source as Buffer).toString('utf8')).toBe(fullText);
    const manifest = JSON.parse(files.get('source_manifest.json') as string);
    expect(manifest.sourceSha256).toBe(renpySha256(fullText));
    expect(manifest.originalSource).toMatchObject({
      path: 'source.txt', paragraphCount: 2, fullTextSha256: renpySha256(fullText), encoding: 'utf-8'
    });
    expect(manifest.paragraphs).toEqual(story.paragraphs.map(paragraph => ({
      id: paragraph.id,
      chapterId: paragraph.chapterId,
      start: paragraph.start,
      end: paragraph.end,
      sha256: renpySha256(paragraph.text)
    })));
    for (const entry of manifest.events) {
      if (entry.type === 'narration' || entry.type === 'dialogue') {
        expect(fullText.slice(entry.sourceStart, entry.sourceEnd))
          .toBe(story.events.find(event => event.id === entry.id)!.text);
        expect(entry.label).toBe(`inkscene_seg_${entry.id}`);
      }
    }
  });

  it('text mode skips all assets while preserving every paragraph and safe attribution', () => {
    const value = approveStyle(project('甲说：“你好。”\n“没有标注。”\n雪落下来。'));
    addCharacter(value, 'char-a', '甲', { base: 'legacy' });
    addScene(value, 'scene-1', 0, 3, { image: 'legacy', evidence: [2] });
    addDialogue(value, 0, 'char-a', '甲');
    addDialogue(value, 1, 'char-a', '甲'); // name absent in this paragraph -> narration
    const story = createRenpyStory(value, 'text');
    expect(story.assets).toEqual([]);
    expect(story.events.map(event => event.type)).toEqual(['narration', 'dialogue', 'narration', 'narration']);
    expect(story.events.map(event => event.text).join('')).toBe('甲说：“你好。”“没有标注。”雪落下来。');
    const files = renderRenpyFiles(story);
    const script = files.get('game/script.rpy') as string;
    expect(script).not.toMatch(/^image /m);
    expect(script).not.toContain('scene inkscene_bg');
  });

  it('compiles all twelve requested event types to native Ren’Py statements', () => {
    const value = approveStyle(project('甲说：“你好。”\n甲笑了。\n插画出现。\n收束。'));
    addCharacter(value, 'char-a', '甲', { expressions: { happy: {} } });
    addScene(value, 'scene-1', 0, 4, { evidence: [0], present: ['char-a'] });
    addScene(value, 'scene-2', 2, 4, { type: 'illustration', evidence: [2] });
    addDialogue(value, 0, 'char-a', '甲', 'happy');
    const base = createRenpyStory(value, 'visual');
    const background = base.assets.find(asset => asset.kind === 'background')!;
    const cg = base.assets.find(asset => asset.kind === 'cg')!;
    const portraitBinding = base.events.find(event => event.type === 'character_show')!;
    if (portraitBinding.type !== 'character_show') throw new Error('fixture');
    const portrait = base.assets.find(asset => asset.id === portraitBinding.assetId)!;
    const chapterId = 'ch-1';
    const paragraphs = base.paragraphs;
    const span = (index: number) => ({
      paragraphId: paragraphs[index].id,
      chapterId,
      sourceStart: paragraphs[index].start,
      sourceEnd: paragraphs[index].end,
      sceneId: null
    });
    const textAt = (index: number) => base.fullText.slice(paragraphs[index].start, paragraphs[index].end);
    const events: RenpyEvent[] = [
      { ...span(0), id: 'ev_0000000000000001', type: 'scene_change', assetId: background.id, technical: true },
      { ...span(0), id: 'ev_0000000000000002', type: 'transition', kind: 'dissolve', durationMs: 250, technical: true },
      {
        ...span(0), id: 'ev_0000000000000003', type: 'character_show',
        characterId: portraitBinding.characterId, assetId: portrait.id,
        expression: 'happy', position: 'left', technical: false
      },
      {
        ...span(0), id: 'ev_0000000000000004', type: 'dialogue',
        text: textAt(0), characterId: portraitBinding.characterId,
        expression: 'happy', technical: false
      },
      { ...span(1), id: 'ev_0000000000000005', type: 'narration', text: textAt(1), technical: false },
      {
        ...span(1), id: 'ev_0000000000000006', type: 'expression_change',
        characterId: portraitBinding.characterId, assetId: portrait.id,
        expression: 'happy', technical: false
      },
      { ...span(1), id: 'ev_0000000000000007', type: 'character_hide', characterId: portraitBinding.characterId, technical: false },
      { ...span(2), id: 'ev_0000000000000008', type: 'cg_show', assetId: cg.id, technical: true },
      { ...span(2), id: 'ev_000000000000000d', type: 'narration', text: textAt(2), technical: false },
      { ...span(3), id: 'ev_0000000000000009', type: 'cg_hide', assetId: cg.id, technical: true },
      { ...span(3), id: 'ev_000000000000000a', type: 'bgm_play', resourceId: 'audio/theme.ogg', fadeInMs: 500, technical: false },
      { ...span(3), id: 'ev_000000000000000b', type: 'bgm_stop', fadeOutMs: 400, technical: false },
      { ...span(3), id: 'ev_000000000000000c', type: 'sfx_play', resourceId: 'audio/click.ogg', volume: 0.8, technical: false },
      { ...span(3), id: 'ev_000000000000000e', type: 'narration', text: textAt(3), technical: false }
    ];
    const audio = Buffer.from('4f676753000200000000000000000000', 'hex');
    const audioFiles = new Map([['audio/theme.ogg', audio], ['audio/click.ogg', audio]]);
    const story: RenpyStory = { ...base, events, audioFiles };
    expect([...new Set(eventTypes(story))].sort()).toEqual([
      'bgm_play', 'bgm_stop', 'character_hide', 'character_show', 'cg_hide', 'cg_show',
      'dialogue', 'expression_change', 'narration', 'scene_change', 'sfx_play', 'transition'
    ].sort());
    const files = renderRenpyFiles(story);
    const chapter = files.get(`game/chapters/${story.chapters[0].key}.rpy`) as string;
    expect(chapter).toContain('show inkscene_bg_');
    expect(chapter).toContain('inkscene_layer_mix("inkscene_background", 0.25)');
    expect(chapter).toContain('show inkscene_char_');
    expect(chapter).toContain('at inkscene_char_left');
    expect(chapter).toContain('hide inkscene_char_');
    expect(chapter).toContain('as inkscene_cg_');
    expect(chapter).toContain('hide inkscene_cg_');
    expect(chapter).toContain('play music "audio/theme.ogg" fadein 0.5');
    expect(chapter).toContain('stop music fadeout 0.4');
    expect(chapter).toContain('play sound "audio/click.ogg" volume 0.80');
    expect(files.get('game/audio/theme.ogg')).toEqual(audio);
    expect(() => renderRenpyFiles({ ...story, audioFiles: new Map() })).toThrow(/音频资源.*缺失/);
  });

  it('rejects unknown events and tampered source before producing output', () => {
    const value = project('甲说：“你好。”');
    const story = createRenpyStory(value, 'text');
    const unknown = {
      ...story,
      events: [...story.events, {
        id: 'ev_00000000000000ff', type: 'run_script', chapterId: 'ch-1', paragraphId: 'p-0',
        sceneId: null, sourceStart: 0, sourceEnd: 1, technical: false,
        text: '$ renpy.quit()'
      }] as unknown as RenpyEvent[]
    };
    expect(() => renderRenpyFiles(unknown)).toThrow(/未知的 Ren'Py 事件类型/);

    const tampered = { ...story, sourceSha256: '0'.repeat(64) };
    expect(() => renderRenpyFiles(tampered)).toThrow(/sourceSha256/);

    const coverage = {
      ...story,
      paragraphs: story.paragraphs.map(paragraph => ({ ...paragraph, text: `${paragraph.text}x` }))
    };
    expect(() => renderRenpyFiles(coverage)).toThrow(/文本与原始全文不一致/);
  });

  it('does not auto-invent BGM, SFX or tracks from a project without audio data', () => {
    const value = approveStyle(project('甲说：“你好。”'));
    addCharacter(value, 'char-a', '甲');
    addDialogue(value, 0, 'char-a', '甲');
    const story = createRenpyStory(value, 'visual');
    expect(story.events.some(event =>
      event.type === 'bgm_play' || event.type === 'bgm_stop' || event.type === 'sfx_play'
    )).toBe(false);
  });
});
