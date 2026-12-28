import { describe, expect, it } from 'vitest';
import { createProject } from '../../src/shared/project-utils';
import { CharacterSchema, DialogueLineSchema, SceneSchema, type DialogueLine, type Paragraph, type Project } from '../../src/shared/schema';
import {
  compilePresentationSegments,
  normalizePresentationEmotion,
  presentationEmotionAssetKey,
  sourcePresentationSpans
} from '../../src/shared/novel-presentation';

function projectWithText(text: string, characters: Array<{ id: string; name: string; aliases?: string[] }> = []): Project {
  const project = createProject(text, '演示', 'utf-8');
  project.characters = characters.map(character => CharacterSchema.parse({
    ...character,
    aliases: character.aliases ?? []
  }));
  return project;
}

function paragraphOf(project: Project): Paragraph {
  return project.novel.paragraphs[0];
}

function coveredText(paragraph: Paragraph, segments: ReturnType<typeof compilePresentationSegments>): string {
  return segments.map(segment => paragraph.text.slice(segment.start, segment.end)).join('');
}

it('grounds a post-quote speaker without assigning the following colon cue to the preceding quote', () => {
  const text = '“你好。”张三说道。“还有吗？”李四问道。';
  const project = projectWithText(text, [{ id: 'char-zhang', name: '张三' }, { id: 'char-li', name: '李四' }]);
  const paragraph = paragraphOf(project);
  const parts = compilePresentationSegments(project, paragraph);
  expect(coveredText(paragraph, parts)).toBe(text);
  expect(parts.filter(part => part.type === 'dialogue').map(part => part.speakerId)).toEqual(['char-zhang', 'char-li']);
  const nextCue = projectWithText('“好。”李四接着答道：“走吧。”', project.characters);
  expect(compilePresentationSegments(nextCue, paragraphOf(nextCue)).filter(part => part.type === 'dialogue')
    .map(part => part.speakerId)).toEqual([null, 'char-li']);
});

it('classifies an explicit post-quote thought without treating it as a spoken line', () => {
  const project = projectWithText('“该回去了。”张三心想。', [{ id: 'char-zhang', name: '张三' }]);
  expect(compilePresentationSegments(project, paragraphOf(project))[0]).toMatchObject({
    type: 'inner_monologue', speakerId: 'char-zhang'
  });
});

it('considers only uniquely grounded adjacent narration for a third-person cue', () => {
  const cast = [{ id: 'char-zhang', name: '张三' }, { id: 'char-li', name: '李四' }];
  const certain = projectWithText('张三合上书。\n他问：“还有吗？”', cast);
  const uncertain = projectWithText('张三和李四合上书。\n他问：“还有吗？”', cast);
  expect(compilePresentationSegments(certain, certain.novel.paragraphs[1]).at(-1)?.speakerId).toBe('char-zhang');
  expect(compilePresentationSegments(uncertain, uncertain.novel.paragraphs[1]).at(-1)?.speakerId).toBeNull();
});

