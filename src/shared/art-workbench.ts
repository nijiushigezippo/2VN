import type { ImageGenerateResult } from './bridge';
import type { ImageTarget, Project, VisualAsset } from './schema';
import { characterPortraitDescription } from './reading-quality';
import { sceneBackgroundKeyDigest } from './scene-environment';
import {
  applyGeneratedAsset, approveCharacterDesign, confirmCharacterAsset, confirmSceneAsset,
  createGeneratedAsset, getGenerationBlockReason, getReadableSceneImage, updateCharacterDesign
} from './visual-workflow';

export function artRecord(project: Project, target: ImageTarget) {
  const row = target.type === 'character' ? project.characters.find(c => c.id === target.id)
    : project.scenes.find(s => s.id === target.id);
  if (!row) throw new Error('角色或场景已经变化，请重新选择。');
  return row;
}

export function artPrompt(row: ReturnType<typeof artRecord>) {
  return 'visualDesign' in row ? characterPortraitDescription(row.visualDesign) : row.prompt;
}

export function artImage(row: ReturnType<typeof artRecord>) {
  return 'visualDesign' in row ? row.basePortrait : row.image;
}

export function artHistory(row: ReturnType<typeof artRecord>): VisualAsset[] {
  return 'visualDesign' in row ? row.assetArchive.filter(a => a.kind === 'base').map(a => a.asset) : row.imageArchive;
}

// A saved draft must not revoke the currently displayed picture or give the scheduler permission to spend.
export function saveArtDraft(project: Project, target: ImageTarget, text: string): Project {
  const row = artRecord(project, target);
  const artDraft = text.trim() === artPrompt(row) ? undefined : text.trim();
  if (artDraft === '') throw new Error('提示词不能为空。');
  return target.type === 'character'
    ? { ...project, characters: project.characters.map(c => c.id === target.id ? { ...c, artDraft } : c) }
    : { ...project, scenes: project.scenes.map(s => s.id === target.id ? { ...s, artDraft } : s) };
}

// Private projection, committed only when the user adopts a result.
export function prepareArt(project: Project, target: ImageTarget, prompt: string): Project {
  const row = artRecord(project, target);
  const value = prompt.trim();
  if (!value) throw new Error('请先填写提示词。');
  if (project.visualStyle.status !== 'approved') throw new Error('请先确认全书风格或阅读计划。');
  const changed = value !== artPrompt(row);
  let next: Project;
  if ('visualDesign' in row) {
    const draft = changed ? updateCharacterDesign(project, row.id, { portraitPrompt: value }) : project;
    next = approveCharacterDesign(draft, row.id);
    next = { ...next, characters: next.characters.map(c => c.id !== row.id ? c : { ...c, artDraft: undefined }) };
  } else {
    next = { ...project, scenes: project.scenes.map(s => s.id !== row.id ? s : {
      ...s, artDraft: undefined, promptStatus: 'approved',
      ...(changed ? { prompt: value, backgroundPromptOverride: true, promptVersion: s.promptVersion + 1 } : {})
    }) };
  }
  const problem = getGenerationBlockReason(next, target);
  if (problem) throw new Error(problem);
  return next;
}

export interface ArtProposal {
  original: ReturnType<typeof artRecord>;
  prompt: string;
  result: ImageGenerateResult;
}

function approveReplacement(project: Project, target: ImageTarget) {
  const plan = project.readingPlan;
  if (target.type === 'character') {
    const next = confirmCharacterAsset(project, target.id, 'base');
    const character = next.characters.find(c => c.id === target.id)!;
    character.basePortrait!.meta!.approvalMode = 'manual';
    character.readingPose = 'base';
    if (plan.designVersions[target.id] !== undefined) next.readingPlan = { ...plan,
      designVersions: { ...plan.designVersions, [target.id]: character.visualDesign.version } };
    return next;
  }
  const next = confirmSceneAsset(project, target.id);
  const scene = next.scenes.find(s => s.id === target.id)!;
  if (getReadableSceneImage(next, scene) !== scene.image)
    throw new Error('图片与场景当前版本不匹配，已保留原图。');
  scene.image!.meta!.approvalMode = 'manual';
  if (plan.sceneVersions[target.id] !== undefined) next.readingPlan = { ...plan,
    sceneVersions: { ...plan.sceneVersions, [target.id]: scene.promptVersion },
    sceneKeys: { ...plan.sceneKeys, [target.id]: sceneBackgroundKeyDigest(scene) } };
  if (plan.closeupVersions?.[target.id] !== undefined) next.readingPlan = { ...next.readingPlan,
    closeupVersions: { ...plan.closeupVersions, [target.id]: scene.promptVersion } };
  return next;
}

