import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { LiveAssetCache } from '../../src/main/renpy/live-assets';
import { bootstrapWorldBible } from '../../src/shared/worldbible';
import { portraitDemand } from '../../src/shared/portrait-demand';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { createProject } from '../../src/shared/project-utils';
import { CharacterSchema, SceneSchema, type VisualAsset } from '../../src/shared/schema';
import { testCutout } from '../helpers/visual-fixture';

let directory: string;
afterEach(async () => {
  if (directory) await fs.rm(directory, { force: true, recursive: true });
});

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const jpeg = 'data:image/jpeg;base64,/9j/2Q==';

function fixture() {
  const project = createProject('林乔走进门。\n\n林乔说：“请坐。”\n\n林乔有一枚银色胸针。\n\n林乔说：“门已关好。”', '测试');
  project.visualStyle.status = 'approved';
  const asset = (id: string, dataUrl = png): VisualAsset => ({
    dataUrl, meta: { id, kind: 'base', status: 'approved', styleVersion: 0, designVersion: 0,
      promptVersion: 0, baseId: null, referenceId: null, createdAt: '', prompt: '', approvalMode: 'manual' }
  });
  project.scenes = [SceneSchema.parse({
    id: 'scene-0', paragraphStartIdx: 0, paragraphEndIdx: 2, promptStatus: 'approved',
    evidenceRefs: [{ paragraphId: 'p-1', quote: '请坐。' }], image: asset('a')
  })];
  project.characters = [CharacterSchema.parse({
    id: 'char-lin', name: '林乔', visualDesign: { status: 'approved' },
    appearanceFacts: [{ description: '银色胸针', evidenceParagraphIds: ['p-2'] }],
    basePortrait: asset('b')
  })];
  project.dialogueLines = project.novel.paragraphs.map(paragraph => ({
    paragraphId: paragraph.id, speakerId: 'char-lin', speakerName: '林乔',
    emotion: null, isNarration: false, isInternalThought: false
  }));
  const units = createLiveStory(project).units;
  return { asset, project, first: units[0],
    firstDialogue: units.find(unit => unit.paragraphId === 'p-1' && unit.segmentIndex === 1)!,
    afterFirstDialogue: units.find(unit => unit.paragraphId === 'p-2')!,
    laterDialogue: units.find(unit => unit.paragraphId === 'p-3' && unit.segmentIndex === 1)! };
}

it('keeps a visible night scene and a named speaker before a late identity record on cold seek and rollback', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { asset } = fixture();
  const book = createProject('我来到山坡的营地。\n一片漆黑之中有个白影在晃动。\n忽然听见小周大叫：“等一下！”\n脚步停住了。\n小周走到帐篷边。', '夜间对话');
  book.visualStyle.status = 'approved';
  book.scenes = [SceneSchema.parse({
    id: 'scene-0', location: '营地', paragraphStartIdx: 0, paragraphEndIdx: 5, promptStatus: 'approved',
    evidenceRefs: [{ paragraphId: 'p-0', quote: '我来到山坡的营地' }], image: asset('camp')
  })];
  book.characters = [CharacterSchema.parse({ id: 'char-zhou', name: '小周', visualDesign: { status: 'approved' }, basePortrait: asset('zhou', jpeg) }),
    CharacterSchema.parse({ id: 'char-other', name: '周远' })];
  book.storyState = { windows: [], conflicts: [], facts: [], identities: [{ characterId: 'char-zhou', presence: 'present',
    provisional: false, appearance: [], evidence: { paragraphId: 'p-4', quote: '小周走到帐篷边' } }] };
  book.worldBible = bootstrapWorldBible(book);
  const paragraph = book.novel.paragraphs[2], start = paragraph.text.indexOf('“');
  book.dialogueLines = [{ paragraphId: paragraph.id, speakerId: null, speakerName: null, isNarration: true,
    isInternalThought: false, emotion: null, segments: [
      { start: 0, end: start, type: 'narration', speakerId: null, speakerName: null, emotion: null },
      { start, end: paragraph.text.length, type: 'dialogue', speakerId: 'char-other', speakerName: '周远', emotion: null }
    ] }];
  const units = createLiveStory(book).units;
  const speech = units.find(u => u.paragraphIndex === 2 && u.sourceStart === paragraph.start + start)!;
  const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }), units);
  const expected = { speaker: '小周', background: { id: 'camp' }, portrait: { ownerId: 'char-zhou' },
    backgroundPresentation: { kind: 'scene' }, cast: [{ ownerId: 'char-zhou' }] };
  expect(await cache.forUnit(book, speech, 1)).toMatchObject(expected);
  expect(await cache.forUnit(book, units.at(-1)!, 1)).toMatchObject({ portrait: null });
  expect(await cache.forUnit(book, speech, 2)).toMatchObject(expected);
  expect(portraitDemand(book).get('char-zhou')?.pages).toEqual([2]);
  const hidden = { ...book, characters: book.characters.map(c => ({...c,
    appearanceFacts: [{description:'红色领巾', evidenceParagraphIds:['p-4']}] })) };
  expect(await cache.forUnit(hidden, speech, 3)).toMatchObject({portrait:null,background:{id:'camp'}});
});

