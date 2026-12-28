import { expect, it } from 'vitest';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { createRenpyStory } from '../../src/main/renpy/story';
import { applyAssetVisualFactsReview } from '../../src/shared/background-presentation';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { getReadingAssetQueue } from '../../src/shared/reading-flow';
import { SceneSchema, VisualShotProposalSchema, type Project } from '../../src/shared/schema';
import { compileVisualShots } from '../../src/shared/visual-shot';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { PNG_A, PNG_B } from '../helpers/visual-fixture';

function scene(project: Project, id: string, start: number, end: number, location: string, extra = {}) {
  const evidence = { paragraphId: `p-${start}`, quote: project.novel.paragraphs[start].text };
  return SceneSchema.parse({
    id, paragraphStartIdx: start, paragraphEndIdx: end, location, promptStatus: 'approved',
    evidenceRefs: [evidence], image: {
      dataUrl: id === 'scene-0' ? PNG_A : PNG_B,
      meta: { id: `asset-${id}`, kind: 'background', status: 'approved', styleVersion: 0,
        designVersion: 0, promptVersion: 0, createdAt: '', prompt: '' }
    },
    ...extra
  });
}

const ref = (index: number, quote: string) => ({ paragraphId: `p-${index}`, quote });
const at = (project: Project, index: number) => resolveVisualPresentation(project, index, project.novel.paragraphs[index].start);

it.each(['flashback', 'dream'] as const)('uses only source-grounded automatic closeups within a %s, including older projects', frame => {
  const project = createProject([frame === 'dream' ? '她梦见自己踏入走廊。' : '她回想起自己踏入走廊。',
    '桌上有一把钥匙。', '走廊尽头亮起灯光。'].join('\n'), '自动特写');
  project.visualStyle.status = 'approved';
  const cg = scene(project, 'scene-2', 1, 2, '', { type: 'illustration', closeup: true,
    cgPresentation: 'closeup', narrativeFrame: 'current' });
  project.scenes = [scene(project, 'scene-1', 0, 3, '走廊', { narrativeFrame: frame }), cg];
  expect(at(project, 1).insertFrame).toBe(frame);
  expect(at(project, 1).cg.map(item => item.scene.id)).toEqual(['scene-2']);
  expect(at(project, 2).cg).toEqual([]);
  expect(at(project, 1).cg).toHaveLength(1);
  cg.narrativeFrame = frame;
  expect(at(project, 1).cg).toHaveLength(1);
  cg.narrativeFrame = frame === 'dream' ? 'flashback' : 'dream';
  expect(at(project, 1).cg).toEqual([]);
  cg.narrativeFrame = 'current';
  cg.evidenceRefs = [ref(1, '并不存在的引文')];
  expect(at(project, 1).cg).toEqual([]);
});

it('shows checked existing art as soon as its material facts are read, and withdraws the focal prop during a legacy report', () => {
  let project = createProject([
    '雪下得很大。', '宿舍楼下摆着一个雪人。', '警方来勘察雪人。', '后来消息传开了。',
    '一个女生反映：她梦见隔壁的走廊。', '她回答：“我记不清。”', '河岸的画面在报纸上。'
  ].join('\n\n'), '原文焦点');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 4, '宿舍楼下', {
    environment: { objects: ['宿舍楼', '积雪', '雪人'] },
    evidenceRefs: [ref(0, '雪下得很大'), ref(1, '宿舍楼下摆着一个雪人'), ref(3, '消息传开了')]
  })];
  expect(at(project, 2).background.candidates).toHaveLength(0);
  project = validateProject(applyAssetVisualFactsReview(project, 'scene-0', 'asset-scene-0', [
    { description: '宿舍楼与雪人', evidenceParagraphIds: ['p-1'], evidenceRefs: [ref(1, '宿舍楼下摆着一个雪人')] }
  ]));
  expect(at(project, 1).background.candidates).toHaveLength(0);
  expect(at(project, 2).background.candidates[0]?.asset.meta?.id).toBe('asset-scene-0');
  expect(at(project, 4)).toMatchObject({ background: { candidates: [], atmosphere: 'neutral' },
    trace: { physicalScene: 'scene-0', narrativeLayer: 'reported', action: 'neutral' } });
  expect(at(project, 5)).toMatchObject({ insertFrame: 'reported', background: { candidates: [] } });
  expect(at(project, 6).trace.narrativeLayer).toBe('current');
  expect(at(project, 2).background.candidates[0]?.asset.meta?.id).toBe('asset-scene-0');
  expect(getReadingAssetQueue(project).filter(target => target.type === 'scene')).toEqual([]);
});

