import { version } from '../../package.json';
import { describe, it, expect } from 'vitest';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { createDemoProject } from '../../src/shared/demo-project';
import { CharacterSchema, SceneSchema } from '../../src/shared/schema';
import { bootstrapWorldBible } from '../../src/shared/worldbible';
import { mergeConfirmedCharacters } from '../../src/shared/character-identity';
import { applyReadingPreparation, getPreparationContext } from '../../src/shared/reading-flow';
import { resolveApprovedBase } from '../../src/shared/visual-workflow';
import { approvedBaseProject, DESIGN } from '../helpers/visual-fixture';

describe('project-utils', () => {
  describe('createProject', () => {
    it('creates a valid project from text', () => {
      const p = createProject('hello\nworld', 'test', 'utf-8');
      expect(p.novel.paragraphs.length).toBe(2);
      expect(p.characters).toEqual([]);
      expect(p.scenes).toEqual([]);
      expect(p.dialogueLines).toEqual([]);
      expect(p.version).toBe(version);
      expect(p.id).toMatch(/^proj-/);
    });
  });

  describe('validateProject', () => {
    it('passes valid demo project', () => {
      const demo = createDemoProject();
      expect(() => validateProject(demo)).not.toThrow();
    });

    it('rejects when paragraph text does not match span', () => {
      const demo = createDemoProject();
      const bad = JSON.parse(JSON.stringify(demo));
      bad.novel.paragraphs[0].text = 'NOT_THE_REAL_TEXT';
      expect(() => validateProject(bad)).toThrow(/原文段落覆盖或偏移量无效/);
    });

    it('rejects duplicate character IDs', () => {
      const demo = createDemoProject();
      const bad = JSON.parse(JSON.stringify(demo));
      bad.characters.push({ ...bad.characters[0] });
      expect(() => validateProject(bad)).toThrow(/重复角色 ID/);
    });

    it('only repairs duplicate indexed drafts tied to the same unique source occurrence', () => {
      const p = createProject('季禾走进书房。\n同名的季禾随后进门。', '同名记录');
      p.characters = [0, 1, 2].map(i => CharacterSchema.parse({ name: '季禾', id: 'char-layered-' + i }));
      p.storyState = { facts: [], windows: [], conflicts: [], identities: p.characters.map((c, i) => ({
        characterId: c.id, presence: 'present', provisional: false, appearance: [],
        evidence: { paragraphId: i === 2 ? 'p-1' : 'p-0', quote: i === 2 ? '同名的季禾' : '季禾走进书房' }
      })) };
      p.worldBible = bootstrapWorldBible(p);
      const next = validateProject(p);
      expect(next.characters.map(c => c.id)).toEqual(['char-layered-0', 'char-layered-2']);
      expect(validateProject(next)).toEqual(next);
      p.characters[1].visualDesign.status = 'approved';
      expect(validateProject(p).characters).toHaveLength(3);
    });

    it('repairs duplicate named drafts on open and remaps references without adopting the other portrait', () => {
      const first = 'char-layered-early';
      const other = 'char-layered-late';
      const text = '苏眉进门。\n\n苏眉点头。';
      const project = approvedBaseProject(text, first);
      const original = { ...project.characters[0], name: '苏眉', baseAppearanceBefore: 1, appearanceFacts: [] };
      const discarded = CharacterSchema.parse({ ...original, id: other, name: ' 苏眉 ', baseAppearanceBefore: 2,
        visualDesign: { ...DESIGN, hair: '乌黑短发，露出双耳', status: 'approved', version: original.visualDesign.version },
        basePortrait: { ...original.basePortrait!, meta: { ...original.basePortrait!.meta!, id: 'alternate-base' } } });
      const anonymous = ['char-layered-girl-first', 'char-layered-girl-second']
        .map(id => CharacterSchema.parse({ id, name: '女生' }));
      project.characters = [discarded, original, ...anonymous];
      const firstEvidence = { paragraphId: 'p-0', quote: '苏眉进门' };
      const laterEvidence = { paragraphId: 'p-1', quote: '苏眉点头' };
      project.storyState = { facts: [], windows: [], conflicts: [], identities: [
        { characterId: first, evidence: firstEvidence, presence: 'present', provisional: false, appearance: [] },
        { characterId: other, evidence: laterEvidence, presence: 'present', provisional: false, appearance: [] }
      ] };
      project.scenes = [SceneSchema.parse({ id: 'scene-0', paragraphStartIdx: 0, paragraphEndIdx: 2,
        presentCharacters: [first, other] })];
      project.dialogueLines = [{ paragraphId: 'p-1', speakerId: other, speakerName: '苏眉', emotion: null,
        isNarration: false, isInternalThought: false, segments: [{ start: 0, end: '苏眉点头。'.length,
          type: 'dialogue', speakerId: other, speakerName: '苏眉', emotion: null }],
        anchors: [{ fragmentId: 'test-fragment', type: 'dialogue', speakerId: other }] }];
      project.visualShots = [{ id: 'shot-test', narrativeLayer: 'current', kind: 'character_focus', exitAction: 'restore_scene',
        characterId: other, start: firstEvidence, end: laterEvidence, evidence: [laterEvidence],
        sourceStartOffset: 0, sourceEndOffset: project.novel.fullText.length }];
      project.readingPlan = { ...project.readingPlan, status: 'approved', approvedAt: '2026-01-01', endIdx: 2,
        designVersions: { [first]: original.visualDesign.version, [other]: discarded.visualDesign.version } };
      const fixed = validateProject(project);
      expect(fixed.characters.map(character => character.id)).toEqual([first, ...anonymous.map(character => character.id)]);
      expect(fixed.characters[0]).toMatchObject({ visualDesign: original.visualDesign,
        assetArchive: [{ mergedFromCharacterId: other, asset: discarded.basePortrait }] });
      expect(resolveApprovedBase(fixed, { ...fixed.characters[0], basePortrait: null })).toBeNull();
      expect(fixed.dialogueLines[0]).toMatchObject({ speakerId: first, segments: [{ speakerId: first }], anchors: [{ speakerId: first }] });
      expect(fixed.storyState?.identities.map(identity => identity.characterId)).toEqual([first, first]);
      expect(fixed.scenes[0].presentCharacters).toEqual([first]);
      expect(fixed.visualShots?.[0].characterId).toBe(first);
      expect(fixed.readingPlan).toMatchObject({ status: 'approved', approvedAt: '2026-01-01',
        designVersions: { [first]: original.visualDesign.version } });
      expect(validateProject(fixed)).toEqual(fixed);

      const merged = applyReadingPreparation(project, { projectId: project.id, contextToken: getPreparationContext(fixed),
        project: fixed, startIdx: 0, endIdx: 2 });
      expect(merged.characters.map(character => character.id)).toEqual(fixed.characters.map(character => character.id));
      expect(merged.characters[0].assetArchive).toEqual(fixed.characters[0].assetArchive);
    });

    it('keeps an ambiguous shared title separate so the user can decide which records to merge', () => {
      const project = createProject([
        '梁教授敲门。', '这位是棋手，梁书夜，梁教授。', '这位是律师，梁明辉，梁教授。'
      ].join('\n\n'), '同姓同称谓');
      project.characters = ['梁教授', '梁书夜', '梁明辉'].map((name, index) =>
        CharacterSchema.parse({ id: `char-layered-${index}`, name }));
      project.storyState = { facts: [], windows: [], conflicts: [], identities: project.characters.map((character, index) => ({
        characterId: character.id, presence: 'present', provisional: false, appearance: [],
        evidence: { paragraphId: `p-${index}`, quote: project.novel.paragraphs[index].text }
      })) };
      project.dialogueLines = [{ paragraphId: 'p-1', speakerId: project.characters[1].id, speakerName: '梁书夜', emotion: null,
        isNarration: false, isInternalThought: false }];

      const opened = validateProject(project);
      expect(opened.characters).toHaveLength(3);
      const ids = opened.characters.map(character => character.id);
      const merged = validateProject(mergeConfirmedCharacters(opened, ids[0], ids[1]));
      expect(merged.characters.map(character => character.id)).toEqual([ids[0], ids[2]]);
      expect(merged.characters[0].aliases).toEqual(['梁书夜']);
      expect(merged.dialogueLines[0]).toMatchObject({ speakerId: ids[0], speakerName: '梁书夜' });
      expect(merged.storyState?.identities.map(identity => identity.characterId)).toEqual([ids[0], ids[0], ids[2]]);
    });

    it('merges an alias stated in the source and leaves a loosely associated name separate', () => {
      const project = createProject('老灰进门。\n\n老灰，本名沈远。\n\n沈远和沈医生说话。', '原文别名');
      project.characters = ['老灰', '沈远', '沈医生'].map((name, index) =>
        CharacterSchema.parse({ id: `char-layered-${index}`, name }));
      project.storyState = { facts: [], windows: [], conflicts: [], identities: project.characters.map((character, index) => ({
        characterId: character.id, presence: 'present', provisional: false, appearance: [],
        evidence: { paragraphId: `p-${index}`, quote: project.novel.paragraphs[index].text }
      })) };
      const opened = validateProject(project);
      expect(opened.characters.map(character => [character.name, character.aliases])).toEqual([
        ['老灰', ['沈远']], ['沈医生', []]
      ]);
    });

    it('preserves both pictures when a later preparation window proves that two existing roles are one person', () => {
      const text = '梁教授进门。\n\n这位是棋手，梁书夜，梁教授。\n\n梁书夜关门。';
      const first = 'char-layered-title';
      const other = 'char-layered-name';
      const project = approvedBaseProject(text, first);
      const later = approvedBaseProject(text, other).characters[0];
      project.characters = [{ ...project.characters[0], name: '梁教授', baseAppearanceBefore: 1 },
        { ...later, name: '梁书夜', baseAppearanceBefore: 3 }];
      const identity = (characterId: string, index: number) => ({ characterId, presence: 'present' as const,
        provisional: false, appearance: [], evidence: { paragraphId: `p-${index}`, quote: project.novel.paragraphs[index].text } });
      const story = { facts: [], windows: [], conflicts: [], identities: [identity(first, 0), identity(other, 2)] };
      project.storyState = story;
      expect(validateProject(project).characters).toHaveLength(2);

      const prepared = validateProject({ ...project, storyState: { ...story, identities: [...story.identities, identity(other, 1)] } });
      expect(prepared.characters.map(character => character.id)).toEqual([first]);
      const applied = applyReadingPreparation(project, { projectId: project.id, contextToken: getPreparationContext(project),
        project: prepared, startIdx: 1, endIdx: 2 });
      expect(applied.characters.map(character => character.id)).toEqual([first]);
      expect(applied.characters[0]).toMatchObject({ basePortrait: project.characters[0].basePortrait!,
        resolvedAliases: ['梁书夜'], assetArchive: [{ mergedFromCharacterId: other, asset: later.basePortrait }] });
      expect(resolveApprovedBase(applied, applied.characters[0])).toEqual(project.characters[0].basePortrait);
    });

    it('rejects scene referencing unknown character', () => {
      const demo = createDemoProject();
      const bad = JSON.parse(JSON.stringify(demo));
      bad.scenes[0].presentCharacters.push('char-nonexistent');
      expect(() => validateProject(bad)).toThrow(/引用未知角色/);
    });

    it('rejects dialogue with unknown paragraph', () => {
      const demo = createDemoProject();
      const bad = JSON.parse(JSON.stringify(demo));
      bad.dialogueLines.push({ paragraphId: 'p-99999', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false });
      expect(() => validateProject(bad)).toThrow(/引用未知段落/);
    });

    it('downgrades invalid loaded segment metadata to narration while keeping the line position', () => {
      const project = createProject('女生说：你好。', 't', 'utf-8');
      project.dialogueLines = [{
        paragraphId: 'p-0', speakerId: 'char-girl', speakerName: '女生', emotion: 'fear',
        isNarration: false, isInternalThought: false,
        segments: [
          { type: 'narration', start: 0, end: 3, speakerId: null, speakerName: null, emotion: null },
          // gap: index 3..4 was omitted
          { type: 'dialogue', start: 4, end: 7, speakerId: 'char-girl', speakerName: '女生', emotion: null }
        ]
      }];
      project.characters = [CharacterSchema.parse({ id: 'char-girl', name: '女生', aliases: [] })];
      const loaded = validateProject(project);
      expect(loaded.dialogueLines).toHaveLength(1);
      expect(loaded.dialogueLines[0]).toMatchObject({
        paragraphId: 'p-0', isNarration: true, isInternalThought: false,
        speakerId: null, speakerName: null, emotion: null
      });
      expect(loaded.dialogueLines[0].segments).toBeUndefined();
    });

    it('downgrades segment speakers referencing unknown characters but keeps strict line validation', () => {
      const project = createProject('你好。', 't', 'utf-8');
      project.dialogueLines = [{
        paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
        isNarration: false, isInternalThought: false,
        segments: [{ type: 'dialogue', start: 0, end: 3, speakerId: 'char-missing', speakerName: null, emotion: null }]
      }];
      const loaded = validateProject(project);
      expect(loaded.dialogueLines[0].isNarration).toBe(true);
      expect(loaded.dialogueLines[0].segments).toBeUndefined();

      // Unrelated structural validation stays strict.
      const badLine = JSON.parse(JSON.stringify(createProject('a\nb', 't', 'utf-8')));
      badLine.dialogueLines.push({
        paragraphId: 'p-0', speakerId: 'char-missing', speakerName: null, emotion: null,
        isNarration: false, isInternalThought: false
      });
      expect(() => validateProject(badLine)).toThrow(/未知角色/);
    });

    it('accepts valid inner_monologue/action segment metadata', () => {
      const project = createProject('她推开门，心里想着：不能退缩。', 't', 'utf-8');
      const split = project.novel.paragraphs[0].text.indexOf('心里');
      project.dialogueLines = [{
        paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null,
        isNarration: false, isInternalThought: false,
        segments: [
          { type: 'narration', start: 0, end: split, speakerId: null, speakerName: null, emotion: null, action: 'open_door' },
          { type: 'inner_monologue', start: split, end: project.novel.paragraphs[0].text.length,
            speakerId: null, speakerName: null, emotion: 'thinking' }
        ]
      }];
      const loaded = validateProject(project);
      expect(loaded.dialogueLines[0].segments?.map(segment => segment.type)).toEqual(['narration', 'inner_monologue']);
      expect(loaded.dialogueLines[0].segments?.[0].action).toBe('open_door');
    });

    it('rejects invalid schema version', () => {
      const demo = createDemoProject();
      const bad = JSON.parse(JSON.stringify(demo));
      bad.schemaVersion = 999;
      expect(() => validateProject(bad)).toThrow();
    });

    it('keeps persisted zero-length or out-of-novel scene ranges strictly invalid with exact bounds', () => {
      const zeroLength = createProject('a\nb\nc', '持久化范围', 'utf-8');
      zeroLength.scenes = [SceneSchema.parse({ id: 'scene-1', paragraphStartIdx: 1, paragraphEndIdx: 1 })];
      expect(() => validateProject(zeroLength)).toThrow(
        /场景 scene-1.*段落范围无效.*paragraphStartIdx=1.*paragraphEndIdx=1.*单段 p-1.*全书段落总数 3/
      );

      const beyondNovel = createProject('a\nb\nc', '持久化范围越界', 'utf-8');
      beyondNovel.scenes = [SceneSchema.parse({ id: 'scene-1', paragraphStartIdx: 1, paragraphEndIdx: 9 })];
      expect(() => validateProject(beyondNovel)).toThrow(
        /paragraphEndIdx=9.*超出全书段落总数 3.*end 最大只能等于 3/
      );
    });
  });
});
