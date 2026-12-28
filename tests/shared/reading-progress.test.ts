import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { summarizeBook } from '../../src/shared/bookshelf';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { readingPosition, samePosition, sourceOffset } from '../../src/shared/reading-progress';
import { renpySourceReadingEnds } from '../../src/shared/reading-pages';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { chooseRecoveryCandidate } from '../../src/renderer/live-reader';

it('tracks positions across all 78 pages of a 7000-character single paragraph and remembers completion after rewind', () => {
  const book = createProject('雨点沿着窗框往下淌。'.repeat(700), '独段');
  const { units } = createLiveStory(book);
  expect(units).toHaveLength(78);
  expect(renpySourceReadingEnds(book.novel.fullText)).toEqual(units.map(unit => unit.sourceEnd));
  for (const unit of units) {
    const end = unit === units.at(-1);
    book.readingProgress = readingPosition(book, 0, unit.sourceStart, unit.sourceStart, end);
    expect(sourceOffset(book)).toBe(unit.sourceStart);
    expect(summarizeBook(book).progress === 100).toBe(end);
  }
  book.readingProgress = readingPosition(book, 0, 0);
  const restored = validateProject(JSON.parse(JSON.stringify(book)));
  expect(sourceOffset(restored)).toBe(0);
  expect(summarizeBook(restored).progress).toBe(100);
  expect(restored.readingProgress.furthestSourceStart).toBe(units.at(-1)?.sourceStart);
});

it('ignores changes to timestamps alone and isolates native save identities', () => {
  const project = createProject('一。\n二。', '原书');
  const updated = { ...project, readingProgress: readingPosition(project, 0, 0) };
  expect(samePosition(project, updated)).toBe(true);
  const copy = { ...updated, instanceId: randomUUID() };
  expect(createLiveStory(copy).story.projectId).toBe(copy.instanceId);
  expect(chooseRecoveryCandidate(project, copy, true)).toBeNull();
  expect(chooseRecoveryCandidate(project, updated, false)).toBeNull();
});
