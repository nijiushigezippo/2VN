import { describe, expect, it } from 'vitest';
import { activeWorld, bootstrapWorldBible, confirmWorldWindow, manuallyLinkWorld, scopedWorldLocation, setWorldLinkStatus,
  validateWorldProposal, worldHints, worldKnownPeople, worldLocationId, worldPortraitCharacter, worldRecordId } from '../../src/shared/worldbible';
import { compilePresentationSegments } from '../../src/shared/novel-presentation';
import { resolvePresentationBackground } from '../../src/shared/presentation-scene';
import { deriveBackgroundIdentity, findReusableSceneBackground } from '../../src/shared/background-reuse';
import { CharacterSchema } from '../../src/shared/schema';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { refineWorldBible } from '../../src/main/worldbible-bootstrap';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { assessSourceIntegrity } from '../../src/main/evaluation/integrity';
import { getPreparationContext } from '../../src/shared/reading-flow';
import { approveReadingPlan, getReadingAssetQueue } from '../../src/shared/reading-flow';
import { getReadableSceneImage } from '../../src/shared/visual-workflow';
import { designedCharacter } from '../helpers/visual-fixture';
import { compileVisualShots } from '../../src/shared/visual-shot';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { mockWorldProvider, peopleBase, placeBase, ref, withPeopleIndex, withPlacesIndex } from './cases';