it('separates two live utterances around the speaker action and retains their stored attribution', async () => {
  const text = '“慢点。”林乔把书放下，接着道，“看清楚。”';
  const project = createProject(text, '连续台词');
  const units = createLiveStory(project).units;
  const middle = text.indexOf('林乔');
  const last = text.lastIndexOf('“');
  project.characters = [CharacterSchema.parse({ id: 'char-lin', name: '林乔' })];
  const speaker = { speakerId: 'char-lin', speakerName: '林乔', emotion: null };
  const narrator = { speakerId: null, speakerName: null, emotion: null };
  project.dialogueLines = [{ paragraphId: 'p-0', ...narrator, isNarration: true, isInternalThought: false,
    segments: [
      { type: 'dialogue', start: 0, end: middle, ...speaker },
      { type: 'narration', start: middle, end: last, ...narrator },
      { type: 'dialogue', start: last, end: text.length, ...speaker }
    ] }];
  expect(createLiveStory(project).units).toEqual(units);
  const cache = new LiveAssetCache('', () => null);
  const states = await Promise.all(units.map(unit => cache.forUnit(project, unit, 1)));
  expect(states.map(state => [state.segmentKind, state.speaker])).toEqual([
    ['dialogue', '林乔'], ['narration', null], ['dialogue', '林乔']
  ]);
  expect(units.map(unit => text.slice(unit.sourceStart, unit.sourceEnd)).join('')).toBe(text);
  const fresh = new LiveAssetCache('', () => null, units);
  expect((await fresh.forUnit(project, units[1], 1)).priorNarration).toBe(-1);
  expect((await fresh.forUnit(project, units[2], 1)).priorNarration).toBe(1);
});

it('holds resources until their source evidence appears, including after rollback', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { project, first, firstDialogue, afterFirstDialogue, laterDialogue } = fixture();
  const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
  expect(await cache.forUnit(project, first, 0)).toMatchObject({ background: null, portrait: null });
  expect(await cache.forUnit(project, firstDialogue, 1)).toMatchObject({ background: null, portrait: null });
  expect(await cache.forUnit(project, afterFirstDialogue, 1)).toMatchObject({
    background: { firstParagraphIndex: 1, id: 'a' }, portrait: null
  });
  expect(await cache.forUnit(project, laterDialogue, 2)).toMatchObject({
    background: { id: 'a' },
    portrait: { firstParagraphIndex: 2, id: 'b' }
  });
  expect(await cache.forUnit(project, first, 3)).toMatchObject({ background: null, portrait: null });
});

it('clears the dialogue portrait on narration in the same location and restores it when returning to dialogue', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { project, firstDialogue, afterFirstDialogue } = fixture();
  project.characters[0].appearanceFacts = [];
  const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
  expect(await cache.forUnit(project, firstDialogue, 1)).toMatchObject({
    segmentKind: 'dialogue', speaker: '林乔', portrait: { ownerId: 'char-lin' }
  });
  expect(await cache.forUnit(project, afterFirstDialogue, 1)).toMatchObject({
    segmentKind: 'narration', speaker: null, background: { id: 'a' }, portrait: null
  });
  expect(await cache.forUnit(project, firstDialogue, 1)).toMatchObject({
    segmentKind: 'dialogue', portrait: { ownerId: 'char-lin' }
  });
});

it('keeps the speaker and scene when an approved legacy cutout fails layout validation', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { project, laterDialogue } = fixture();
  const asset = project.characters[0].basePortrait!;
  asset.cutout = testCutout(asset.dataUrl);
  const cache = new LiveAssetCache(directory, (_bytes, cutout) => cutout ? null : { width: 1, height: 1 });
  expect(await cache.forUnit(project, laterDialogue, 1)).toMatchObject({
    segmentKind: 'dialogue', speaker: '林乔', background: { id: 'a' }, portrait: null,
    portraitDiagnostic: expect.stringContaining('抠图校验未通过')
  });
  expect(asset.meta?.status).toBe('approved');
  expect(asset.cutout).toBeDefined();
});

