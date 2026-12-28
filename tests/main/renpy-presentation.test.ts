import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import type { Project } from '../../src/shared/schema';
import { CharacterSchema, SceneSchema } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import { createRenpyStory } from '../../src/main/renpy/story';
import { renderRenpyFiles } from '../../src/main/renpy/script';
import { applyPresentationScreen } from '../../src/main/renpy/jobs';

// ---------- compact PNG fixture ----------
const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}

function png(color: [number, number, number, number]): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, ...color]))),
    chunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

let counter = 0;

function project(text: string): Project {
  const value = createProject(text, '演出测试');
  value.id = `proj-presentation-${++counter}`;
  value.visualStyle.status = 'approved';
  return value;
}

function addCharacter(value: Project, id: string, name: string): void {
  const meta = {
    id: `meta-${id}`, kind: 'base', status: 'approved', styleVersion: 0,
    designVersion: 0, baseId: null, referenceId: null, createdAt: '', prompt: ''
  };
  value.characters.push(CharacterSchema.parse({
    id, name, basePortrait: { dataUrl: png([40, 80, 120, 255]), meta },
    expressionPortraits: {}, visualDesign: { status: 'unreviewed', version: 0 }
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
    color?: [number, number, number, number];
    cgPresentation?: 'full' | 'overlay' | 'closeup';
    location?: string;
    variant?: string;
  } = {}
): void {
  const location = options.location ?? '书房';
  value.scenes.push(SceneSchema.parse({
    id,
    paragraphStartIdx: start,
    paragraphEndIdx: end,
    type: options.type ?? 'background',
    promptStatus: 'approved',
    promptVersion: 0,
    location,
    locationId: `loc-${location ? 'study' : 'unknown'}`,
    locationCanonicalName: location,
    locationAuthority: options.type === 'illustration' ? undefined : 'manual',
    backgroundVisual: options.type === 'illustration' ? undefined : {
      layoutFacts: [options.variant ?? '书架与木桌'], environmentState: '',
      visibleObjects: [], timeOfDay: '', weather: '', lighting: '', camera: ''
    },
    cgPresentation: options.cgPresentation,
    evidenceRefs: (options.evidence ?? []).map(index => ({
      paragraphId: `p-${index}`, quote: value.novel.paragraphs[index].text
    })),
    presentCharacters: [],
    image: {
      dataUrl: png(options.color ?? [20, 60, 100, 255]),
      meta: {
        id: `meta-${id}`, kind: options.type === 'illustration' ? 'illustration' : 'background',
        status: 'approved', styleVersion: 0, designVersion: 0, promptVersion: 0,
        createdAt: '', prompt: ''
      }
    }
  }));
}

function chapter(story: ReturnType<typeof createRenpyStory>): string {
  return renderRenpyFiles(story).get(`game/chapters/${story.chapters[0].key}.rpy`) as string;
}

describe('InkScene V0.2.2 presentation', () => {
  it('styles only real chapter headings without adding pages to the exported text', () => {
    const value = project('第一章 夜航\n灯光逐渐远去。\n水声从窗外传来。');
    const story = createRenpyStory(value, 'text');
    const rendered = chapter(story);
    expect(rendered).toContain('inkscene_narrator "第一章 夜航" (show_inkscene_kind="chapter")');
    expect(rendered.match(/show_inkscene_kind="chapter"/g)).toHaveLength(1);
    expect(rendered).toContain('inkscene_narrator "灯光逐渐远去。"');
    expect(chapter(createRenpyStory(project('灯光逐渐远去。\n水声从窗外传来。'), 'text')))
      .not.toContain('show_inkscene_kind="chapter"');
  });

  it('uses only the base portrait evidence when exporting an earlier conversation from a full-chapter plan', () => {
    const value = project('甲穿着灰衬衫。\n甲说：“进来。”\n甲换上黑外套。');
    addCharacter(value, 'char-a', '甲');
    const character = value.characters[0];
    character.baseAppearanceBefore = 1;
    character.appearanceFacts = [
      { description: '灰衬衫', evidenceParagraphIds: ['p-0'] },
      { description: '黑外套', evidenceParagraphIds: ['p-2'] }
    ];
    value.visualStyle.evidenceParagraphIds = ['p-2'];
    value.dialogueLines = [{
      paragraphId: 'p-1', speakerId: 'char-a', speakerName: '甲', emotion: null,
      isNarration: false, isInternalThought: false
    }];
    const story = createRenpyStory(value, 'visual');
    expect(story.events.filter(event => event.type === 'character_show').map(event => event.paragraphId)).toEqual(['p-1']);
  });

  it('keeps a listener across a short beat and does not introduce the next actor early', () => {
    const value = project('甲说：“我到了。”\n雨声没有停。\n乙说：“请进。”');
    addCharacter(value, 'char-a', '甲');
    addCharacter(value, 'char-b', '乙');
    addScene(value, 'scene-1', 0, 3, { evidence: [0] });
    value.dialogueLines = [[0, 'char-a', '甲'], [2, 'char-b', '乙']].map(([index, speakerId, speakerName]) => ({
      paragraphId: `p-${index}`, speakerId: String(speakerId), speakerName: String(speakerName),
      emotion: null, isNarration: false, isInternalThought: false
    }));
    const story = createRenpyStory(value, 'visual');
    expect(story.events.filter(event => event.paragraphId === 'p-1' &&
      ['character_show', 'character_hide', 'narration'].includes(event.type)).map(event => event.type))
      .toEqual(['character_show', 'narration']);
    const shows = story.events.filter(event => event.type === 'character_show');
    expect(shows[1]).toMatchObject({ characterId: shows[0].characterId, listening: true });
    // The first listener stays on the left. Only the new right speaker needs a show event.
    expect(shows[0].position).toBe('left');
    expect(shows.filter(event => event.paragraphId === 'p-2')).toHaveLength(1);
    expect(story.events.some(event => event.type === 'character_hide')).toBe(false);
    const pair = shows.slice(1);
    expect(pair).toHaveLength(2);
    expect(pair.find(actor => actor.position === 'left')).toMatchObject({ characterId: shows[0].characterId, listening: true });
    expect(pair.find(actor => actor.position === 'right')).toMatchObject({ listening: false });
    expect(new Set(pair.map(actor => actor.characterId)).size).toBe(2);
    expect(chapter(story)).toContain('inkscene_listener onlayer inkscene_characters');
  });

  it('keeps one native background across thirty dialogue paragraphs', () => {
    const text = Array.from({ length: 30 }, (_item, index) =>
      `第${index + 1}段。甲说：“继续。”`
    ).join('\n');
    const value = project(text);
    addCharacter(value, 'char-a', '甲');
    addScene(value, 'scene-1', 0, 30, { evidence: [0] });
    for (let index = 0; index < 30; index++) {
      value.dialogueLines.push({
        paragraphId: `p-${index}`, speakerId: 'char-a', speakerName: '甲',
        emotion: null, isNarration: false, isInternalThought: false
      });
    }
    const story = createRenpyStory(value, 'visual');
    const changes = story.events.filter(event => event.type === 'scene_change');
    expect(changes.map(event => event.placeholder)).toEqual([true, false]);
    expect(changes[1]).toMatchObject({ paragraphId: 'p-1', placeholder: false });
    expect(story.events.filter(event => event.type === 'dialogue')).toHaveLength(30);
    const rendered = chapter(story);
    expect(rendered.match(/^    show inkscene_bg_/gm)).toHaveLength(2);
    expect(rendered).toContain('onlayer inkscene_background');
    expect(rendered).not.toMatch(/^    scene$/m);
  });

  it('does not reset the backdrop for an exact same background variant occurrence', () => {
    const text = ['第一段。', '第二段。', '第三段。', '第四段。', '第五段。', '第六段。'].join('\n');
    const value = project(text);
    addScene(value, 'scene-1', 0, 3, { evidence: [0], color: [10, 20, 30, 255] });
    addScene(value, 'scene-2', 3, 6, { evidence: [3], color: [10, 20, 30, 255] });
    const story = createRenpyStory(value, 'visual');
    expect(story.events.filter(event => event.type === 'scene_change').map(event => event.placeholder)).toEqual([true, false]);
  });

  it('keeps portraits and the backdrop independent while a CG shows and hides', () => {
    const text = ['甲说：“我到了。”', '甲说：“翻开书。”', '甲说：“拉近。”', '甲说：“合上书。”', '甲说：“外面安静。”', '甲说：“我离开。”'].join('\n');
    const value = project(text);
    addCharacter(value, 'char-a', '甲');
    addScene(value, 'scene-1', 0, 6, { evidence: [0], color: [15, 35, 55, 255] });
    addScene(value, 'scene-2', 2, 4, {
      type: 'illustration', evidence: [2], color: [90, 10, 10, 255], cgPresentation: 'overlay'
    });
    for (let index = 0; index < 6; index++) {
      value.dialogueLines.push({
        paragraphId: `p-${index}`, speakerId: 'char-a', speakerName: '甲',
        emotion: null, isNarration: false, isInternalThought: false
      });
    }
    const story = createRenpyStory(value, 'visual');
    const changes = story.events.filter(event => event.type === 'scene_change');
    expect(changes.map(event => event.placeholder)).toEqual([true, false]);
    const cg = story.events.find(event => event.type === 'cg_show');
    expect(cg).toMatchObject({ paragraphId: 'p-3', presentation: 'overlay' });
    const shows = story.events.filter(event => event.type === 'character_show');
    expect(shows.filter(event => !event.listening).map(event => event.paragraphId))
      .toEqual(['p-0', 'p-1', 'p-2', 'p-4', 'p-5']);
    expect(story.events.some(event => event.type === 'character_hide' && event.paragraphId === 'p-3')).toBe(true);
    expect(new Set(shows.map(event => event.assetId)).size).toBe(1);
    const rendered = chapter(story);
    expect(rendered).toContain('onlayer inkscene_cg');
    expect(rendered).toContain('show expression inkscene_cinematic_image(');
    expect(rendered).toContain('hide inkscene_cg_a_');
    expect(rendered.match(/at inkscene_bg(?:, inkscene_neutral_placeholder)? onlayer inkscene_background/g)).toHaveLength(2);
    expect(rendered).toContain('at inkscene_bg, inkscene_neutral_placeholder onlayer inkscene_background');
    expect(rendered).not.toMatch(/^    scene$/m);
    const manifest = JSON.parse(renderRenpyFiles(story).get('source_manifest.json') as string);
    expect(manifest.events.find((event: { type: string }) => event.type === 'cg_show'))
      .toMatchObject({ cgPresentation: 'overlay' });
  });

  it('annotates inner monologue and source-provided unknown speakers without inventing a character', () => {
    const value = project('甲心想：“今天真冷。”\n门外传来一个声音：“谁？”');
    addCharacter(value, 'char-a', '甲');
    value.dialogueLines.push({
      paragraphId: 'p-0', speakerId: 'char-a', speakerName: '甲', emotion: null,
      isNarration: false, isInternalThought: true
    });
    const second = value.novel.paragraphs[1].text;
    const quoteAt = second.indexOf('“');
    value.dialogueLines.push({
      paragraphId: 'p-1', speakerId: null, speakerName: null, emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [
        { type: 'narration', start: 0, end: quoteAt, speakerId: null, speakerName: null, emotion: null },
        {
          type: 'dialogue', start: quoteAt, end: second.length,
          speakerId: null, speakerName: '声音', emotion: null
        }
      ]
    });
    const story = createRenpyStory(value, 'text');
    const inner = story.events.find(event => event.type === 'narration');
    expect(inner).toMatchObject({ kind: 'inner_monologue', text: '甲心想：“今天真冷。”' });
    const unknown = story.events.find(event => event.type === 'dialogue');
    expect(unknown).toMatchObject({ speakerName: '声音', unknown: true });
    const unknownCharacter = story.characters.find(character => character.id === unknown!.characterId)!;
    expect(unknownCharacter).toMatchObject({ name: '声音', unknown: true });
    const rendered = chapter(story);
    expect(rendered).toContain('inkscene_thought "甲心想');
    const script = renderRenpyFiles(story).get('game/script.rpy') as string;
    expect(script).toContain('show_inkscene_kind="unknown"');
    expect(script).toContain('show_inkscene_kind="inner_monologue"');
    expect(script).toContain('show_inkscene_kind="narration"');
    const manifest = JSON.parse(renderRenpyFiles(story).get('source_manifest.json') as string);
    expect(manifest.events.find((event: { type: string }) => event.type === 'narration'))
      .toMatchObject({ segmentKind: 'inner_monologue' });
    expect(manifest.events.find((event: { type: string }) => event.type === 'dialogue'))
      .toMatchObject({ segmentKind: 'dialogue', speakerName: '声音' });
  });

  it('records the opening placeholder and switches directly between scene backgrounds', () => {
    const value = project('书房。\n她合上书。\n她走到街道。\n雨落在街上。\n她撑起伞。');
    addScene(value, 'scene-1', 0, 2, { evidence: [0], variant: '书架与木桌' });
    addScene(value, 'scene-2', 2, 5, { evidence: [2, 3], location: '街道', variant: '街道与雨', color: [76, 51, 30, 255] });
    const story = createRenpyStory(value, 'visual');
    const manifest = JSON.parse(renderRenpyFiles(story).get('source_manifest.json') as string);
    const changes = manifest.events.filter((event: { type: string }) => event.type === 'scene_change');
    expect(changes.map((event: { placeholder: boolean }) => event.placeholder)).toEqual([true, false, false]);
    expect(changes[0].backgroundKey).toMatch(/^neutral:/);
    expect(changes[1].backgroundKey).toMatch(/^scene:/);
    expect(changes[2].backgroundKey).toMatch(/^scene:/);
    expect(changes[2].backgroundKey).not.toBe(changes[1].backgroundKey);
  });

  it('replaces only the official say screen and keeps native ids and the rest of screens.rpy', () => {
    const source = [
      'screen say(who, what):',
      '',
      '    window:',
      '        id "window"',
      '        text what id "what"',
      '',
      'screen quick_menu():',
      '    text "QUICK MENU"',
      ''
    ].join('\n');
    const patched = applyPresentationScreen(source);
    expect(patched.match(/^screen say\(/gm)).toHaveLength(1);
    expect(patched).toContain('screen say(who, what, inkscene_kind=None, inkscene_name=None, **kwargs)');
    expect(patched).toContain('id "namebox"');
    expect(patched).toContain('id "who"');
    expect(patched).toContain('id "what"');
    expect(patched).not.toContain('$ what = inkscene_reading_text(what)');
    expect(patched).toContain('if displayed != what:');
    expect(patched).toContain('text displayed:');
    expect(patched).toContain('inkscene_previous()');
    expect(patched).toContain('inkscene_options');
    expect(patched).toContain('default persistent.inkscene_font = "serif"');
    expect(patched).toContain('textbutton "黑体"');
    expect(patched).toContain('textbutton "宋体"');
    expect(patched.match(/properties body_type/g)).toHaveLength(2);
    expect(applyPresentationScreen(patched)).toEqual(patched);
    expect(patched).toContain('inkscene_flow');
    expect(patched).toContain('font gui.text_font');
    expect(patched).toContain('screen quick_menu():');
    expect(patched).not.toContain('screen say(who, what):');
  });
});
