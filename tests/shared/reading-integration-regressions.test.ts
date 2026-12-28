import { expect, it } from 'vitest';
import { AppSettingsSchema, DialogueLineSchema, ProjectSchema, SceneSchema } from '../../src/shared/schema';
import { imageTargetServiceConfigured, isDemoProject } from '../../src/renderer/reading';
import { designCompletenessProblems } from '../../src/shared/reading-quality';
import { applyReadingPreparation, approveReadingPlan, getPreparationContext, getReadingAssetQueue, hasApprovedReadingPlan } from '../../src/shared/reading-flow';
import { createGeneratedAsset, getReadablePortrait } from '../../src/shared/visual-workflow';
import { addApprovedExpression, approvedBaseProject, approvedScene, PNG_B } from '../helpers/visual-fixture';

function pureEnvironment(description: string, timeOfDay = '夜晚', lighting = '暖灯与小窗外微光') {
  return {
    description,
    layout: '房间内桌案与书架形成稳定纵深，前景地面开阔',
    camera: '平视中景广角，前景干净，为人物立绘保留空间',
    objects: ['木桌', '书架', '窗'],
    ambient: '安静而略带旧纸气息',
    timeOfDay,
    lighting,
    weather: '无',
    materials: ['木材', '纸张'],
    inferredAdditions: []
  };
}

function plannedProject() {
  let project = approvedScene(approvedBaseProject(Array.from({ length: 96 }, (_, i) => i === 1 ? "林溪说：“好。”" : `第${i + 1}段，林溪站在书铺中。`).join('\n')));
  project.scenes[0].paragraphEndIdx = 50;
  project.readingPlan = { ...project.readingPlan, status: 'draft', startIdx: 0, endIdx: 50 };
  return approveReadingPlan(project);
}

it('prepares a draft beyond the first 50 paragraphs for explicit confirmation', () => {
  const current = plannedProject();
  const incoming = ProjectSchema.parse(current);
  incoming.scenes.push(SceneSchema.parse({
    id: 'scene-2', paragraphStartIdx: 50, paragraphEndIdx: 96, summary: '夜晚书铺',
    prompt: '场景背景：夜晚的书铺室内，暖灯照亮木桌、书架与书页。纯环境空镜。',
    presentCharacters: ['char-a'],
    environment: pureEnvironment('夜晚的书铺室内，暖灯照亮木桌、书架与书页')
  }));
  incoming.analysisHistory.push({ timestamp: new Date().toISOString(), chunkStartIdx: 50, chunkEndIdx: 96, success: true, errorMessage: null });
  const result = { projectId: current.id, contextToken: getPreparationContext(current), project: incoming, startIdx: 50, endIdx: 96 };
  const extended = applyReadingPreparation(current, result);
  expect(extended.readingPlan).toMatchObject({ startIdx: 50, endIdx: 96, status: 'draft' });
  expect(hasApprovedReadingPlan(extended)).toBe(false);
  expect(approveReadingPlan(extended, false).readingPlan.endIdx).toBe(96);
  expect(extended.novel).toBe(current.novel);
});

it('does not skip a pending scene image that the reader cannot display', () => {
  const project = plannedProject();
  const scene = project.scenes[0];
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_B, scene.prompt);
  expect(getReadingAssetQueue(project)).toContainEqual({ type: 'scene', id: scene.id, kind: 'base' });
  expect(scene.image.meta?.status).toBe('unreviewed');
});

it('uses saved approved expressions and falls back to the base if their reference expires, without queuing a replacement', () => {
  const project = addApprovedExpression(plannedProject());
  project.dialogueLines = [DialogueLineSchema.parse({ paragraphId: 'p-0', speakerId: 'char-a', speakerName: '林溪', emotion: '低声微笑' })];
  const asset = project.characters[0].expressionPortraits.happy!;
  expect(getReadablePortrait(project, project.characters[0], '高兴')).toBe(asset);
  asset.meta = { ...asset.meta!, status: 'approved', referenceId: 'retired-front-reference' };
  expect(getReadablePortrait(project, project.characters[0], '高兴')).toBe(project.characters[0].basePortrait);
  expect(getReadingAssetQueue(project).filter(target => target.type === 'character')).toEqual([]);
});

it('prepares scene backgrounds before the first portrait', () => {
  let project = plannedProject();
  project.characters[0].basePortrait = null;
  project.scenes[0].paragraphEndIdx = 10;
  project.scenes.push(SceneSchema.parse({
    id: 'scene-2', paragraphStartIdx: 10, paragraphEndIdx: 50, summary: '后续庭院',
    prompt: '场景背景：后续的安静庭院，石桌与院墙排列。纯环境空镜。',
    presentCharacters: ['char-a'],
    environment: pureEnvironment('后续的安静庭院，石桌与院墙排列', '白天', '充足自然光')
  }));
  project = approveReadingPlan(project);
  const queue = getReadingAssetQueue(project);
  expect(queue.map(target => target.id).slice(0, 3)).toEqual([project.scenes[0].id, 'scene-2', 'char-a']);
});

it('accepts explicit no-accessory choices and distinguishes visual-completion notes from empty placeholders', () => {
  const project = plannedProject();
  const design = { ...project.characters[0].visualDesign, accessories: '无', avoid: '无', designNotes: '原文未描述脸部细节，视觉补全采用椭圆脸和细眉' };
  expect(designCompletenessProblems(design)).toEqual([]);
});

it('keeps local pose generation available without the remote key while expression generation is paused', () => {
  const settings = AppSettingsSchema.parse({ schemaVersion: 1, imageProvider: { enabled: true, protocol: 'openai-images', baseUrl: 'https://example.invalid/v1' } });
  const keyStatus = { text: false, image: false };
  const pose = { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' } as const;
  expect(imageTargetServiceConfigured(pose, settings, keyStatus, false)).toBe(true);
  expect(imageTargetServiceConfigured({ type: 'character', id: 'char-a', expression: 'happy' }, settings, keyStatus, false)).toBe(false);
  expect(imageTargetServiceConfigured({ type: 'character', id: 'char-a', kind: 'base' }, settings, keyStatus, false)).toBe(false);
  expect(imageTargetServiceConfigured({ type: 'scene', id: 'scene-1' }, settings, keyStatus, false)).toBe(false);
  settings.imageProvider.enabled = false;
  expect(imageTargetServiceConfigured(pose, settings, keyStatus, false)).toBe(false);
});

it('does not label a real novel as a built-in demo just because its title includes 演示', () => {
  const project = plannedProject();
  project.name = '包含演示情节的真实小说';
  expect(isDemoProject(project)).toBe(false);
  expect(isDemoProject({ ...project, id: 'demo-original' })).toBe(true);
});
