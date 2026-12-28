import { expect, it } from 'vitest';
import { adoptArt, artHistory, artPrompt, artRecord, prepareArt, restoreArt, saveArtDraft } from '../../src/shared/art-workbench';
import { mergeSelectedCharacters } from '../../src/shared/character-identity';
import { createGeneratedAsset, getGenerationContext, getReadableSceneImage, resolveApprovedBase } from '../../src/shared/visual-workflow';
import { bootstrapWorldBible, worldPortraitCharacter } from '../../src/shared/worldbible';
import { validateProject } from '../../src/shared/project-utils';
import { approvedBaseProject, approvedScene, PNG_A, PNG_B, PNG_C, withTestCutout } from '../helpers/visual-fixture';
import type { Project, ImageTarget } from '../../src/shared/schema';

function proposal(p: Project, target: ImageTarget, prompt: string, dataUrl: string) {
  const staged = prepareArt(p, target, prompt);
  const image = createGeneratedAsset(staged, target, dataUrl, '实际提交 ' + prompt);
  return { original: artRecord(p, target), prompt, result: {
    projectId: p.id, targetId: target.id, dataUrl, kind: 'base', promptVersion: 0, requestId: 'test',
    styleVersion: staged.visualStyle.version, context: '', contextToken: getGenerationContext(staged, target),
    asset: target.type === 'character' ? withTestCutout(image) : image
  } };
}

const role = { type: 'character', id: 'char-a', kind: 'base' } as const;
const scene = { type: 'scene', id: 'scene-1' } as const;
it('does not switch portraits on draft, failed or stale generation; keeps the archived prompt on restore', () => {
  const p = approvedBaseProject();
  const prompt = '乌黑及肩直发，穿深蓝针织衫，神情平静。';
  const draft = validateProject(saveArtDraft(p, role, prompt));
  expect(draft.characters[0].artDraft).toBe(prompt);
  expect(resolveApprovedBase(draft, draft.characters[0])?.dataUrl).toBe(PNG_A);
  const candidate = proposal(draft, role, prompt, PNG_B);
  expect(() => adoptArt(saveArtDraft(draft, role, '其他描述'), role, candidate)).toThrow();
  expect(() => adoptArt(draft, role, { ...candidate, result: { ...candidate.result, dataUrl: PNG_C } })).toThrow();
  const changed = validateProject(adoptArt(draft, role, candidate));
  expect(resolveApprovedBase(changed, changed.characters[0])?.dataUrl).toBe(PNG_B);
  expect(changed.characters[0].artDraft).toBeUndefined();
  const old = artHistory(changed.characters[0])[0];
  const restored = restoreArt(changed, role, old);
  expect(artPrompt(restored.characters[0])).toBe(artPrompt(p.characters[0]));
  expect(resolveApprovedBase(restored, restored.characters[0])?.dataUrl).toBe(PNG_A);
  expect(artHistory(restored.characters[0])[0].dataUrl).toBe(PNG_B);
  expect(artHistory(changed.characters[0])[0].dataUrl).toBe(PNG_A);
});

it('restores the reviewed scene with its prompt and updates only existing consent', () => {
  let p = approvedScene(approvedBaseProject());
  const original = p.scenes[0].prompt;
  p.readingPlan.sceneVersions = { 'scene-1': 1 };
  p = adoptArt(p, scene, proposal(p, scene, original, PNG_A));
  const prompt = '雨后傍晚的小巷，斑驳石板，远处灯光映在水面上。';
  const draft = saveArtDraft(p, scene, prompt);
  expect(getReadableSceneImage(draft, draft.scenes[0])?.dataUrl).toBe(PNG_A);
  const second = validateProject(adoptArt(draft, scene, proposal(draft, scene, prompt, PNG_B)));
  expect(second.readingPlan.sceneVersions).toEqual({ 'scene-1': 2 });
  const restored = restoreArt(second, scene, second.scenes[0].imageArchive[0]);
  expect(restored.scenes[0].prompt).toBe(original);
  expect(getReadableSceneImage(restored, restored.scenes[0])?.dataUrl).toBe(PNG_A);
  expect(restored.readingPlan.sceneVersions).toEqual({ 'scene-1': 3 });
  expect(restored.scenes[0].imageArchive.map(a => a.dataUrl)).toEqual([PNG_B]);
});

it('combines different name, prompt and portrait owners, preserving source names, references and aliases after reopen', () => {
  const text = '林溪推门。\n小溪问好。\n林姑娘进门。';
  const p = approvedScene(approvedBaseProject(text));
  const b = approvedBaseProject(text, 'char-b').characters[0];
  const c = approvedBaseProject(text, 'char-c').characters[0];
  b.name = '小溪';
  c.name = '林姑娘';
  b.visualDesign.portraitPrompt = '深蓝色衣裙，黑色直发，神情平静。';
  p.characters.push(b, c);
  const next = adoptArt(p, { ...role, id: c.id }, proposal(p, { ...role, id: c.id }, artPrompt(c), PNG_B));
  const ids = next.characters.map(item => item.id);
  next.readingPlan.designVersions = Object.fromEntries(ids.map(id => [id, 1]));
  next.scenes[0].presentCharacters = ids;
  next.dialogueLines = [{ paragraphId: 'p-1', speakerId: 'char-b', speakerName: null,
    emotion: null, isNarration: false, isInternalThought: false }];
  next.storyState = { windows: [], facts: [], conflicts: [], identities: ids.map((id, i) => ({
    characterId: id, presence: 'present', provisional: false, appearance: [],
    evidence: { paragraphId: 'p-' + i, quote: next.novel.paragraphs[i].text }
  })) };
  next.worldBible = bootstrapWorldBible(next);
  const choice = { ids, name: '林溪', designId: b.id, prompt: artPrompt(b), portraitId: c.id };
  const merged = validateProject(mergeSelectedCharacters(next, choice));
  expect(merged.characters).toHaveLength(1);
  const [actor] = merged.characters;
  expect(actor.name).toBe('林溪');
  expect(actor.resolvedAliases).toEqual(expect.arrayContaining(['小溪', '林姑娘']));
  expect(artPrompt(actor)).toBe(artPrompt(b));
  expect(resolveApprovedBase(merged, actor)?.dataUrl).toBe(PNG_B);
  expect(actor.basePortrait?.meta?.prompt).toBe('实际提交 ' + artPrompt(c));
  expect(artHistory(actor).some(img => img.dataUrl === PNG_A)).toBe(true);
  expect(merged.storyState!.identities.every(item => item.characterId === actor.id)).toBe(true);
  expect(merged.dialogueLines[0]).toMatchObject({ speakerName: '小溪', speakerId: actor.id });
  expect(merged.scenes[0].presentCharacters).toEqual([actor.id]);
  expect(Object.keys(merged.readingPlan.designVersions)).toEqual([actor.id]);
  expect(worldPortraitCharacter(merged, actor.id, text.length)?.id).toBe(actor.id);
  expect(merged.novel.fullText).toBe(text);
  expect(() => mergeSelectedCharacters(next, { ...choice, ids: [c.id, c.id] })).toThrow();
});
