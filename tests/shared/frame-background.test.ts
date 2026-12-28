import { expect, it } from 'vitest';
import { createProject } from '../../src/shared/project-utils';
import { SceneSchema } from '../../src/shared/schema';
import { narrativeFrameRegion } from '../../src/shared/presentation-scene';
import { requiredReadingBackgrounds } from '../../src/shared/reading-flow';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';

it('ignores incidental time descriptions and switches on source offsets', () => {
  const project = createProject([
    '她站在书房。这座楼是50年前建的。', '他讲起50年前的旧事。',
    '她等了一会。她梦见自己走进花园。', '她醒了，仍然站在书房。'
  ].join('\n'), '叙事边界');
  project.scenes = [
    SceneSchema.parse({ id: 'scene-1', location: '书房', narrativeFrame: 'current',
      paragraphStartIdx: 0, paragraphEndIdx: 4, evidenceRefs: [{ paragraphId: 'p-0', quote: '她站在书房。' }] }),
    SceneSchema.parse({ id: 'scene-2', location: '花园', narrativeFrame: 'dream',
      paragraphStartIdx: 2, paragraphEndIdx: 4, evidenceRefs: [{ paragraphId: 'p-2', quote: '走进花园' }] })
  ];
  expect(narrativeFrameRegion(project, 0)).toBeNull();
  expect(narrativeFrameRegion(project, 1)).toBeNull();
  const [entry, exit] = project.novel.paragraphs.slice(2);
  expect(resolveVisualPresentation(project, 2, entry.start).insertFrame).toBeNull();
  expect(resolveVisualPresentation(project, 2, entry.end).insertFrame).toBe('dream');
  expect(resolveVisualPresentation(project, 3, exit.end).insertFrame).toBeNull();
  expect(resolveVisualPresentation(project, 3, exit.end).background.scope.scene?.id).toBe('scene-1');
});

it.each(['回到现在。', '如今，他仍在街上。', '现实中，她抬头。'])('ends a flashback at %s', text => {
  const project = createProject(['50年前，街口。', '众人望向山坡。', text].join('\n'), '回忆出口');
  expect(narrativeFrameRegion(project, 1)).toBe('flashback');
  expect(narrativeFrameRegion(project, 2)).toBeNull();
});

it('uses a source-grounded flashback background only inside its frame range', () => {
  const project = createProject('现在。\n50年前。\n土丘。\n回到现在。', '帧背景');
  project.scenes = [
    SceneSchema.parse({
      id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 4, location: '房间',
      narrativeFrame: 'current', evidenceRefs: [{ paragraphId: 'p-0', quote: '现在。' }]
    }),
    SceneSchema.parse({
      id: 'scene-2', paragraphStartIdx: 1, paragraphEndIdx: 3, location: '土丘',
      narrativeFrame: 'flashback', evidenceRefs: [{ paragraphId: 'p-2', quote: '土丘。' }]
    })
  ];
  expect(narrativeFrameRegion(project, 0)).toBeNull();
  expect(narrativeFrameRegion(project, 2)).toBe('flashback');

  const during = resolveVisualPresentation(project, 2, project.novel.paragraphs[2].end);
  expect(during.background.scope.scene?.id).toBe('scene-2');
  expect(during.insertFrame).toBe('flashback');
  expect(during.trace.narrativeLayer).toBe('flashback');

  const after = resolveVisualPresentation(project, 3, project.novel.paragraphs[3].end);
  expect(after.background.scope.scene?.id).toBe('scene-1');
  expect(after.insertFrame).toBeNull();

  expect(requiredReadingBackgrounds(project, 0, 4).map(scene => scene.id))
    .toEqual(['scene-1', 'scene-2']);
});

it('recognizes a year marker as a flashback region even without a shot', () => {
  const project = createProject('现在。\n50年前，长沙镖子岭。\n四个土夫子蹲在土丘上。', '年代表述');
  project.scenes = [SceneSchema.parse({
    id: 'scene-1', paragraphStartIdx: 1, paragraphEndIdx: 3, location: '土丘',
    narrativeFrame: 'flashback', evidenceRefs: [{ paragraphId: 'p-2', quote: '土丘' }]
  })];
  expect(narrativeFrameRegion(project, 2)).toBe('flashback');
  const direction = resolveVisualPresentation(project, 2, project.novel.paragraphs[2].end);
  expect(direction.background.scope.scene?.id).toBe('scene-1');
  expect(direction.insertFrame).toBe('flashback');
});
