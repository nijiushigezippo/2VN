import type { ScenePromptRetryResult } from './bridge';
import { idToIndex } from './novel-parser';
import { directionIndex, exactSourceQuoteEnd, hasFrameBackgroundEvidence, sceneNarrativeFrame } from './presentation-scene';
import { hasApprovedReadingPlan, readingReviewFingerprint, requiredReadingBackgrounds } from './reading-flow';
import { sceneBackgroundKeyDigest } from './scene-environment';
import type { Project, Scene } from './schema';
import { getReadableSceneImage, getScenePromptBlockReason } from './visual-workflow';

// A gallery-only location may have source evidence but no timeline transition.
// This never makes it a reading background or changes an existing plan slot.
export function galleryBackgroundTask(project: Project, scene: Scene, end = project.readingPlan.endIdx) {
  const plan = project.readingPlan;
  if (scene.recoveredLocation || project.readingMode === 'text' || plan.status !== 'approved' || scene.type !== 'background' ||
      plan.sceneVersions[scene.id] !== undefined || plan.deferredSceneIds?.includes(scene.id) ||
      scene.locationAuthority === 'manual' || scene.image || scene.artDraft !== undefined ||
      scene.backgroundPromptOverride || scene.imageReplacementReviewRequired ||
      scene.promptStatus === 'edited' || scene.promptStatus === 'rejected' ||
      scene.paragraphStartIdx < plan.startIdx || scene.paragraphEndIdx > Math.min(end, plan.endIdx) ||
      getReadableSceneImage(project, scene)) return;
  if (!scene.evidenceRefs.some(ref => {
    const index = idToIndex(ref.paragraphId);
    return index >= scene.paragraphStartIdx && index < scene.paragraphEndIdx &&
      exactSourceQuoteEnd(project, ref) !== null;
  })) return;
  if (!getScenePromptBlockReason(project, scene.id)) {
    const review = project.storyState?.bookPreparation?.visualReviews?.[scene.id];
    if (scene.promptStatus === 'approved' ||
        (review && review === readingReviewFingerprint(project,'environment',scene.id))) return 'image';
  }
  // Do not replace an approved prompt if the underlying data is inconsistent.
  if (scene.promptStatus === 'unreviewed') return 'prompt';
}

// Deferred slots have no approved version yet. Restrict the repair to established
// backgrounds and director-selected inserts, never a user draft or a rejected image.
export function sceneRepairs(project: Project, failed = false): Scene[] {
  const plan = project.readingPlan;
  if (project.readingMode === 'text' || !plan.deferredSceneIds?.length || !hasApprovedReadingPlan(project)) return [];
  const deferred = new Set(plan.deferredSceneIds);
  const backgrounds = new Set(requiredReadingBackgrounds(project, plan.startIdx, plan.endIdx));
  const directed=directionIndex(project)?.ids;
  return project.scenes.filter(scene => {
    if (((scene.recoveredLocation || scene.settingReview) && !directed?.has(scene.id)) || !deferred.has(scene.id) || !!scene.promptRepairFailed !== failed || scene.image || scene.artDraft !== undefined ||
        scene.backgroundPromptOverride || scene.imageReplacementReviewRequired ||
        scene.promptStatus === 'edited' || scene.promptStatus === 'rejected' ||
        scene.paragraphStartIdx >= plan.endIdx || scene.paragraphEndIdx <= plan.startIdx) return false;
    const frame = sceneNarrativeFrame(project, scene);
    if (frame === 'mentioned') return false;
    if (scene.type === 'illustration') {
      if (!scene.closeup) return false;
    } else if (!backgrounds.has(scene) || (frame !== 'current' && !hasFrameBackgroundEvidence(project, scene))) return false;
    return scene.evidenceRefs.some(ref => {
      const i = idToIndex(ref.paragraphId);
      return i >= scene.paragraphStartIdx && i < Math.min(plan.endIdx, scene.paragraphEndIdx) &&
        exactSourceQuoteEnd(project, ref) !== null;
    });
  });
}

export function requeueScenes(project: Project): Project {
  const retry = new Set(sceneRepairs(project, true));
  if (!retry.size) return project;
  return { ...project, scenes: project.scenes.map(s => retry.has(s) ? { ...s, promptRepairFailed: undefined } : s) };
}

export function applySceneRepair(project: Project, result: ScenePromptRetryResult): Project {
  const { scene: draft } = result;
  const id = draft.id;
  const current = sceneRepairs(project).find(s => s.id === id);
  if (!current || current.type !== draft.type) throw new Error('场景或阅读计划已变更。');
  if (result.repairFailed) return { ...project, scenes: project.scenes.map(s =>
    s === current ? { ...s, promptRepairFailed: true as const,
      ...(s.closeupBeat && {closeupBeat:{...s.closeupBeat,issue:result.scene.closeupBeat?.issue}}) } : s) };
  const next = applyReviewedPrompt(project, current, result);
  const scene = next.scenes.find(s => s.id === id)!;
  const background = scene.type === 'background';
  // Update only this slot. Reapproving the entire plan could adopt unrelated edits.
  const plan = project.readingPlan;
  const deferred = plan.deferredSceneIds?.filter(item => item !== id);
  next.readingPlan = { ...plan, deferredSceneIds: deferred?.length ? deferred : undefined,
    ...(background ? {
      sceneVersions: { ...plan.sceneVersions, [id]: scene.promptVersion },
      sceneKeys: { ...plan.sceneKeys, [id]: sceneBackgroundKeyDigest(scene) }
    } : { closeupVersions: { ...plan.closeupVersions, [id]: scene.promptVersion } }) };
  if (!hasApprovedReadingPlan(next)) throw new Error('修复后的画面与当前阅读计划不一致。');
  return next;
}

export function applyGalleryPrompt(project: Project, current: Scene, result: ScenePromptRetryResult) {
  if (!project.scenes.includes(current) || !hasApprovedReadingPlan(project) ||
      galleryBackgroundTask(project,current) !== 'prompt') throw new Error('待补图的场景已变化。');
  if (result.repairFailed) throw new Error('背景提示词未通过原文核对，已跳过本次作画。');
  return applyReviewedPrompt(project,current,result);
}

export function applyReviewedPrompt(project: Project, current: Scene, result: ScenePromptRetryResult): Project {
  const { id } = current;
  const draft = result.scene;
  if (draft.id !== id || draft.type !== current.type || !result.sourceReviewed || draft.promptVersion !== current.promptVersion + 1)
    throw new Error('缺少当前版本的原文核对结果。');
  const background = current.type === 'background';
  const scene: Scene = { ...current,
    ...(current.closeupBeat ? {closeupBeat:{...current.closeupBeat,reviewed:true,issue:undefined}} : {}),
    cgCast: current.cgCastManual ? current.cgCast : draft.cgCast,
    compositionHint: draft.compositionHint ?? current.compositionHint, prompt: draft.prompt, promptStatus: 'approved', promptVersion: draft.promptVersion,
    promptRepairFailed: undefined, ...(background ? { environment: draft.environment } : {}) };
  const next = { ...project, scenes: project.scenes.map(s => s === current ? scene : s) };
  const reason = getScenePromptBlockReason(next, id);
  if (reason) throw new Error(reason);
  if (background) {
    const review = readingReviewFingerprint(next, 'environment', id);
    if (!review || result.environmentReview !== review) throw new Error('场景与已核对的背景提示词不一致。');
    const book = next.storyState?.bookPreparation;
    if (book && next.storyState) next.storyState = { ...next.storyState, bookPreparation: {
      ...book, visualReviews: { ...book.visualReviews, [id]: review }
    } };
  }
  return next;
}
