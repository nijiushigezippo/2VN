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

export function storyAt(book: Project, index: number, restart = false): Project {
  const p = book.novel.paragraphs[index];
  if (!p) return book;
  const readingProgress = readingPosition(book, index, p.start);
  if (restart) delete readingProgress.finished;
  return { ...book, readingProgress };
}
