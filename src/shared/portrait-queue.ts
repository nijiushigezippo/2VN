import type { CharacterPromptRetryResult } from './bridge';
import { portraitDemand, portraitPriorities } from './portrait-demand';
import { idToIndex } from './novel-parser';
import { exactSourceQuoteEnd } from './presentation-scene';
import { applyCharacterPromptRetry, approveReadingCharacter, hasApprovedReadingPlan,
  readingCharacterProblem, readingReviewFingerprint, selectReadingCharacters } from './reading-flow';
import type { Character, Project } from './schema';

function untouched(c: Character) {
  return !c.basePortrait && c.artDraft === undefined && !c.prompt.trim() && c.visualDesign.status === 'unreviewed';
}

// Only retry known failed drafts in the active plan. Never send the text of a role
// that is merely mentioned, a user edit, or a role from an unprepared chapter.
export function portraitRepairs(project: Project, exhausted = false) {
  const plan = project.readingPlan;
  const eligible = (c: Character) => untouched(c) && c.visualDesign.pendingPortraitReview &&
    (exhausted ? c.visualDesign.portraitRepair === 'exhausted' : !c.visualDesign.portraitRepair);
  if (project.readingMode === 'text' || plan.status !== 'approved' || !project.characters.some(eligible) ||
      !hasApprovedReadingPlan(project)) return [];
  const present = new Set(project.storyState?.identities.filter(i => (i.presence === 'present' || i.presence === 'mentioned') &&
    idToIndex(i.evidence.paragraphId) < plan.endIdx && exactSourceQuoteEnd(project, i.evidence) !== null)
    .map(i => i.characterId));
  const demand = portraitDemand(project, plan.startIdx, plan.endIdx);
  const scores=portraitPriorities(demand,project.readingProgress.paragraphIdx);
  return selectReadingCharacters(project, plan.startIdx, plan.endIdx).filter(c =>
    !c.readingRole?.photo && eligible(c) && present.has(c.id) && demand.get(c.id)?.pages.length).sort((a,b)=>scores.get(b.id)!-scores.get(a.id)!);
}

export function applyPortraitRepair(project: Project, result: CharacterPromptRetryResult) {
  const id = result.proposal.characterId;
  if (!portraitRepairs(project).some(c => c.id === id)) throw new Error('角色或阅读计划已变更。');
  const verified = result.sourceReviewed && !result.proposal.design.pendingPortraitReview;
  if (!verified && !result.proposal.design.pendingPortraitReview) throw new Error('修复稿缺少原文核对结果。');
  const next = applyCharacterPromptRetry(project, {
    ...result,
    proposal: { ...result.proposal, design: { ...result.proposal.design,
      portraitRepair: verified ? 'verified' : 'exhausted' } }
  });
  return verified ? approveReadingCharacter(next, id) : next;
}

// V0.10.3 left verified replacements outside the original plan. Older single-role
// repairs had no marker, so require both a design failure and a matching source review.
export function enrollVerifiedPortraits(project: Project): Project {
  const plan = project.readingPlan;
  if (project.readingMode === 'text' || plan.paused || plan.status !== 'approved' ||
      !project.characters.some(c => c.visualDesign.portraitPrompt && untouched(c) && !c.visualDesign.pendingPortraitReview) ||
      !hasApprovedReadingPlan(project)) return project;
  const book = project.storyState?.bookPreparation;
  const failures = new Set(project.storyState?.windows.flatMap(w => w.reports.filter(r =>
    r.stage === 'design' && r.status === 'failed' && r.failure === 'format').map(r => r.targetId)));
  const ready = selectReadingCharacters(project, plan.startIdx, plan.endIdx).filter(c => {
    if (!untouched(c) || c.visualDesign.pendingPortraitReview || c.visualDesign.portraitRepair === 'exhausted') return false;
    const verified = c.visualDesign.portraitRepair === 'verified';
    if (!verified && !failures.has(c.id)) return false;
    const fingerprint = readingReviewFingerprint(project, 'design', c.id);
    return !!fingerprint && (book?.visualReviews?.[c.id] === fingerprint || (verified && !book?.sourceChecks)) &&
      !readingCharacterProblem(project, c, plan.startIdx, plan.endIdx);
  });
  return ready.reduce((next, c) => approveReadingCharacter(next, c.id), project);
}

export function requeuePortraits(project: Project) {
  const retry = new Set(portraitRepairs(project, true));
  if (!retry.size) return project;
  return { ...project, characters: project.characters.map(c => retry.has(c)
    ? { ...c, visualDesign: { ...c.visualDesign, portraitRepair: undefined } } : c) };
}