describe('dialogue continuity', () => {
  const cast = [{ id: 'char-zhang', name: '张三' }, { id: 'char-li', name: '李四' }];
  function asSpeaker(project: Project, index: number, id: string) {
    const paragraph = project.novel.paragraphs[index];
    const line = DialogueLineSchema.parse({ paragraphId: paragraph.id, isNarration: true,
      speakerId: null, speakerName: null, emotion: null, isInternalThought: false,
      segments: [{ type: 'dialogue', start: 0, end: paragraph.text.length, speakerId: id,
        speakerName: null, emotion: null }] });
    return compilePresentationSegments(project, paragraph, line)[0];
  }

  it('keeps both turns around an intervening speech verb, without swallowing the second turn into narration', () => {
    const project = projectWithText('“请进。”张三说，“外面冷。”', cast);
    const para = paragraphOf(project);
    const parts = compilePresentationSegments(project, para);
    expect(parts.map(item => item.speakerId)).toEqual(['char-zhang', null, 'char-zhang']);
    expect(sourcePresentationSpans(para.text).map(s => para.text.slice(s.start, s.end)))
      .toEqual(['“请进。”', '张三说，', '“外面冷。”']);
  });

  it('supports an annotated reply across blank lines without auto-assigning unmarked replies', () => {
    const project = projectWithText('张三坐在窗口。\n　\n“稍等。”', cast);
    expect(asSpeaker(project, 2, 'char-zhang')).toMatchObject({ type: 'dialogue', speakerName: '张三' });
    expect(compilePresentationSegments(project, project.novel.paragraphs[2])[0].speakerId).toBeNull();
    project.scenes = [SceneSchema.parse({ id: 'scene-1', paragraphStartIdx: 2, paragraphEndIdx: 3, location: '另一处' })];
    expect(asSpeaker(project, 2, 'char-zhang').speakerId).toBeNull();
    project.scenes = [];
    project.novel.chapters = [{ id: 'ch-1', title: '上', paragraphStartIdx: 0, paragraphEndIdx: 2 },
      { id: 'ch-2', title: '下', paragraphStartIdx: 2, paragraphEndIdx: 3 }];
    expect(asSpeaker(project, 2, 'char-zhang').speakerId).toBeNull();
  });

  it.each(['李四说：“张三呢？”', '张三已经离开了。', '李四向门口招手。'])('does not invent a speaker after %s', text => {
    const project = projectWithText(text + '\n“什么事？”', cast);
    expect(asSpeaker(project, 1, 'char-zhang')).toMatchObject({ type: 'dialogue', speakerId: null, speakerName: null });
  });

  it('resolves a local subject before a directional clause, even without a character record', () => {
    const project = projectWithText('除了张三偶尔上来，院子里一直没人，老三等得心急，就朝楼上大喊：“快点！”', cast);
    expect(compilePresentationSegments(project, paragraphOf(project)).at(-1))
      .toMatchObject({ type: 'dialogue', speakerName: '老三', speakerId: null });
  });

  it('corrects a conflicting speaker at the quote without losing any other dialogue or narration', () => {
    const project = projectWithText('张三说：“好。”李四说：“等等。”', cast);
    const para = paragraphOf(project);
    const spans = compilePresentationSegments(project, para);
    const segments = spans.map(s => ({ ...s, ...(s.speakerId ? { speakerId: 'char-li', speakerName: '李四' } : {}) }));
    const line = DialogueLineSchema.parse({ paragraphId: para.id, isNarration: true, isInternalThought: false,
      speakerId: null, speakerName: null, emotion: null, segments });
    const result = compilePresentationSegments(project, para, line);
    expect(result.map(s => s.speakerId)).toEqual([null, 'char-zhang', null, 'char-li']);
    expect(coveredText(para, result)).toEqual(para.text);
  });
});

