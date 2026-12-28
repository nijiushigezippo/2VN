import type { Project, ReadingMode } from './schema';
import { approveReadingPlan, hasApprovedReadingPlan, getBookPreparationPending, getReadingAssetQueue, needsReadingLookahead } from './reading-flow';

export const modeNames = { instant: '即读模式', continuous: '畅读模式', production: '制作模式', text: '仅原文' };

export function selectMode(project: Project, readingMode: ReadingMode, continuousArt: Project['continuousArt'] = 'nearby'): Project {
  const plan = project.readingPlan;
  // A previous reading approval never grants permission to render the entire book.
  const review = readingMode === 'production' && project.readingMode !== 'production' && plan.status === 'approved';
  return { ...project, readingMode, continuousArt: readingMode === 'continuous' ? continuousArt : undefined,
    readingPlan: { ...plan, status: review ? 'draft' : plan.status,
    approvedAt: review ? null : plan.approvedAt, paused: readingMode === 'text',
    autoContinue: readingMode === 'continuous' || readingMode === 'instant' } };
}

export function wantsMoreText(project: Project) {
  if (project.readingMode === 'production' || project.readingMode === 'text') return false;
  return project.readingMode === 'continuous' || needsReadingLookahead(project);
}

export function wholePlan(project: Project) {
  return project.readingPlan.startIdx === 0 && project.readingPlan.endIdx === project.novel.paragraphs.length &&
    !getBookPreparationPending(project).length;
}

export function productionSummary(project: Project,references=false) {
  if (project.readingMode !== 'production' || !wholePlan(project)) return null;
  try {
    const preview = hasApprovedReadingPlan(project) ? project : approveReadingPlan(project, false);
    const queue = getReadingAssetQueue(preview,undefined,undefined,references);
    const backgrounds = new Set(project.scenes.filter(s => s.type === 'background').map(s => s.id));
    const portraits = queue.filter(t => t.type === 'character').length;
    const scenes = queue.filter(t => t.type === 'scene' && backgrounds.has(t.id)).length;
    return { total: queue.length, portraits, scenes, illustrations: queue.length - portraits - scenes };
  } catch { return null; }
}
