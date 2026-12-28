import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { LiveAssetCache } from '../../src/main/renpy/live-assets';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { createRenpyStory } from '../../src/main/renpy/story';
import {
  applyAssetVisualFactsReview, assetRevealDecision, backgroundSceneRelevance, resolveBackgroundPresentation
} from '../../src/shared/background-presentation';
import { createProject } from '../../src/shared/project-utils';
import { exactSourceQuoteEnd, sourceFrameReadingCuts } from '../../src/shared/presentation-scene';
import { compileVisualShots } from '../../src/shared/visual-shot';
import { requiredReadingBackgrounds } from '../../src/shared/reading-flow';
import { ProjectSchema, SceneSchema, VisualShotProposalSchema, type Project } from '../../src/shared/schema';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { PNG_A, PNG_B } from '../helpers/visual-fixture';

const A = 'asset-base-27bac6fd-p0-sb0ab2c3a';
const B = 'asset-base-dad90880-p0-sff5a31ba';

function addBackground(project: Project, id: string, start: number, end: number,
  location: string, assetId: string, evidence: { paragraphId: string; quote: string }[],
  extra: Record<string, unknown> = {}) {
  project.scenes.push(SceneSchema.parse({
    id, paragraphStartIdx: start, paragraphEndIdx: end, location, locationCanonicalName: location,
    locationId: null, promptStatus: 'approved', evidenceRefs: evidence,
    image: {
      dataUrl: assetId === A ? PNG_A : PNG_B,
      meta: { id: assetId, kind: 'background', status: 'approved', styleVersion: 0, designVersion: 0,
        promptVersion: 0, createdAt: '', prompt: '', approvalMode: 'reading-plan' }
    },
    ...extra
  }));
}

function fixture() {
  // Preserve the production scene ranges and approval/reveal state. Use small
  // test PNGs and keep only the source excerpts needed to replay the decisions.
  const project = createProject([
    '开篇。', '下雪了。', '她看到女生宿舍楼下多了一个雪人。', '她通知了校卫队。',
    '警方经过勘察。', '恐慌情绪弥漫校园。',
    '一个女生反映：案发之前的午夜，她听到隔壁宿舍里有动静。后来她做了一个恶梦，梦到有人走进走廊。',
    '中国特案组到来之后，梁教授告诉该女生：你做的不是梦。',
    '女生恐惧的说：啊，我怎么不知道。',
    '梁教授问：你不知道你有梦游的习惯吗？'
  ].join('\n\n'), '背景回归');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 1, 6, '大学女生宿舍楼下', A, [
    { paragraphId: 'p-1', quote: '下雪了' },
    { paragraphId: 'p-2', quote: '女生宿舍楼下' },
    { paragraphId: 'p-3', quote: '校卫队' },
    { paragraphId: 'p-4', quote: '勘察' },
    { paragraphId: 'p-5', quote: '校园' }
  ]);
  addBackground(project, 'scene-1', 6, 10, '未明确地点', B, [
    { paragraphId: 'p-6', quote: '隔壁宿舍' },
    { paragraphId: 'p-7', quote: '你做的不是梦' },
    { paragraphId: 'p-8', quote: '我怎么不知道' },
    { paragraphId: 'p-9', quote: '梦游的习惯' }
  ]);
  project.analysisHistory = [{ timestamp: '', chunkStartIdx: 0, chunkEndIdx: 10,
    success: true, errorMessage: null, sceneDisposition: 'scenes' }];
  return ProjectSchema.parse(project);
}