it.each(['flashback', 'dream'] as const)('uses a bounded %s insert, marks it, and restores the physical scene', layer => {
  const cue = layer === 'dream' ? '她梦见自己踏入走廊。' : '她回想起自己踏入走廊。';
  const project = createProject([
    '她坐在书房，听见时钟。', cue, '走廊两旁都是门。', '钟声把她拉回现在。', '书房依然安静。'
  ].join('\n\n'), '插叙');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 5, '书房'),
    scene(project, 'scene-1', 1, 4, '走廊', { narrativeFrame: layer })];
  project.visualShots = compileVisualShots(project, [VisualShotProposalSchema.parse({
    narrativeLayer: layer, kind: 'establishing', sceneId: 'scene-1', start: ref(1, cue), end: ref(3, '拉回现在')
  })], 0, 5);
  expect(project.visualShots).toHaveLength(1);
  expect(at(project, 1).background.candidates[0]?.scene.id).toBe('scene-0');
  expect(at(project, 2)).toMatchObject({ insertFrame: layer,
    background: { candidates: [{ scene: { id: 'scene-1' } }] }, trace: { physicalScene: 'scene-0', action: 'insert' } });
  expect(at(project, 4)).toMatchObject({ insertFrame: null,
    background: { candidates: [{ scene: { id: 'scene-0' } }] }, trace: { action: 'restore' } });
  expect(at(project, 1).insertFrame).toBeNull();
  const story = createRenpyStory(project, 'visual');
  expect(story.events.filter(event => event.type === 'scene_change').map(event => event.shotFrame))
    .toEqual([null, null, layer, null]);
  expect(story.fullText).toBe(project.novel.fullText);
  const units = createLiveStory(project).units;
  expect(units.map(unit => project.novel.fullText.slice(unit.sourceStart, unit.sourceEnd)).join(''))
    .toBe(project.novel.paragraphs.map(paragraph => paragraph.text).join(''));
});

it('compiles stable, non-overlapping shots from anchors and keeps older projects readable', () => {
  const project = createProject('她看见一把钥匙。\n\n她又看了钥匙。\n\n她提到楼下。\n\n她回答：“好。”', '锚点');
  const draft = VisualShotProposalSchema.parse({
    narrativeLayer: 'current', kind: 'object_focus', focus: '钥匙', start: ref(0, '她看见一把钥匙'), end: ref(2, '她提到楼下')
  });
  const proposals = [draft, { ...draft, end: ref(3, '她回答') }, { ...draft, start: ref(0, '书中不存在') }];
  const first = { ...project, visualShots: compileVisualShots(project, proposals, 0, 4) };
  expect(first.visualShots).toHaveLength(1);
  expect(compileVisualShots(project, proposals, 0, 4)).toEqual(first.visualShots);
  expect(validateProject(JSON.parse(JSON.stringify(first))).visualShots).toEqual(first.visualShots);
  expect(validateProject(JSON.parse(JSON.stringify(project))).visualShots).toBeUndefined();
  expect(first.novel.fullText).toBe(project.novel.fullText);
});

it('keeps a grounded frame background after a shot referring to it has ended', () => {
  const project = createProject('50年前，旧渡口。\n旧渡口水声低沉。\n波浪拍着岸边。\n回到现在。', '镜头边界');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-1', 0, 3, '旧渡口', { narrativeFrame: 'flashback' })];
  project.visualShots = compileVisualShots(project, [VisualShotProposalSchema.parse({
    narrativeLayer: 'flashback', kind: 'establishing', sceneId: 'scene-1',
    start: ref(0, '50年前，旧渡口。'), end: ref(1, '水声低沉')
  })], 0, 4);
  expect(project.visualShots).toHaveLength(1);
  expect(at(project, 2).background.candidates[0]?.scene.id).toBe('scene-1');
  expect(resolveVisualPresentation(project, 3, project.novel.paragraphs[3].end).insertFrame).toBeNull();
});

it('marks the pending frame background and waits for its location evidence', () => {
  const project = createProject([
    '她坐在书房里。', '50年前，往事才刚开始。', '过了一阵，他走到旧渡口。',
    '他沿岸往前。', '回到现在。书房里响起了钟声。'
  ].join('\n'), '原文切景');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 5, '书房'),
    scene(project, 'scene-1', 2, 4, '旧渡口', { narrativeFrame: 'flashback' })];

  expect(at(project, 2)).toMatchObject({ insertFrame: 'flashback',
    background: { candidates: [], fallbackLabel: '回忆背景未就绪' } });
  expect(at(project, 3).background.candidates[0]?.scene.id).toBe('scene-1');
  expect(resolveVisualPresentation(project, 4, project.novel.paragraphs[4].end))
    .toMatchObject({ insertFrame: null, background: { candidates: [{ scene: { id: 'scene-0' } }] } });
});

