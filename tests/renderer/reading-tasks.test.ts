import { expect, it } from 'vitest';
import { nextReadingImage, readingTaskStatus } from '../../src/renderer/reading-tasks';
import { createProject } from '../../src/shared/project-utils';
import type { Project } from '../../src/shared/schema';
import type { ScheduledArt } from '../../src/shared/reading-flow';
import { selectMode } from '../../src/shared/reading-mode';

const book = selectMode(createProject('原文。\n'.repeat(100), '测试'), 'continuous', 'all');
book.readingPlan.endIdx = 50;
const manual = { type: 'scene', id: 'redraw', kind: 'base' } as const;
const queue: ScheduledArt[] = (['current', 'nearby', 'ahead', 'backlog'] as const)
  .map(zone => ({ zone, target: { type: 'scene', id: zone } }));
function choose(p: Project, offset: number, due = false, attempted = false, redraw = false) {
  return nextReadingImage(p, queue.slice(offset), due, attempted, redraw ? ['key',manual] : undefined,
    () => true, () => false)?.target.id;
}

it('services the page and upcoming images before manual requests, then future art and gaps', () => {
  expect(choose(book, 0, false, false, true)).toBe('current');
  expect(choose(book, 1, false, false, true)).toBe('nearby');
  expect(choose(book, 2, false, false, true)).toBe('redraw');
  expect(choose(book, 2)).toBe('ahead');
  expect(choose(book, 3)).toBe('backlog');
  expect(nextReadingImage(book, queue, false, false, undefined,
    item => item.id !== 'current', () => false)?.target.id).toBe('nearby');
});

it('yields to text between images and on jumping beyond the approved range', () => {
  expect(choose(book, 1, true, true)).toBeUndefined();
  expect(choose(book, 0, true, true)).toBe('current');
  expect(choose({ ...book, readingProgress: { paragraphIdx: 70, timestamp: null } }, 0, true)).toBeUndefined();
  expect(choose(book, 1, false, true)).toBe('nearby');
});

it('reports waiting, disabled, paused, error, or complete without conflating them', () => {
  const state = { approved:true, paused:false, preparing:false, analysisError:false, generating:false,
    failed:0, queued:0, imageConfigured:true, textConfigured:true };
  const full = { ...book, readingPlan: { ...book.readingPlan, endIdx: book.novel.paragraphs.length } };
  expect(readingTaskStatus(book, state)).toContain('等待后续文本');
  expect(readingTaskStatus({ ...full, continuousArt:undefined }, state)).toContain('等待翻页');
  expect(readingTaskStatus(full, state)).toContain('全书合格画面已准备完成');
  expect(readingTaskStatus(full, { ...state, paused:true })).toContain('已暂停');
  expect(readingTaskStatus(full, { ...state, failed:1 })).toContain('等待重试');
  expect(readingTaskStatus(full, { ...state, imageConfigured:false, queued:1 })).toContain('配置图片服务');
  expect(readingTaskStatus(full, { ...state, generating:true, zone:'ahead' })).toContain('提前生成');
});