function rememberCurrent(project: Project, target: ImageTarget) {
  const row = artRecord(project, target);
  const image = artImage(row);
  if (!image?.meta || image.meta.sourcePrompt !== undefined) return project;
  const meta = image.meta;
  if ('visualDesign' in row ? meta.designVersion !== row.visualDesign.version :
      (meta.sceneKey ? meta.sceneKey !== sceneBackgroundKeyDigest(row) : meta.promptVersion !== row.promptVersion)) return project;
  const annotated = { ...image, meta: { ...meta, sourcePrompt: artPrompt(row),
    ...('visualDesign' in row ? {} : { sourceOverride: !!row.backgroundPromptOverride }) } };
  return 'visualDesign' in row
    ? { ...project, characters: project.characters.map(c => c === row ? { ...c, basePortrait: annotated } : c) }
    : { ...project, scenes: project.scenes.map(s => s === row ? { ...s, image: annotated } : s) };
}

export function adoptArt(project: Project, target: ImageTarget, proposal: ArtProposal): Project {
  if (artRecord(project, target) !== proposal.original) throw new Error('原图或描述已更新，请重新比较。');
  const next = prepareArt(rememberCurrent(project, target), target, proposal.prompt);
  return approveReplacement(applyGeneratedAsset(next, target, proposal.result), target);
}

export function restoreArt(project: Project, target: ImageTarget, asset: VisualAsset): Project {
  const row = artRecord(project, target);
  if (!artHistory(row).includes(asset)) throw new Error('历史版本已变化，请重新打开。');
  if (asset.meta && (asset.meta.styleVersion !== project.visualStyle.version || asset.meta.status === 'rejected'))
    throw new Error('此版本已被拒绝或不属于当前风格，可查看图片及原提示词。');
  const prompt = asset.meta?.sourcePrompt ?? artPrompt(row);
  const next = prepareArt(rememberCurrent(project, target), target, prompt);
  if (target.type === 'scene') {
    next.scenes = next.scenes.map(scene => {
      if (scene.id !== target.id) return scene;
      if (asset.meta?.sceneKey && asset.meta.sceneKey !== sceneBackgroundKeyDigest(scene))
        throw new Error('场景环境已改变，无法直接恢复。请按原提示词重新生成。');
      const imageArchive = scene.imageArchive.filter(item => item !== asset);
      if (scene.image) imageArchive.unshift(scene.image);
      const image = asset.meta?.sceneKey ? { ...asset, meta: { ...asset.meta, promptVersion: scene.promptVersion } } : asset;
      return { ...scene, image, imageArchive,
        backgroundPromptOverride: asset.meta?.sourceOverride ?? scene.backgroundPromptOverride };
    });
  } else {
    const character = next.characters.find(c => c.id === target.id)!;
    const fresh = createGeneratedAsset(next, target, asset.dataUrl, asset.meta?.prompt ?? '');
    character.assetArchive = character.assetArchive.filter(entry => !(entry.kind === 'base' &&
      entry.asset.dataUrl === asset.dataUrl && entry.asset.meta?.id === asset.meta?.id));
    if (character.basePortrait) character.assetArchive.unshift({ kind: 'base', slot: null, asset: character.basePortrait });
    character.basePortrait = { ...asset, meta: { ...asset.meta, ...fresh.meta!, createdAt: asset.meta?.createdAt ?? fresh.meta!.createdAt } };
  }
  return approveReplacement(next, target);
}