describe('stored model turns with unquoted cues', () => {
  function storeTurn(book: Project, index: number, start: number, speakerId: string | null, speakerName: string | null) {
    const paragraph = book.novel.paragraphs[index];
    const segments = start ? [{ type:'narration',start:0,end:start }] : [];
    book.dialogueLines.push(DialogueLineSchema.parse({paragraphId:paragraph.id,isNarration:true,
      speakerId:null,speakerName:null,emotion:null,segments:[...segments,
        { type:'dialogue',start,end:paragraph.text.length,speakerId,speakerName }]}));
  }

  it('prefers the grounded model subject to the addressee or the last name before a verb', () => {
    const book = projectWithText('小林指着小陈大喊，快来！\n值班员对小陈说：收到。\n小陈说：知道了。', [
      {id:'char-a', name:'小林'}, {id:'char-b', name:'小陈'}]);
    storeTurn(book,0,0,'char-a','小林');
    storeTurn(book,1,0,null,null);
    storeTurn(book,2,0,'char-a','小林');
    expect(book.novel.paragraphs.map(p=>compilePresentationSegments(book,p).at(-1)?.speakerName))
      .toEqual(['小林','值班员','小陈']);
  });

  it('resolves an unregistered title only from a matching literal, without attaching another character', () => {
    const book = projectWithText('护士：请等一下。\n小陈走开，护士拿起病历，说，请进。', [{id:'char-b',name:'小陈'}]);
    storeTurn(book,0,3,null,'护士');
    const p = book.novel.paragraphs[1];
    storeTurn(book,1,p.text.indexOf('请进'),null,null);
    expect(compilePresentationSegments(book,p).at(-1)).toMatchObject({type:'dialogue',speakerId:null,speakerName:'护士'});
  });

  it('keeps dialogue but does not assign a shared title to the wrong character', () => {
    const book = projectWithText('张老师说：先等一下。', [
      {id:'char-a',name:'张敏',aliases:['张老师']}, {id:'char-b',name:'张华',aliases:['张老师']}
    ]);
    const p = book.novel.paragraphs[0];
    const expected = {type:'dialogue',speakerId:null,speakerName:null};
    expect(compilePresentationSegments(book,p).at(-1)).toMatchObject(expected);
    storeTurn(book,0,0,null,null);
    expect(compilePresentationSegments(book,p).at(-1)).toMatchObject(expected);
  });

  it('uses model-assigned unquoted replies after introduction and never before the identity evidence', () => {
    const book = projectWithText('等一下。\n小林走进屋。\n等一下。', [{id:'char-a',name:'小林'}]);
    book.storyState = {facts:[],conflicts:[],windows:[],identities:[
      {characterId:'char-a',presence:'present',evidence:{paragraphId:'p-1',quote:'小林走进屋。'},appearance:[],provisional:false}
    ]};
    for (const index of [0,2]) storeTurn(book,index,0,'char-a','小林');
    const [first,,last] = book.novel.paragraphs;
    expect(compilePresentationSegments(book,first)[0].speakerId).toBeNull();
    expect(compilePresentationSegments(book,last)[0]).toMatchObject({type:'dialogue',speakerId:'char-a'});
    expect(compilePresentationSegments(book,last,null)[0].type).toBe('narration');
  });
});

describe('sourcePresentationSpans', () => {
  it('splits the accepted unquoted cue example losslessly', () => {
    const text = '女生恐惧的说：啊，我怎么不知道。';
    expect(sourcePresentationSpans(text)).toEqual([
      { start: 0, end: 7 },
      { start: 7, end: text.length }
    ]);
  });

  it('keeps quoted speech, including nested Chinese quotes, in one dialogue span', () => {
    const text = '她说：“他在纸上写了『你好』三个字。”';
    const spans = sourcePresentationSpans(text);
    expect(spans).toHaveLength(2);
    expect(text.slice(spans[1].start, spans[1].end)).toBe('“他在纸上写了『你好』三个字。”');
    expect(spans.map(span => text.slice(span.start, span.end)).join('')).toBe(text);
  });

  it('handles multiple speakers with narration between quotes and displays delimiters once', () => {
    const text = '张三走进房间，说道：“你来了。”李四点头：“我已经等你很久了。”';
    const spans = sourcePresentationSpans(text);
    const dialogueTexts = spans.filter(span => text[span.start] === '“').map(span => text.slice(span.start, span.end));
    expect(dialogueTexts).toEqual(['“你来了。”', '“我已经等你很久了。”']);
    expect(spans.map(span => text.slice(span.start, span.end)).join('')).toBe(text);
    expect(text.match(/“/gu)).toHaveLength(2);
  });

  it('uses ASCII colon/comma/period and preserves emoji UTF-16 offsets', () => {
    const text = '林溪说:😀Hello, world!';
    const spans = sourcePresentationSpans(text);
    expect(spans).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: text.length }
    ]);
    expect(text.slice(spans[1].start, spans[1].end)).toBe('😀Hello, world!');
  });

  it('keeps a non-speech quoted fragment inside narration instead of guessing dialogue', () => {
    const text = '墙上写着“禁止吸烟”。';
    expect(sourcePresentationSpans(text)).toEqual([{ start: 0, end: text.length }]);
  });

  it('handles a quote-only paragraph and unmatched quotes conservatively', () => {
    const quoteOnly = '“你好。”';
    expect(sourcePresentationSpans(quoteOnly)).toEqual([{ start: 0, end: quoteOnly.length }]);
    // No closing quote: the explicit cue is still safe to split, and no text is lost.
    const unmatched = '她说：“没有结尾';
    expect(sourcePresentationSpans(unmatched)).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: unmatched.length }
    ]);
  });
});