it('retains the last revealed backdrop through an unidentified gap on direct seeks and rollback', () => {
  const project = createProject([
    '50年前，众人在土丘上。', '他们低声交谈。', '　', '独眼老二喊了一声。',
    '他向前摸索。', '他走进盗洞。', '头顶滴下一滴水。', '灯光熄灭，四周一片漆黑。'
  ].join('\n'), '跨缺图段落');
  project.visualStyle.status = 'approved';
  project.scenes = [
    scene(project, 'scene-0', 0, 2, '土丘', { narrativeFrame: 'flashback' }),
    scene(project, 'scene-1', 5, 7, '盗洞', { narrativeFrame: 'flashback' })
  ];
  expect(at(project, 3)).toMatchObject({ displayKey: 'frame:scene-0',
    background: { scope: { scene: null }, candidates: [{ scene: { id: 'scene-0' } }] } });
  expect(at(project, 5).background.candidates[0]?.scene.id).toBe('scene-0');
  expect(at(project, 6).background.candidates[0]?.scene.id).toBe('scene-1');
  expect(at(project, 3).background.candidates[0]?.scene.id).toBe('scene-0');
  expect(at(project, 0).background.candidates).toEqual([]);
  expect(resolveVisualPresentation(project, 7, project.novel.paragraphs[7].end).background)
    .toMatchObject({ intentionalBlank: true, candidates: [] });

  const withdrawn = { ...project, scenes: [{ ...project.scenes[0], image: null }, project.scenes[1]] };
  expect(at(withdrawn, 3).background.candidates).toEqual([]);
});

it('does not keep a previous location after a confirmed transition to a pending background', () => {
  const project = createProject('她在书房。\n桌面很亮。\n她走进车站。\n广播响了。', '新地点');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 2, '书房'),
    scene(project, 'scene-1', 2, 4, '车站', { transitionEvidence: ref(2, '她走进车站'), image: null })];
  expect(at(project, 1).background.candidates[0]?.scene.id).toBe('scene-0');
  expect(at(project, 3).background.candidates).toEqual([]);
  expect(at(project, 1).background.candidates[0]?.scene.id).toBe('scene-0');
});

it('ends a focal object even if the original image remains approved and a keep command follows', () => {
  const project = createProject('她看见一把钥匙。\n\n她端详钥匙。\n\n她放下钥匙。\n\n铃响了。\n\n门外有人。', '退出焦点');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 5, '房间', { environment: { objects: ['钥匙'] } })];
  project.visualShots = compileVisualShots(project, [
    VisualShotProposalSchema.parse({ narrativeLayer: 'current', kind: 'object_focus', focus: '钥匙',
      start: ref(0, '一把钥匙'), end: ref(2, '放下钥匙') }),
    VisualShotProposalSchema.parse({ narrativeLayer: 'current', kind: 'keep_current_shot',
      start: ref(2, '放下钥匙'), end: ref(4, '门外有人') })
  ], 0, 5);
  expect(at(project, 1).background.candidates).toHaveLength(1);
  expect(at(project, 3).background.candidates).toHaveLength(0);
  expect(at(project, 3).trace.candidates[0]).toMatchObject({ result: 'irrelevant', reveal: true, reason: '物件镜头已结束' });
});

it('restores an eligible room after a keep shot carrying a legacy neutral exit', () => {
  const project = createProject('她在书房里等候。\n\n她看了一眼。\n\n屋里依然安静。\n\n钟声响起。', '退出后恢复');
  project.visualStyle.status = 'approved';
  project.scenes = [scene(project, 'scene-0', 0, 4, '书房')];
  project.visualShots = compileVisualShots(project, [VisualShotProposalSchema.parse({
    kind: 'keep_current_shot', narrativeLayer: 'current', start: ref(1, '她看了'), end: ref(1, '眼。'), exitAction: 'neutral'
  })], 0, 4);
  expect(project.visualShots).toHaveLength(1);
  expect(at(project, 2).background.candidates[0]?.scene.id).toBe('scene-0');
  expect(at(project, 3).background.candidates[0]?.scene.id).toBe('scene-0');
});
