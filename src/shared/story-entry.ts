import type { LiveProgress } from './live-reader-api';
import type { Character, Project, Scene } from './schema';
import { readingPosition, sameBook } from './reading-progress';

function manualDisagreement(a: Character | Scene, b: Character | Scene) {
  if (a.artDraft?.trim() && b.artDraft?.trim() && a.artDraft !== b.artDraft) return true;
  if (a.promptVersion === b.promptVersion && a.prompt !== b.prompt &&
      (a.promptStatus === 'edited' || b.promptStatus === 'edited')) return true;
  const left = 'basePortrait' in a ? a.basePortrait : a.image;
  const right = 'basePortrait' in b ? b.basePortrait : b.image;
  return left?.meta?.approvalMode === 'manual' && right?.meta?.approvalMode === 'manual' &&
    left.dataUrl !== right.dataUrl;
}

// Only competing edits need a decision. Background generation and newer
// bookmarks are normal results of closing a reading session.
export function storyConflict(saved: Project, latest: Project) {
  const rows = new Map([...latest.characters, ...latest.scenes].map(row => [row.id, row]));
  return [...saved.characters, ...saved.scenes].some(row => {
    const other = rows.get(row.id);
    return other && manualDisagreement(row, other);
  });
}

export function storyVersion(saved: Project, latest: Project | null, preferFile = false) {
  if (!latest || !sameBook(saved, latest)) return saved;
  const assets = preferFile ? saved : latest;
  const time = (p: Project) => Date.parse(p.readingProgress.timestamp ?? '') || 0;
  const current = time(latest) >= time(saved) ? latest : saved;
  return assets === current ? assets : { ...assets, readingProgress: current.readingProgress };
}

// IPC clones the entire project even for a local bookmark. Compare JSON data
// without serializing large books (or embedded artwork) into temporary strings.
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(k => Object.hasOwn(right, k) && sameData(left[k], right[k]));
}

export function hasStoryEdits(saved: Project, current: Project) {
  if (saved === current) return false;
  const { readingProgress: _a, updatedAt: _b, ...before } = saved;
  const { readingProgress: _c, updatedAt: _d, ...after } = current;
  return !sameData(before, after);
}

// Keep the recovery snapshot and the renderer bookmark on the same page.
export function displayedStoryPage(book: Project, index: number,
    page: Pick<LiveProgress, 'sourceStart' | 'sourceEnd' | 'furthestSourceStart' | 'finished' | 'displayed' | 'kind'>): Project {
  const readingProgress = readingPosition(book, index, page.sourceStart, page.furthestSourceStart,
    page.finished, undefined, page.sourceEnd, page.displayed);
  if (page.kind === 'load' && !page.finished) delete readingProgress.finished;
  return { ...book, readingProgress };
}