describe('compilePresentationSegments: source-only', () => {
  it('segments before AI and keeps a generic disclosed speaker unknown when not registered', () => {
    const project = projectWithText('女生恐惧的说：啊，我怎么不知道。');
    const paragraph = paragraphOf(project);
    const segments = compilePresentationSegments(project, paragraph);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ type: 'narration', start: 0, end: 7, speakerId: null, speakerName: null });
    expect(segments[1]).toMatchObject({
      type: 'dialogue', start: 7, end: paragraph.text.length,
      speakerId: null, speakerName: '女生', emotion: 'fear'
    });
    expect(coveredText(paragraph, segments)).toBe(paragraph.text);
  });

  it('grounds the generic source label when the project already has that character', () => {
    const project = projectWithText('女生恐惧的说：啊，我怎么不知道。', [
      { id: 'char-girl', name: '女生', aliases: [] }
    ]);
    const segments = compilePresentationSegments(project, paragraphOf(project));
    expect(segments[1]).toMatchObject({ speakerId: 'char-girl', speakerName: '女生', emotion: 'fear' });
  });

  it('prefers the alias disclosed by the source over the canonical name', () => {
    const project = projectWithText('小溪恐惧地说道：“我没事。”', [
      { id: 'char-linxi', name: '林溪', aliases: ['小溪'] }
    ]);
    const segments = compilePresentationSegments(project, paragraphOf(project));
    expect(segments[1]).toMatchObject({ type: 'dialogue', speakerId: 'char-linxi', speakerName: '小溪' });
  });

  it('prefers a source-disclosed alias even when model metadata names the canonical character', () => {
    const text = '小溪说：“我没事。”';
    const project = projectWithText(text, [
      { id: 'char-linxi', name: '林溪', aliases: ['小溪'] }
    ]);
    const split = text.indexOf('“');
    const line: DialogueLine = {
      paragraphId: 'p-0', speakerId: 'char-linxi', speakerName: '林溪', emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [
        { type: 'narration', start: 0, end: split, speakerId: null, speakerName: null, emotion: null },
        { type: 'dialogue', start: split, end: text.length, speakerId: 'char-linxi', speakerName: '林溪', emotion: null }
      ]
    };
    const dialogue = compilePresentationSegments(project, paragraphOf(project), line)
      .find(segment => segment.type === 'dialogue')!;
    expect(dialogue.speakerId).toBe('char-linxi');
    expect(dialogue.speakerName).toBe('小溪');
  });

  it('separates multiple speakers by their source cues', () => {
    const text = '张三说：“你好。”李四说：“再见。”';
    const project = projectWithText(text, [
      { id: 'char-zhang', name: '张三' },
      { id: 'char-li', name: '李四' }
    ]);
    const paragraph = paragraphOf(project);
    const segments = compilePresentationSegments(project, paragraph);
    const dialogue = segments.filter(segment => segment.type === 'dialogue');
    expect(dialogue.map(segment => segment.speakerName)).toEqual(['张三', '李四']);
    expect(dialogue.map(segment => paragraph.text.slice(segment.start, segment.end)))
      .toEqual(['“你好。”', '“再见。”']);
    expect(coveredText(paragraph, segments)).toBe(text);
  });

  it('only binds a contextual pronoun when exactly one character is provable', () => {
    const proven = projectWithText('林溪笑了，她恐惧地说道：“我没事。”', [
      { id: 'char-linxi', name: '林溪' }
    ]);
    const provenDialogue = compilePresentationSegments(proven, paragraphOf(proven))
      .find(segment => segment.type === 'dialogue')!;
    expect(provenDialogue.speakerId).toBe('char-linxi');
    // A pronoun is not an alias disclosure, so the resolved character's name is shown.
    expect(provenDialogue.speakerName).toBe('林溪');

    const unproven = projectWithText('她恐惧地说道：“我没事。”', [
      { id: 'char-linxi', name: '林溪' }
    ]);
    const unprovenDialogue = compilePresentationSegments(unproven, paragraphOf(unproven))
      .find(segment => segment.type === 'dialogue')!;
    expect(unprovenDialogue.speakerId).toBeNull();
    expect(unprovenDialogue.speakerName).toBe('她');
  });

  it('returns one narration segment when no speech cue exists', () => {
    const project = projectWithText('雨停了，院子里很安静。');
    const paragraph = paragraphOf(project);
    const segments = compilePresentationSegments(project, paragraph);
    expect(segments).toEqual([{
      id: 'p-0-s0', paragraphId: 'p-0', start: 0, end: paragraph.text.length,
      type: 'narration', speakerId: null, speakerName: null, emotion: null, action: null
    }]);
  });

  it('preserves ASCII quotes and separates a source-confirmed inner monologue', () => {
    const text = '林溪说："等等。"林溪心想：得回去。';
    const project = projectWithText(text, [{ id: 'char-linxi', name: '林溪' }]);
    const paragraph = paragraphOf(project);
    const segments = compilePresentationSegments(project, paragraph);
    expect(segments.map(segment => segment.type)).toEqual(['narration', 'dialogue', 'narration', 'inner_monologue']);
    expect(segments[1].speakerName).toBe('林溪');
    expect(coveredText(paragraph, segments)).toBe(text);
  });
});