it('keeps the original portrait visible when full preparation discovers a later outfit', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { project, firstDialogue, laterDialogue } = fixture();
  const character = project.characters[0];
  character.baseAppearanceBefore = 1;
  character.appearanceFacts = [
    { description: '旧外套', evidenceParagraphIds: ['p-0'] },
    { description: '银色胸针', evidenceParagraphIds: ['p-2'] }
  ];
  const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
  for (const unit of [firstDialogue, laterDialogue, firstDialogue]) {
    expect(await cache.forUnit(project, unit, 1)).toMatchObject({ portrait: { id: 'b' }, speaker: '林乔' });
  }
});

it('publishes immutable versions and rejects unapproved or undecodable images', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-asset-'));
  const { asset, project, afterFirstDialogue: firstDialogue } = fixture();
  const cache = new LiveAssetCache(directory, bytes => bytes[0] === 0x89 ? { width: 1, height: 1 } : null);
  const initial = (await cache.forUnit(project, firstDialogue, 1)).background!;
  const initialBytes = await fs.readFile(path.join(directory, 'game', initial.file));
  project.scenes[0].image = asset('bad', jpeg);
  expect((await cache.forUnit(project, firstDialogue, 2)).background).toBeNull();
  const versionCache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
  project.scenes[0].image = asset('replacement', jpeg);
  const replacement = (await versionCache.forUnit(project, firstDialogue, 3)).background!;
  expect(replacement.file).not.toBe(initial.file);
  await expect(fs.readFile(path.join(directory, 'game', initial.file))).resolves.toEqual(initialBytes);
  project.scenes[0].image = { ...project.scenes[0].image!, meta: { ...project.scenes[0].image!.meta!, status: 'unreviewed' } };
  expect((await versionCache.forUnit(project, firstDialogue, 4)).background).toBeNull();
});

it('restores the right voice and approved portrait from an old whole-turn annotation, including cold seeks', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-voice-'));
  const { asset } = fixture();
  const book = createProject('    小林说?该走了。\n    画龙说：你的呢？\n    小林：在这里。\n    门开了。', '对白回放');
  book.visualStyle.status = 'approved';
  const { units } = createLiveStory(book);
  book.characters = ['小林', '画龙'].map((name, i) => CharacterSchema.parse({
    id: 'char-' + i, name, visualDesign: {status: 'approved'}, basePortrait: asset('portrait-' + i)
  }));
  book.dialogueLines = book.novel.paragraphs.slice(0,3).map(({id, text}, i) => ({
    paragraphId: id, speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false,
    segments: [
      {type: 'narration', start: 0, end: 4, speakerId: null, speakerName: null, emotion: null},
      {type: 'dialogue', start: 4, end: text.length, speakerId: book.characters[i%2].id,
        speakerName: book.characters[i%2].name, emotion: 'neutral'}
    ]
  }));
  const saved = JSON.stringify(book.dialogueLines);
  expect(createLiveStory(book).units).toEqual(units);
  const cache = new LiveAssetCache(directory, () => ({width: 1,height: 1}), units);
  const speech = units.find(u => book.novel.fullText.slice(u.sourceStart, u.sourceEnd) === '你的呢？')!;
  const active = {segmentKind:'dialogue',speaker:'画龙',portrait:{ownerId:'char-1'},cast:[{ownerId:'char-1'}]};
  expect(await cache.forUnit(book, speech, 1)).toMatchObject(active);
  expect(await cache.forUnit(book, units[speech.ordinal-1], 1)).toMatchObject({segmentKind:'narration',speaker:null});
  for (const unit of [units[0], units[speech.ordinal+1]]) {
    expect(await cache.forUnit(book, unit, 1)).toMatchObject({mixed:true,speaker:'小林',portrait:{ownerId:'char-0'}});
  }
  expect((await cache.forUnit(book, units.at(-1)!, 1)).priorNarration).toBe(-1);
  expect(await cache.forUnit(book, speech, 1)).toMatchObject(active);
  expect(portraitDemand(book).get('char-1')?.pages).toEqual([1]);
  const noArt = {...book, characters: book.characters.map(c=>({...c,basePortrait:null}))};
  expect(await cache.forUnit(noArt,speech,2)).toMatchObject({segmentKind:'dialogue',speaker:'画龙',portrait:null});
  expect(JSON.stringify(book.dialogueLines)).toBe(saved);
});