describe('WorldBible on the saved project and ordinary reader path', () => {
  it('scans chapters, candidates and cooccurrences with exact anchors and reloads from existing project serialization', () => {
    const project = peopleBase();
    const index = bootstrapWorldBible(project);
    expect(index.chapters).toHaveLength(2);
    expect(index.candidates.find(row => row.name === '女生')?.ambiguous).toBe(true);
    expect(index.candidates.some(row => row.cooccurrences.length > 0)).toBe(true);
    for (const item of index.candidates) for (const anchor of item.mentions) {
      expect(project.novel.fullText.slice(anchor.start, anchor.end)).toBe(anchor.quote);
    }
    const saved = validateProject(JSON.parse(JSON.stringify({ ...project, worldBible: index })));
    expect(activeWorld(saved)).toEqual(index);
    expect(bootstrapWorldBible(saved).cacheHits).toBe(1);
    expect(activeWorld({ ...saved, novel: { ...saved.novel, fullText: saved.novel.fullText + '版本变化' } })).toBeUndefined();
    expect(validateProject(project).worldBible).toBeUndefined();
  });

  it('projects same-character IDs only after the introduction and retracts without losing dialogue or assets', () => {
    const project = withPeopleIndex();
    const early = project.novel.paragraphs[1], later = project.novel.paragraphs[5];
    const pointer = compilePresentationSegments(project, early).find(row => row.type === 'dialogue');
    expect(pointer).toMatchObject({ speakerId: 'char-mask', speakerName: '黑衣人' });
    expect(worldKnownPeople(project, early.end).map(row => row.name)).not.toContain('张三');
    expect(worldPortraitCharacter(project, 'char-mask', early.end)?.basePortrait).toBeNull();
    const after = compilePresentationSegments(project, later).find(row => row.type === 'dialogue');
    expect(after).toMatchObject({ speakerId: 'char-zhang', sourceSpeakerId: 'char-mask', speakerName: '黑衣人' });
    expect(worldPortraitCharacter(project, 'char-mask', later.end)?.basePortrait?.meta?.id)
      .toBe(project.characters[0].basePortrait?.meta?.id);
    expect(compilePresentationSegments(project, early).find(row => row.type === 'dialogue')).toEqual(pointer);
    const link = project.worldBible!.links.find(row => row.status === 'confirmed')!;
    const undone = setWorldLinkStatus(project, link.id, 'rejected');
    expect(compilePresentationSegments(undone, later).find(row => row.type === 'dialogue')?.speakerId).toBe('char-mask');
    expect(undone.dialogueLines).toBe(project.dialogueLines);
    expect(undone.characters).toBe(project.characters);
    expect(getPreparationContext(project)).not.toBe(getPreparationContext(undone));
    expect(assessSourceIntegrity(undone, createLiveStory(undone)).exact).toBe(true);
  });

  it('preserves same-label people as separate occurrences, retains IDs through a clothing change, and adds an omitted later person', () => {
    const project = withPeopleIndex();
    const end = project.novel.fullText.length;
    expect(worldRecordId(project, 'character', 'char-girl-one', end)).toBe('char-girl-one');
    expect(worldRecordId(project, 'character', 'char-girl-two', end)).toBe('char-girl-two');
    const people = project.characters.map(character => character.id === 'char-zhang' ? { ...character, appearanceFacts: [
      { description: '深灰旧外套', evidenceParagraphIds: ['p-6'] }, { description: '白制服', evidenceParagraphIds: ['p-9'] }
    ] } : character);
    const added = CharacterSchema.parse({ name: '阿珞', id: 'char-aluo' });
    const updated = confirmWorldWindow({ ...project, characters: [...people, added],
      storyState: { ...project.storyState!, identities: [...project.storyState!.identities,
        { characterId: added.id, evidence: ref(8, '阿珞终于抬起了头'), appearance: [], provisional: false, presence: 'present' }]
      } }, 8, 10);
    expect(updated.worldBible?.candidates.find(row => row.name === '阿珞')?.mentions[0].paragraphId).toBe('p-8');
    expect(worldRecordId(updated, 'character', 'char-zhang', end)).toBe('char-zhang');
    expect(worldPortraitCharacter(updated, 'char-zhang', end)).toBeUndefined();
  });

  it('keeps time variants separate, a qualified returned location stable, and names in different buildings unrelated', () => {
    const project = withPlacesIndex();
    const [original, evening, north, alias, dream] = project.scenes;
    const at = project.novel.paragraphs[8].end;
    expect(worldLocationId(project, alias, at)).toBe(worldLocationId(project, original, at));
    expect(worldLocationId(project, north, at)).not.toBe(worldLocationId(project, original, at));
    expect(scopedWorldLocation(project, '走廊', ref(5, '北楼走廊'), 'current')).toBeNull();
    expect(scopedWorldLocation(project, '桐楼走廊', ref(4, '她回到桐楼走廊'), 'current')).toBe(worldLocationId(project, original, at));
    expect(deriveBackgroundIdentity(project, evening)?.variantId).not.toBe(deriveBackgroundIdentity(project, original)?.variantId);
    expect(findReusableSceneBackground(project, alias.id)?.sceneId).toBe(original.id);
    expect(findReusableSceneBackground(project, north.id)).toBeNull();
    expect(findReusableSceneBackground(project, evening.id)).toBeNull();
    expect(findReusableSceneBackground(project, dream.id)).toBeNull();
    expect(worldLocationId(project, alias, project.novel.paragraphs[1].end))
      .not.toBe(worldLocationId(project, original, at));
    expect(resolvePresentationBackground(project, 2).scene?.location).not.toBe('丁香医院');
  });

  it('keeps a parent link out of reuse and rejects dream and ungrounded same-name proofs', () => {
    const project = withPlacesIndex();
    const north = project.scenes.find(row => row.id === 'scene-6')!;
    const northBuilding = { ...north, id: 'scene-19', location: '北楼', locationId: 'loc-old-building', evidenceRefs: [ref(5, '属于北楼')] };
    const linked = manuallyLinkWorld({ ...project, scenes: [...project.scenes, northBuilding] }, 'location', 'parent',
      north.id, northBuilding.id, ref(5, '北楼走廊属于北楼。'));
    expect(worldRecordId(linked, 'location', north.id, project.novel.fullText.length)).toBe(north.id);
    expect(validateWorldProposal(project, { kind: 'location', relation: 'same',
      from: { name: '桐楼走廊', evidence: ref(9, '在梦里，她走进桐楼走廊。') },
      to: { name: '桐楼走廊', evidence: ref(1, '桐楼走廊') }, proof: ref(9, '在梦里，她走进桐楼走廊。') }, 'model')).toBeNull();
  });

  it('does not give early stages future relationship hints and treats failed model indexing as a recoverable observation', async () => {
    const project = withPeopleIndex();
    const early = project.novel.paragraphs.slice(0, 3);
    expect(JSON.stringify(worldHints(project, early))).not.toContain('张三');
    let invoked = 0;
    const result = await refineWorldBible(project, { budget: 1 }, mockWorldProvider, '', new AbortController().signal, async (_url, init) => {
      invoked++;
      expect(JSON.stringify(init?.body).length).toBeLessThan(13500);
      return new Response('{}', { status: 503 });
    });
    expect(invoked).toBe(1);
    expect(result.processed.at(-1)).toMatchObject({ status: 'failed', stats: { requests: 1 } });
    expect(compilePresentationSegments({ ...project, worldBible: result }, project.novel.paragraphs[1])
      .find(row => row.type === 'dialogue')?.speakerName).toBe('黑衣人');
  });

  it('validates bounded model quotes, deduplicates cached work and respects a rejected manual decision', async () => {
    let project = withPeopleIndex();
    const link = project.worldBible!.links.find(row => row.status === 'confirmed')!;
    project = setWorldLinkStatus(project, link.id, 'rejected');
    const focus = project.worldBible!.candidates.find(row => row.name === '黑衣人')!;
    const controller = new AbortController();
    const raw = { candidates: [{ kind: 'character', name: '无中生有', evidence: ref(2, '编造的信息') }],
      links: [{ kind: link.kind, relation: link.relation, from: { name: link.from.name, evidence: link.from.evidence },
        to: { name: link.to.name, evidence: link.to.evidence }, proof: link.proof }] };
    const fake: typeof fetch = async () => Response.json({ choices: [{ message: { content: JSON.stringify(raw) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 } });
    const first = await refineWorldBible(project, { candidateId: focus.id, budget: 1 }, mockWorldProvider, '', controller.signal, fake);
    expect(first.processed[0].stats).toMatchObject({ estimated: false, inputTokens: 100, outputTokens: 20, requests: 1 });
    expect(first.candidates.some(c => c.name === '无中生有')).toBe(false);
    expect(first.links.find(row => row.id === link.id)?.status).toBe('rejected');
    const repeated = await refineWorldBible({ ...project, worldBible: first }, { candidateId: focus.id }, mockWorldProvider, '', controller.signal,
      async () => { throw new Error('cache should skip transport'); });
    expect(repeated.cacheHits).toBe(1);
    expect(repeated.processed).toHaveLength(1);
  });

  it('keeps empty or unindexed old source immediately readable', () => {
    const project = createProject('正文原样可读。', '迁移');
    expect(assessSourceIntegrity(project, createLiveStory(project)).exact).toBe(true);
  });

  it('retains the locally approved old image after namespace changes and rejects forged reveal offsets', () => {
    const places = withPlacesIndex();
    expect(getReadableSceneImage(places, places.scenes[0])?.meta?.id).toBe('world-approved-corridor');
    const people = withPeopleIndex();
    const link = people.worldBible!.links.find(row => row.status === 'confirmed')!;
    const changed = { ...people, worldBible: { ...people.worldBible!, links: [{ ...link, reveal: 0 }] } };
    expect(worldRecordId(changed, 'character', 'char-mask', people.novel.paragraphs[1].end)).toBe('char-mask');
  });

  it('removes a repeat portrait from the existing queue only after its source reveal', () => {
    const initial = designedCharacter(peopleBase(), 'char-mask');
    const A = approveReadingPlan(initial);
    const B = approveReadingPlan(withPeopleIndex(initial));
    const demand = (project: typeof A, start: number, end: number) => getReadingAssetQueue(project, start, end)
      .filter(target => target.type === 'character' && target.id === 'char-mask').length;
    expect(demand(A, 5, 7)).toBe(1);
    expect(demand(B, 5, 7)).toBe(0);
    expect(demand(B, 1, 3)).toBe(1);
  });

  it('withholds a future character focus and resolves a later focus without rewriting the shot', () => {
    const project = withPeopleIndex();
    const early = ref(1, '黑衣人说'), later = ref(5, '黑衣人说');
    const shots = compileVisualShots(project, [
      { kind: 'character_focus', narrativeLayer: 'current', characterId: 'char-zhang', focus: '张三',
        start: early, end: ref(2, '我去守门。'), evidence: [early], exitAction: 'restore_scene' },
      { kind: 'character_focus', narrativeLayer: 'current', characterId: 'char-mask', focus: '黑衣人',
        start: later, end: ref(6, '今晚出发。'), evidence: [later], exitAction: 'restore_scene' }
    ], 0, project.novel.paragraphs.length);
    const state = { ...project, visualShots: shots };
    const before = resolveVisualPresentation(state, 1, state.novel.paragraphs[1].end);
    const after = resolveVisualPresentation(state, 5, state.novel.paragraphs[5].end);
    expect(before.trace.focus).not.toBe('张三');
    expect(before.characterId).toBeUndefined();
    expect(after.characterId).toBe('char-zhang');
    expect(shots.at(-1)?.characterId).toBe('char-mask');
  });
});