describe('compilePresentationSegments: persisted metadata', () => {
  it('uses valid exact spans including inner_monologue and action', () => {
    const text = '林溪推开门，心里想着：不能退缩。';
    const project = projectWithText(text, [{ id: 'char-her', name: '林溪' }]);
    const split = text.indexOf('心里');
    const line: DialogueLine = {
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [
        { type: 'narration', start: 0, end: split, speakerId: null, speakerName: null, emotion: null, action: 'open_door' },
        { type: 'inner_monologue', start: split, end: text.length, speakerId: null, speakerName: '林溪', emotion: 'thinking' }
      ]
    };
    const segments = compilePresentationSegments(project, paragraphOf(project), line);
    expect(segments.map(segment => segment.type)).toEqual(['narration', 'inner_monologue']);
    expect(segments[0].action).toBe('open_door');
    expect(segments[1]).toMatchObject({ speakerName: '林溪', emotion: 'thinking' });
    expect(coveredText(paragraphOf(project), segments)).toBe(text);
  });

  it('downgrades a gap in loaded metadata to plain narration', () => {
    const project = projectWithText('甲乙丙丁');
    const line = {
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [
        { type: 'narration', start: 0, end: 2, speakerId: null, speakerName: null, emotion: null },
        { type: 'dialogue', start: 3, end: 4, speakerId: null, speakerName: null, emotion: null }
      ]
    } as DialogueLine;
    const segments = compilePresentationSegments(project, paragraphOf(project), line);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ type: 'narration', start: 0, end: 4, reason: 'invalid_segments' });
    expect(coveredText(paragraphOf(project), segments)).toBe('甲乙丙丁');
  });

  it.each([
    ['unknown character id', { speakerId: 'char-missing', speakerName: null }],
    ['speaker ID absent from source', { speakerId: 'char-a', speakerName: null }],
    ['speaker absent from source', { speakerId: 'char-a', speakerName: '王五' }]
  ])('downgrades ungrounded segment speaker metadata (%s)', (_label, speaker) => {
    const project = projectWithText('你好。', [{ id: 'char-a', name: '林溪' }]);
    const line = {
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [{ type: 'dialogue', start: 0, end: 3, emotion: null, ...speaker }]
    } as DialogueLine;
    const segments = compilePresentationSegments(project, paragraphOf(project), line);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ type: 'narration', speakerId: null, speakerName: null, reason: 'invalid_segments' });
  });

  it('does not bind an unproven pronoun from model metadata', () => {
    const project = projectWithText('她笑着说：“走吧。”', [{ id: 'char-linxi', name: '林溪' }]);
    const line = {
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
      isNarration: false, isInternalThought: false,
      segments: [{ type: 'dialogue', start: 0, end: '她笑着说：“走吧。”'.length, speakerId: 'char-linxi', speakerName: '她', emotion: null }]
    } as DialogueLine;
    const segments = compilePresentationSegments(project, paragraphOf(project), line);
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('narration');
  });

  it('ignores an annotation belonging to another paragraph', () => {
    const project = projectWithText('女生恐惧的说：啊，我怎么不知道。', [{ id: 'char-girl', name: '女生' }]);
    const foreignLine: DialogueLine = {
      paragraphId: 'p-1', speakerId: 'char-girl', speakerName: '女生', emotion: null,
      isNarration: false, isInternalThought: false
    };
    const segments = compilePresentationSegments(project, paragraphOf(project), foreignLine);
    // Still uses the source-only path, not the foreign speaker.
    expect(segments[1]).toMatchObject({ type: 'dialogue', speakerId: 'char-girl', speakerName: '女生' });
    expect(segments[1].start).toBe(7);
  });

  it('is deterministic and never mutates project or line', () => {
    const text = '张三说：“你好。”李四说：“再见。”';
    const project = projectWithText(text, [{ id: 'char-zhang', name: '张三' }, { id: 'char-li', name: '李四' }]);
    const line: DialogueLine = {
      paragraphId: 'p-0', speakerId: 'char-zhang', speakerName: '张三', emotion: 'neutral',
      isNarration: false, isInternalThought: false
    };
    const beforeProject = JSON.stringify(project);
    const beforeLine = JSON.stringify(line);
    const first = compilePresentationSegments(project, paragraphOf(project), line);
    const second = compilePresentationSegments(project, paragraphOf(project), line);
    expect(first).toEqual(second);
    expect(JSON.stringify(project)).toBe(beforeProject);
    expect(JSON.stringify(line)).toBe(beforeLine);
  });
});

