import { idToIndex } from './novel-parser';
import { exactSourceQuoteEnd, narrativeFrameExit, sourceNarrativeCue } from './presentation-scene';
import type { Project, VisualShot, VisualShotProposal } from './schema';

function groundedShot(project: Project, proposal: VisualShotProposal): VisualShot | null {
  const start = exactSourceQuoteEnd(project, proposal.start);
  const end = exactSourceQuoteEnd(project, proposal.end);
  const evidence = proposal.evidence.map(ref => exactSourceQuoteEnd(project, ref));
  if (start === null || end === null || evidence.some(offset => offset === null)) return null;
  const entry = Math.max(start, ...evidence.map(offset => offset!));
  if (entry >= end) return null;
  const visibleQuotes = [proposal.start, ...proposal.evidence].map(ref => ref.quote);
  if (proposal.kind === 'object_focus' && (!proposal.focus || !visibleQuotes.some(quote => quote.includes(proposal.focus!)))) return null;
  if (proposal.kind === 'character_focus') {
    const character = project.characters.find(item => item.id === proposal.characterId);
    if (!character || ![character.name, ...character.aliases].some(name =>
      name && visibleQuotes.some(quote => quote.includes(name)))) return null;
  }
  const explicitFrames = visibleQuotes.map(quote => sourceNarrativeCue(quote)?.frame).filter(Boolean);
  const entryParagraph = project.novel.paragraphs[idToIndex(proposal.start.paragraphId)];
  const entryCue = sourceNarrativeCue(entryParagraph.text);
  if (proposal.narrativeLayer !== 'current') {
    if (!explicitFrames.includes(proposal.narrativeLayer)) return null;
  } else if (entryCue && entryCue.index < start - entryParagraph.start &&
      proposal.kind !== 'keep_current_shot' && proposal.kind !== 'atmosphere') {
    return null;
  }
  if (proposal.sceneId && !project.scenes.some(scene => scene.id === proposal.sceneId)) return null;
  return { ...proposal, sourceStartOffset: entry, sourceEndOffset: end,
    id: `shot-${entry}-${end}-${proposal.narrativeLayer}-${proposal.kind}` };
}

function withoutOverlap(shots: VisualShot[]): VisualShot[] {
  const timeline: VisualShot[] = [];
  for (const shot of shots.sort((a, b) => a.sourceStartOffset - b.sourceStartOffset ||
      a.sourceEndOffset - b.sourceEndOffset || a.id.localeCompare(b.id))) {
    if ((timeline.at(-1)?.sourceEndOffset ?? 0) <= shot.sourceStartOffset) timeline.push(shot);
  }
  return timeline;
}

export function compileVisualShots(project: Project, proposals: readonly VisualShotProposal[],
  chunkStart: number, chunkEnd: number): VisualShot[] {
  const inChunk = (id: string) => {
    const index = idToIndex(id);
    return index >= chunkStart && index < chunkEnd;
  };
  return withoutOverlap(proposals.flatMap(proposal => {
    if (![proposal.start, proposal.end, ...proposal.evidence].every(ref => inChunk(ref.paragraphId))) return [];
    const shot = groundedShot(project, proposal);
    return shot ? [shot] : [];
  }));
}

const timelines = new WeakMap<Project, VisualShot[]>();

export function visualShotPosition(project: Project, offset: number): {
  active: VisualShot | null; previous: VisualShot | null; expiredFocus: VisualShot | null
} {
  let shots = timelines.get(project);
  if (!shots) {
    shots = withoutOverlap((project.visualShots ?? []).flatMap(record => {
      const shot = groundedShot(project, record);
      if (!shot || shot.id !== record.id || shot.sourceStartOffset !== record.sourceStartOffset ||
          shot.sourceEndOffset !== record.sourceEndOffset) return [];
      if (shot.narrativeLayer === 'current' || shot.narrativeLayer === 'mentioned') return [shot];
      const exit = narrativeFrameExit(project, idToIndex(shot.start.paragraphId), idToIndex(shot.end.paragraphId), shot.sourceStartOffset);
      return [exit !== null && exit < shot.sourceEndOffset ? { ...shot, sourceEndOffset: exit } : shot];
    }));
    timelines.set(project, shots);
  }
  let left = 0;
  let right = shots.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (shots[mid].sourceStartOffset <= offset) left = mid + 1;
    else right = mid;
  }
  const latest = shots[left - 1];
  const active = latest && offset < latest.sourceEndOffset ? latest : null;
  const previous = shots[active ? left - 2 : left - 1] ?? null;
  let expiredFocus: VisualShot | null = null;
  for (let i = active ? left - 2 : left - 1; i >= 0; i--) {
    if (shots[i].kind === 'object_focus' && shots[i].narrativeLayer === 'current') {
      expiredFocus = shots[i];
      break;
    }
  }
  return { active, previous, expiredFocus };
}