it('stages a first named speaker on the same page as the label, without looking past the line', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-first-speaker-'));
  const { asset } = fixture();
  const book = createProject('办公室里很安静。\n    画龙：这张照片是谁拍的？\n门开了。', '首次登场');
  book.visualStyle.status = 'approved';
  const { units } = createLiveStory(book);
  const first = units.find(u => u.paragraphIndex === 1)!;
  const p = book.novel.paragraphs[1], start = p.text.indexOf('这张');
  const name = '画龙', id = 'char-long';
  book.characters = [CharacterSchema.parse({ id, name, visualDesign: {status:'approved'}, basePortrait:asset('long') })];
  book.storyState = { windows: [], conflicts: [], facts: [], identities: [{
    characterId:id, presence:'present', provisional:false, appearance:[],
    evidence:{paragraphId:p.id,quote:p.text.trim()}
  }] };
  book.worldBible = bootstrapWorldBible(book);
  const narration = {speakerId:null,speakerName:null,emotion:null};
  book.dialogueLines = [{paragraphId:p.id,isNarration:true,isInternalThought:false,...narration,segments:[
    {type:'narration',start:0,end:start,...narration},
    {type:'dialogue',start,end:p.text.length,speakerId:id,speakerName:name,emotion:'angry'}
  ]}];
  expect(createLiveStory(book).units).toEqual(units);
  const cache = new LiveAssetCache(directory, () => ({width:1,height:1}), units);
  const expected = {mixed:true,speaker:name,speakerId:id,portrait:{id:'long',ownerId:id},cast:[{ownerId:id}]};
  expect(await cache.forUnit(book,first,1)).toMatchObject(expected);
  expect(await cache.forUnit(book,units[0],1)).toMatchObject({portrait:null,cast:[]});
  expect(await cache.forUnit(book,first,1)).toMatchObject(expected);
  expect(portraitDemand(book).get(id)).toMatchObject({pages:[1],issues:[],speeches:1});
  const pending = {...book,characters:book.characters.map(c=>({...c,basePortrait:null}))};
  expect(portraitDemand(pending).get(id)?.pages).toEqual([1]);
  expect(await cache.forUnit(pending,first,2)).toMatchObject({speaker:name,portrait:null,cast:[]});
  expect(await cache.forUnit(book,first,3)).toMatchObject(expected);
  const hidden = {...book,characters:book.characters.map(c=>({...c,
    appearanceFacts:[{description:'银色胸针',evidenceParagraphIds:['p-2']}] }))};
  expect(await cache.forUnit(hidden,first,4)).toMatchObject({speaker:name,portrait:null,cast:[]});
  expect(portraitDemand(hidden).get(id)).toMatchObject({pages:[],hidden:1,issues:[]});
});

it('stages a literal unregistered title without inventing a portrait on a mixed page', async () => {
  const book = createProject('    值班员：请出示证件。', '未建档角色');
  const text = book.novel.paragraphs[0].text;
  book.dialogueLines = [{paragraphId:'p-0',speakerId:null,speakerName:null,isNarration:true,isInternalThought:false,
    emotion:null,segments:[{type:'dialogue',start:0,end:text.length,speakerId:null,speakerName:null,emotion:null}]}];
  const { units } = createLiveStory(book);
  const cache = new LiveAssetCache('', () => null, units);
  expect(await cache.forUnit(book, units[0], 1)).toMatchObject({mixed:true,speaker:'值班员',portrait:null,cast:[]});
});

it('keeps the source unit intact and stages the single verified voice inside mixed prose', async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(),'inkscene-mixed-'));
  const {project:base} = fixture();
  const text = '在宿舍里，林乔悲痛欲绝的说：我们分手吧。';
  const book = createProject(text,'同页对白');
  book.visualStyle.status = 'approved';
  const before = createLiveStory(book).units;
  expect(before).toHaveLength(1);
  book.characters = [{...base.characters[0],appearanceFacts:[]}];
  const start = text.indexOf('我们');
  book.dialogueLines = [{paragraphId:'p-0',isNarration:true,isInternalThought:false,speakerName:null,speakerId:null,
    emotion:null,segments:[
      {type:'narration',start:0,end:start,speakerId:null,speakerName:null,emotion:null},
      {type:'dialogue',start,end:text.length,speakerId:'char-lin',speakerName:'林乔',emotion:null}
    ]}];
  expect(createLiveStory(book).units).toEqual(before);
  const cache = new LiveAssetCache(directory,()=>({width:1,height:1}),before);
  const state = await cache.forUnit(book,before[0],1);
  expect(state).toMatchObject({mixed:true,segmentKind:'narration',segmentFallback:false,speaker:'林乔',
    cast:[{ownerId:'char-lin'}]});
  const changed=await cache.forUnit({...book,dialogueLines:[]},before[0],2);
  expect(changed).toMatchObject({mixed:false,portrait:null,cast:[]});
});