describe('compilePresentationSegments: legacy line annotations', () => {
  it('splits a single paragraph line into cue narration and dialogue', () => {
    const project = projectWithText('女生恐惧的说：啊，我怎么不知道。', [
      { id: 'char-girl', name: '女生' }
    ]);
    const line: DialogueLine = {
      paragraphId: 'p-0', speakerId: 'char-girl', speakerName: '女生', emotion: 'fear',
      isNarration: false, isInternalThought: false
    };
    const segments = compilePresentationSegments(project, paragraphOf(project), line);
    expect(segments.map(segment => segment.type)).toEqual(['narration', 'dialogue']);
    expect(segments[1]).toMatchObject({ speakerId: 'char-girl', speakerName: '女生', emotion: 'fear' });
    expect(coveredText(paragraphOf(project), segments)).toBe(paragraphOf(project).text);
  });

  it('shows inner thoughts as inner_monologue in faithful mode', () => {
    const project = projectWithText('我想，也许一切都结束了。');
    const line: DialogueLine = {
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: 'sad',
      isNarration: false, isInternalThought: true
    };
    const segment = compilePresentationSegments(project, paragraphOf(project), line)[0];
    expect(segment).toMatchObject({
      type: 'inner_monologue', start: 0, end: paragraphOf(project).text.length, emotion: 'sad'
    });
  });

  it('keeps a narration-only line as narration and uses project lookup when line is omitted', () => {
    const project = projectWithText('雨停了。');
    project.dialogueLines = [{
      paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
      isNarration: true, isInternalThought: false
    }];
    const segments = compilePresentationSegments(project, paragraphOf(project));
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('narration');
  });
});

describe('emotion taxonomy', () => {
  it('supports fear and embarrassed without extending the legacy asset enum', () => {
    expect(normalizePresentationEmotion('恐惧')).toBe('fear');
    expect(normalizePresentationEmotion('害羞')).toBe('embarrassed');
    expect(presentationEmotionAssetKey('fear')).toBeNull();
    expect(presentationEmotionAssetKey('embarrassed')).toBeNull();
    expect(presentationEmotionAssetKey('happy')).toBe('happy');
  });
});