it('samples reported and dream backgrounds within one paragraph without exposing either before its evidence', async () => {
  const room = '她听见隔壁宿舍的门外有人轻轻敲门';
  const hall = '自己站在又长又窄的走廊尽头';
  const text = '一位女生反映：' + room + '，后来她睡着了。她梦到' + hall + '，窗外透进一束微光。';
  const project = createProject(text, '段内换景');
  const initial = createLiveStory(project);
  const ref = (quote: string) => ({ paragraphId: 'p-0', quote });
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-1', 0, 1, '隔壁宿舍', A, [ref(room)], { narrativeFrame: 'reported' });
  addBackground(project, 'scene-2', 0, 1, '走廊', B, [ref(hall)], { narrativeFrame: 'dream' });
  project.visualShots = compileVisualShots(project, [
    VisualShotProposalSchema.parse({ kind: 'establishing', narrativeLayer: 'reported', sceneId: 'scene-1',
      start: ref('一位女生反映：' + room), end: ref('后来她睡着了') }),
    VisualShotProposalSchema.parse({ kind: 'event_cg', narrativeLayer: 'dream', sceneId: 'scene-2',
      start: ref('她梦到' + hall), end: ref('窗外透进一束微光。') })
  ], 0, 1);
  expect(project.visualShots).toHaveLength(2);
  const live = createLiveStory(project);
  expect(live.units).toEqual(initial.units);
  expect(live.units.map(u => text.slice(u.sourceStart, u.sourceEnd)).join('')).toBe(text);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-insert-'));
  try {
    const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
    const states = await Promise.all(live.units.map(u => cache.forUnit(project, u, 1)));
    const ids = states.map(state => state.background?.id);
    // At the start of “她梦到…” the dream location has not been revealed yet.
    expect(ids).toEqual([undefined, A, A, B]);
    const exported = createRenpyStory(project, 'visual');
    for (const [id, shot] of [[A, project.visualShots[0]], [B, project.visualShots[1]]] as const) {
      const unit = live.units[ids.indexOf(id)];
      expect(unit.sourceStart).toBeGreaterThanOrEqual(shot.sourceStartOffset);
      expect(unit.sourceStart).toBeLessThan(shot.sourceEndOffset);
      expect(exported.events.some(event => event.type === 'scene_change' && !event.placeholder &&
        event.sourceStart === unit.sourceStart)).toBe(true);
    }
    expect((await cache.forUnit(project, live.units[0], 1)).background).toBeNull();
    expect((await cache.forUnit(project, live.units[ids.indexOf(A)], 1)).background?.id).toBe(A);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('keeps short inserts readable without cutting ordinary dialogue, punctuation or quoted anecdotes', () => {
  const text = '女生反映：有人敲门，后来她梦到走廊，门开了。';
  expect(sourceFrameReadingCuts(text)).toEqual([text.indexOf('后来'), text.indexOf('门开了')]);
  expect(sourceFrameReadingCuts('她说：“女生反映：隔壁传来敲门声，后来梦到走廊，醒了。”')).toEqual([]);
  expect(sourceFrameReadingCuts('她走进大楼，沿走廊走到隔壁宿舍，敲了敲门。')).toEqual([]);
});

it('keeps A during the real p-6–p-9 decision sequence even after B passes reveal', async () => {
  const project = fixture();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-scene-relevance-'));
  try {
    const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
    const units = createLiveStory(project).units.filter(unit => unit.paragraphIndex >= 6);
    expect(assetRevealDecision(project, project.scenes[1], project.scenes[1].image!, project.novel.fullText.length).allowed).toBe(true);
    const lastScope = resolveBackgroundPresentation(project, 9, project.novel.fullText.length).scope;
    expect(backgroundSceneRelevance(project, lastScope, project.scenes[1]).allowed).toBe(false);
    for (const unit of [...units, units[0]]) {
      expect((await cache.forUnit(project, unit, 1)).background?.id, unit.paragraphId).toBe(A);
    }
    const story = createRenpyStory(project, 'visual');
    const sources = new Map(story.assets.map(asset => [asset.id, asset.sourceRefs.map(ref => ref.sourceId)]));
    for (const unit of units) {
      const cue = story.events.filter(event => event.type === 'scene_change' && event.sourceStart <= unit.sourceStart).at(-1);
      expect(cue?.type === 'scene_change' && sources.get(cue.assetId), unit.paragraphId).toEqual(['scene-0']);
    }
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
});

it.each(['reported', 'flashback', 'dream', 'mentioned'])('keeps the current setting across %s', narrativeFrame => {
  const project = createProject('她坐在书房。\n\n她走进了大厅。\n\n铃响了。', '叙事层级');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 1, '书房', A, [{ paragraphId: 'p-0', quote: '书房' }]);
  addBackground(project, 'scene-1', 1, 3, '大厅', B, [{ paragraphId: 'p-1', quote: '大厅' }], {
    narrativeFrame, transitionEvidence: { paragraphId: 'p-1', quote: '她走进了大厅' }
  });
  expect(resolveBackgroundPresentation(project, 2, project.novel.paragraphs[2].start).scope.scene?.id).toBe('scene-0');
});

it.each(['她回忆自己走进了大厅。', '她梦见自己走进了大厅。', '她打算走进大厅。', '她向同伴提到大厅。'])(
  'requires current-narrator movement before changing a legacy setting with %s', text => {
    const project = createProject(`她坐在书房。\n\n${text}\n\n铃响了。`, '旧场景证据');
    project.visualStyle.status = 'approved';
    addBackground(project, 'scene-0', 0, 1, '书房', A, [{ paragraphId: 'p-0', quote: '书房' }]);
    addBackground(project, 'scene-1', 1, 3, '大厅', B, [{ paragraphId: 'p-1', quote: '大厅' }]);
    expect(resolveBackgroundPresentation(project, 2, project.novel.paragraphs[2].start).scope.scene?.id).toBe('scene-0');
  }
);

it('waits until the next source unit to apply a real cut and a precise visual fact, including on rewind', async () => {
  let project = createProject('她坐在书房。\n\n风停了。\n\n她走进大厅。\n\n蓝色门牌亮着。\n\n她听见钟声。', '揭露时机');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 2, '书房', A, [{ paragraphId: 'p-0', quote: '书房' }]);
  addBackground(project, 'scene-1', 2, 5, '大厅', B, [{ paragraphId: 'p-2', quote: '大厅' }], {
    narrativeFrame: 'current', transitionEvidence: { paragraphId: 'p-2', quote: '走进大厅' }
  });
  project = applyAssetVisualFactsReview(project, 'scene-1', B, [{
    description: '蓝色门牌', evidenceParagraphIds: ['p-3'],
    evidenceRefs: [{ paragraphId: 'p-3', quote: '蓝色门牌' }]
  }]);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-scene-timing-'));
  try {
    const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
    const live = createLiveStory(project);
    const bytes = project.scenes[1].image!;
    const factOffset = project.novel.paragraphs[3].start + '蓝色门牌'.length;
    expect(assetRevealDecision(project, project.scenes[1], bytes, factOffset - 1).allowed).toBe(false);
    expect(assetRevealDecision(project, project.scenes[1], bytes, factOffset).allowed).toBe(true);
    for (const [index, expected] of [[1, A], [2, A], [3, A], [4, B], [2, A]] as const) {
      const unit = live.units.find(unit => unit.paragraphIndex === index)!;
      expect((await cache.forUnit(project, unit, 1)).background?.id ?? null, unit.paragraphId).toBe(expected);
    }
    const story = createRenpyStory(project, 'visual');
    expect(story.events.filter(event => event.type === 'scene_change').map(event => event.paragraphId))
      .toEqual(['p-0', 'p-1', 'p-4']);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
});

it('shares the safe stop in a long paragraph even when export annotations add more boundaries', async () => {
  let project = createProject(`书房原本空着。\n\n蓝色门牌亮着。${'她静静看着桌子。'.repeat(14)}\n\n她走开了。`, '揭露节点');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 3, '书房', A, [{ paragraphId: 'p-0', quote: '书房' }]);
  project = applyAssetVisualFactsReview(project, 'scene-0', A, [{
    description: '蓝色门牌', evidenceParagraphIds: ['p-1'], evidenceRefs: [{ paragraphId: 'p-1', quote: '蓝色门牌' }]
  }]);
  const paragraph = project.novel.paragraphs[1];
  project.dialogueLines = [{ paragraphId: paragraph.id, speakerId: null, speakerName: null, emotion: null,
    isNarration: true, isInternalThought: false, segments: [
      { type: 'narration', start: 0, end: 7, speakerId: null, speakerName: null, emotion: null },
      { type: 'narration', start: 7, end: paragraph.text.length, speakerId: null, speakerName: null, emotion: null }
    ] }];
  const live = createLiveStory(project).units.filter(unit => unit.paragraphId === paragraph.id);
  expect(live.length).toBeGreaterThan(1);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-live-stop-'));
  try {
    const cache = new LiveAssetCache(directory, () => ({ width: 1, height: 1 }));
    expect((await cache.forUnit(project, live[0], 0)).background).toBeNull();
    expect((await cache.forUnit(project, live[1], 0)).background?.id).toBe(A);
    const cue = createRenpyStory(project, 'visual').events.find(event => event.type === 'scene_change' && !event.placeholder);
    expect(cue?.sourceStart).toBe(live[1].sourceStart);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
});

it('establishes a later static setting after its anchor and drops the old room after an overnight jump', async () => {
  const project = createProject([
    '她坐在书房里看书。', '大家都在会议室原地待命。', '会议仍在继续。',
    '一夜过去了，他挑选了一个圆桌会议室接待来客。', '他站在圆桌会议室里，想起走廊里的往事。', '他听到有人敲门。'
  ].join('\n\n'), '跨夜换场');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 1, '书房', A, [{ paragraphId: 'p-0', quote: '她坐在书房里' }]);
  addBackground(project, 'scene-1', 1, 3, '会议室', B, [{ paragraphId: 'p-1', quote: '大家都在会议室原地待命' }]);
  addBackground(project, 'scene-2', 3, 4, '圆桌会议室', B, [{ paragraphId: 'p-3', quote: '挑选了一个圆桌会议室' }]);
  addBackground(project, 'scene-3', 4, 6, '圆桌会议室', B, [{ paragraphId: 'p-4', quote: '他站在圆桌会议室里' }]);
  const at = (index: number, end = false) => {
    const p = project.novel.paragraphs[index];
    return resolveBackgroundPresentation(project, index, end ? p.end : p.start);
  };
  expect(at(1).scope.scene?.id).toBe('scene-0');
  expect(at(1, true).scope.scene?.id).toBe('scene-1');
  expect(at(2).candidates[0]?.scene.id).toBe('scene-1');
  expect(at(3, true).scope.scene).toBeNull();
  expect(at(4).candidates).toEqual([]);
  expect(at(5).candidates[0]?.scene.id).toBe('scene-3');
  expect(at(2).candidates[0]?.scene.id).toBe('scene-1');
});

it.each(['她打算明天在会议室里等他。', '她说：“我站在会议室里等你。”', '会议室里的灯还亮着，她坐在走廊里。', '她回想起自己站在会议室里。'])(
  'does not promote a locative reference into a real setting: %s', text => {
    const project = createProject(`她坐在书房里。\n\n${text}\n\n她安静地等着。`, '转场反例');
    project.visualStyle.status = 'approved';
    addBackground(project, 'scene-0', 0, 1, '书房', A, [{ paragraphId: 'p-0', quote: '书房' }]);
    addBackground(project, 'scene-1', 1, 3, '会议室', B, [{ paragraphId: 'p-1', quote: '会议室里' }]);
    expect(resolveBackgroundPresentation(project, 2, project.novel.paragraphs[2].start).scope.scene?.id).toBe('scene-0');
  }
);

it('does not treat the first mentioned meeting venue or a future date modifier as an established cut', () => {
  const project = createProject('次日的会已经定了，梁教授挑选了一个会议室接待来客。\n\n她仍站在走廊。', '选址安排');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 1, '会议室', B, [{ paragraphId: 'p-0', quote: '挑选了一个会议室' }]);
  const result = resolveBackgroundPresentation(project, 0, project.novel.paragraphs[0].end);
  expect(result.scope.scene).toBeNull();
  expect(result.diagnostic).not.toContain('时间已跳转');
});

it('switches saved backgrounds at grounded arrivals and storefront actions, and skips unused location mentions', () => {
  const project = createProject([
    '我坐在书房里。', '我爷爷是长沙土夫子。', '我跑到门外张了一眼。天快黑了。',
    '傍晚，店子打烊。伙计离开了。', '我车刚开到他楼下，就听见楼上有人叫。',
    '我站住等他。', '有人从正门里走了出来。', '她说：“我昨晚开到仓库外。”', '她打算开到车站。'
  ].join('\n\n'), '背景切换回归');
  project.visualStyle.status = 'approved';
  const entries = [
    [0, 1, '书房', '我坐在书房里'], [1, 2, '长沙', '我爷爷是长沙土夫子'],
    [2, 3, '门外', '我跑到门外张了一眼'], [3, 4, '店子', '傍晚，店子打烊'],
    [4, 6, '他楼下', '我车刚开到他楼下'], [6, 7, '正门', '有人从正门里走了出来'],
    [7, 8, '仓库外', '我昨晚开到仓库外'], [8, 9, '车站', '她打算开到车站']
  ] as const;
  for (const [start, end, place, quote] of entries) {
    addBackground(project, `scene-${start}`, start, end, place, start % 2 ? B : A,
      [{ paragraphId: `p-${start}`, quote }], { narrativeFrame: 'current' });
  }
  expect(requiredReadingBackgrounds(project, 0, 9).map(scene => scene.location))
    .toEqual(['书房', '门外', '店子', '他楼下']);

  const visible = (index: number, offset: number) =>
    resolveVisualPresentation(project, index, offset).background.candidates[0]?.scene.location;
  for (const [index, previous, next] of [[2, '书房', '门外'], [3, '门外', '店子'], [4, '店子', '他楼下']] as const) {
    const scene = project.scenes.find(item => item.paragraphStartIdx === index)!;
    const offset = exactSourceQuoteEnd(project, scene.evidenceRefs[0])!;
    expect(visible(index, offset - 1)).toBe(previous);
    expect(visible(index, offset)).toBe(next);
  }
  expect(visible(8, project.novel.paragraphs[8].end)).toBe('他楼下');
  expect(visible(4, project.novel.paragraphs[4].start)).toBe('店子');
});

it('publishes late locative backgrounds at the same live unit and keeps them across testimony and rollback', async () => {
  const project = createProject([
    '我坐在书房里。', '教学楼会议室内，大家开始讨论。', '有人记笔记。',
    '东楼很旧。309寝室位于走廊尽头，隔壁是308寝室。', '门锁很新。',
    '小林说，那天早晨她从楼下回到自己的寝室。', '请核查当时是否离开过学校。',
    '监控显示，她走进学校。', '同学甲：昨天我进入过别人的寝室。', '大家安静下来。',
    '会议室内，讨论继续。', '她翻开文件。', '他走进了车站。', '他在等车。'
  ].join('\n\n'), '后续转场');
  project.visualStyle.status = 'approved';
  const place = (index: number, end: number, name: string, quote: string, asset: string) =>
    addBackground(project, 'scene-' + project.scenes.length, index, end, name, asset,
      [{ paragraphId: 'p-' + index, quote }], { narrativeFrame: 'current' });
  place(0, 1, '书房', '我坐在书房里', A);
  place(1, 2, '会议室', '教学楼会议室内', B);
  place(3, 5, '309寝室', '309寝室位于走廊尽头', A);
  place(3, 4, '308寝室', '隔壁是308寝室', B);
  place(10, 11, '会议室内', '会议室内', B);
  expect(requiredReadingBackgrounds(project, 0, 14).map(s => s.location))
    .toEqual(['书房', '会议室', '309寝室', '会议室内']);
  const anchor = exactSourceQuoteEnd(project, project.scenes[2].evidenceRefs[0])!;
  expect(resolveBackgroundPresentation(project, 3, anchor - 1).scope.scene?.location).toBe('会议室');
  expect(resolveBackgroundPresentation(project, 3, anchor).scope.scene?.location).toBe('309寝室');
  const units = createLiveStory(project).units;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-late-'));
  try {
    const cache = new LiveAssetCache(dir, () => ({ width: 1, height: 1 }), units);
    const unit = (index: number) => units.find(u => u.paragraphIndex === index)!;
    const pending = { ...project, scenes: project.scenes.map(s =>
      s.location === '309寝室' ? { ...s, image: null } : s) };
    expect((await cache.forUnit(pending, unit(9), 1)).background).toBeNull();
    for (const i of [9, 8, 7, 6, 5, 4]) {
      expect((await cache.forUnit(project, unit(i), 2)).background?.ownerId).toBe('scene-2');
    }
    expect((await cache.forUnit(project, unit(11), 2)).background?.ownerId).toBe('scene-4');
    expect((await cache.forUnit(project, unit(13), 2)).background).toBeNull();
    expect((await cache.forUnit(project, unit(9), 2)).background?.id).toBe(A);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('bounds a local discovery and still honors an actual departure after speech', () => {
  const project = createProject([
    '她坐在书房里。', '警方在附近的一个停车场找到了车。', '她翻开下一页。',
    '小林说，昨天他回到寝室。说完，他走出了房间。', '门关上了。'
  ].join('\n\n'), '现场插入');
  project.visualStyle.status = 'approved';
  addBackground(project, 'scene-0', 0, 1, '书房', A, [{ paragraphId: 'p-0', quote: '她坐在书房里' }]);
  addBackground(project, 'scene-1', 1, 2, '停车场', B, [{ paragraphId: 'p-1', quote: '警方在附近的一个停车场找到了车' }]);
  const at = (i: number) => resolveBackgroundPresentation(project, i, project.novel.paragraphs[i].end).scope;
  expect(at(1)).toMatchObject({ endIdx: 2, scene: { location: '停车场' } });
  expect(at(2).scene?.location).toBe('书房');
  expect(at(4).scene).toBeNull();
});
