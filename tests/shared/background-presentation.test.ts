import { describe, expect, it } from 'vitest';
import {
  applyAssetVisualFactsReview,
  assetRevealDecision,
  detectNarrativeAtmosphere,
  resolveBackgroundPresentation
} from '../../src/shared/background-presentation';
import { deriveBackgroundIdentity } from '../../src/shared/background-reuse';
import {
  detectedGroundedDarkness,
  detectedGroundedTransition,
  groundedNarrativeText,
  resolvePresentationBackground,
  sceneEvidenceRevealed
} from '../../src/shared/presentation-scene';
import { buildEnvironmentPrompt } from '../../src/shared/scene-environment';
import { assetSourceFingerprint } from '../../src/shared/portrait-cutout';
import {
  ProjectSchema,
  SceneSchema,
  VisualAssetMetaSchema,
  VisualStyleSchema,
  type Project,
  type Scene,
  type VisualAsset
} from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import { PNG_A, PNG_B, STYLE } from '../helpers/visual-fixture';

const SNOW_ENVIRONMENT = {
  description: '大雪覆盖的封闭院落，石阶与屋檐积着厚雪',
  layout: '院墙围合，左侧柴房，右侧石阶通向院门',
  camera: '平视广角，院门位于画面中央',
  objects: ['石阶', '屋檐', '院门'],
  ambient: '寒冷而安静',
  timeOfDay: '清晨',
  lighting: '雪地反射的冷光',
  weather: '大雪',
  materials: ['青石', '木材'],
  inferredAdditions: [] as string[]
};

const STUDY_ENVIRONMENT = {
  description: '安静的书房，书架与书桌整齐摆放，窗外大雪纷飞',
  layout: '左侧书架，右侧书桌，正前方是窗',
  camera: '平视中景',
  objects: ['书架', '书桌', '窗'],
  ambient: '安静',
  timeOfDay: '夜晚',
  lighting: '暖黄灯光',
  weather: '大雪',
  materials: ['木材', '纸'],
  inferredAdditions: [] as string[]
};

function freshProject(texts: string[]): Project {
  const project = createProject(texts.join('\n'), '演出测试', 'utf-8');
  return { ...project, visualStyle: VisualStyleSchema.parse(STYLE) };
}

function scene(input: {
  id: string;
  start: number;
  end: number;
  location: string;
  locationId: string | null;
  evidenceRefs: { paragraphId: string; quote: string }[];
  environment?: typeof SNOW_ENVIRONMENT;
  visual?: { layoutFacts: string[]; visibleObjects: string[]; weather: string; timeOfDay: string };
  image?: VisualAsset | null;
}): Scene {
  const environment = input.environment ?? SNOW_ENVIRONMENT;
  const visual = input.visual ?? {
    layoutFacts: ['院墙围合', '石阶积雪'],
    environmentState: '大雪覆盖',
    visibleObjects: ['石阶', '屋檐'],
    timeOfDay: environment.timeOfDay,
    weather: environment.weather,
    lighting: environment.lighting,
    camera: environment.camera
  };
  return SceneSchema.parse({
    id: input.id,
    type: 'background',
    paragraphStartIdx: input.start,
    paragraphEndIdx: input.end,
    location: input.location,
    locationId: input.locationId,
    locationCanonicalName: input.location,
    locationAliases: [],
    locationAuthority: 'manual',
    evidenceRefs: input.evidenceRefs,
    environment,
    backgroundVisual: visual,
    prompt: buildEnvironmentPrompt(environment),
    promptStatus: 'approved',
    promptVersion: 1,
    image: input.image ?? null,
    imageArchive: []
  });
}

function approvedAsset(dataUrl = PNG_A, patch: Record<string, unknown> = {}): VisualAsset {
  return {
    dataUrl,
    meta: VisualAssetMetaSchema.parse({
      id: 'asset-snow',
      kind: 'background',
      status: 'approved',
      styleVersion: 1,
      designVersion: 0,
      baseId: null,
      referenceId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      prompt: '已审核场景图',
      ...patch
    })
  };
}

function attachImage(project: Project, sceneId: string, image: VisualAsset): Project {
  return {
    ...project,
    scenes: project.scenes.map(scene => scene.id === sceneId ? { ...scene, image } : scene)
  };
}

function withHistory(project: Project, entries: Project['analysisHistory']): Project {
  return { ...project, analysisHistory: entries };
}

function snowSceneProject(image: VisualAsset | null = null): Project {
  const texts = [
    '大雪落在听雪院的院子里。',
    '风掠过屋檐。',
    '石阶被雪盖住。',
    '远处传来脚步声。',
    '灯笼在风里摇晃。',
    '一只鸟落在墙头。',
    '院中堆起的雪人忽然动了。',
    '雪人又恢复了寂静。'
  ];
  let project = freshProject(texts);
  const background = scene({
    id: 'scene-1', start: 0, end: 8, location: '听雪院', locationId: 'loc-tingxue-yard',
    evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }, { paragraphId: 'p-6', quote: '雪人' }],
    image
  });
  project = { ...project, scenes: [background] };
  return project;
}

describe('background reveal presentation', () => {
  it('falls back to snow atmosphere at p-0 while the approved scene image contains a p-6 fact', () => {
    const project = snowSceneProject(approvedAsset());
    const sourceEnd = project.novel.paragraphs[0].end;
    const presentation = resolveBackgroundPresentation(project, 0, sourceEnd);
    expect(presentation.scope.scene?.id).toBe('scene-1');
    expect(presentation.candidates).toEqual([]);
    expect(presentation.atmosphere).toBe('snow');
    expect(presentation.weatherOverlay).toBeNull();
    expect(presentation.intentionalBlank).toBe(false);
    expect(presentation.diagnostic).toContain('尚未');
    expect(sceneEvidenceRevealed(project, project.scenes[0], sourceEnd)).toBe(false);
  });

  it('shows the same approved image once every scene evidence quote is revealed', () => {
    const project = snowSceneProject(approvedAsset());
    const sourceEnd = project.novel.paragraphs[6].end;
    const presentation = resolveBackgroundPresentation(project, 6, sourceEnd);
    expect(presentation.candidates.map(({ asset }) => asset.meta?.id)).toEqual(['asset-snow']);
    expect(sceneEvidenceRevealed(project, project.scenes[0], sourceEnd)).toBe(true);
    expect(presentation.atmosphere).not.toBe('darkness');
  });

  it('keeps a legacy readable image without meta under the conservative scene-evidence gate', () => {
    const legacyAsset: VisualAsset = { dataUrl: PNG_A };
    const early = resolveBackgroundPresentation(
      snowSceneProject(legacyAsset), 0, 1
    );
    expect(early.candidates).toEqual([]);

    const project = snowSceneProject(legacyAsset);
    const sourceEnd = project.novel.paragraphs[6].end;
    const presentation = resolveBackgroundPresentation(project, 6, sourceEnd);
    expect(presentation.candidates).toHaveLength(1);
    expect(presentation.candidates[0].asset.dataUrl).toBe(PNG_A);
    expect(sceneEvidenceRevealed(project, project.scenes[0], sourceEnd)).toBe(true);
    project.scenes[0].promptStatus = 'unreviewed';
    expect(resolveBackgroundPresentation(project, 6, sourceEnd).candidates).toEqual([]);
  });

  it('uses explicitly reviewed visual facts to reveal only p-0 content, with a snow overlay outdoors', () => {
    let project = snowSceneProject(approvedAsset());
    project = applyAssetVisualFactsReview(project, 'scene-1', 'asset-snow', [
      { description: '被大雪覆盖的空旷院落', evidenceParagraphIds: ['p-0'] }
    ]);
    const presentation = resolveBackgroundPresentation(project, 0, project.novel.paragraphs[0].end);
    expect(presentation.candidates).toHaveLength(1);
    expect(presentation.atmosphere).toBe('snow');
    expect(presentation.weatherOverlay).toBe('snow');
    expect(presentation.intentionalBlank).toBe(false);
    expect(presentation.scope.scene?.id).toBe('scene-1');
  });

  it('does not trust reviewed metadata whose asset digest or safe offset is not bound', () => {
    let project = snowSceneProject(approvedAsset());
    project = applyAssetVisualFactsReview(project, 'scene-1', 'asset-snow', [
      { description: '雪院', evidenceParagraphIds: ['p-0', 'p-6'] }
    ]);
    const image = project.scenes[0].image!;
    expect(image.meta?.reveal?.safeToShowAtOffset).toBe(project.novel.paragraphs[6].end);
    // Same ID, different bytes: the review binding no longer matches, so the
    // conservative scene-evidence path applies and p-0 stays blocked.
    const tampered = { ...image, dataUrl: PNG_B };
    const decision = assetRevealDecision(project, project.scenes[0], tampered, project.novel.paragraphs[0].end);
    expect(decision.allowed).toBe(false);
    expect(decision.metadata).toBe('legacy');
  });

  it('rolls back safely when sourceEnd moves backwards; no state is retained between calls', () => {
    let project = snowSceneProject(approvedAsset());
    project = applyAssetVisualFactsReview(project, 'scene-1', 'asset-snow', [
      { description: '雪院', evidenceParagraphIds: ['p-0'] }
    ]);
    const late = resolveBackgroundPresentation(project, 0, project.novel.paragraphs[6].end);
    expect(late.candidates).toHaveLength(1);
    const earlySourceEnd = project.novel.paragraphs[0].start + 2;
    const early = resolveBackgroundPresentation(project, 0, earlySourceEnd);
    expect(early.candidates).toEqual([]);
  });

  it('suppresses a snow weather overlay inside an indoor location', () => {
    const texts = ['窗外下起了大雪。', '她坐在书桌前。', '灯光落在纸页上。'];
    let project = freshProject(texts);
    const background = scene({
      id: 'scene-1', start: 0, end: 3, location: '临窗书房', locationId: 'loc-study-room',
      environment: STUDY_ENVIRONMENT,
      evidenceRefs: [{ paragraphId: 'p-0', quote: '窗外' }],
      image: approvedAsset()
    });
    project = { ...project, scenes: [background] };
    project = applyAssetVisualFactsReview(project, 'scene-1', 'asset-snow', [
      { description: '安静的书房与窗外雪景', evidenceParagraphIds: ['p-0'] }
    ]);
    const presentation = resolveBackgroundPresentation(project, 0, project.novel.paragraphs[0].end);
    expect(presentation.candidates).toHaveLength(1);
    expect(presentation.atmosphere).toBe('neutral');
    expect(presentation.weatherOverlay).toBeNull();
    expect(presentation.diagnostic).toContain('室内');
  });

  it('distinguishes a dark detail from total darkness and ends a blackout after a time jump', () => {
    for (const line of ['一片漆黑之中有个白影。', '看不到头顶，上方全是一片漆黑。', '手电筒的光柱被黑暗吞没了。']) {
      expect(detectedGroundedDarkness(line)).toBe(false);
    }
    const project = freshProject(['四周一片漆黑。', '有人轻声说话。', '第二天早上，门开了。', '风停了。']);
    expect(resolvePresentationBackground(project, 1).intentionalBlank).toBe(true);
    expect(resolvePresentationBackground(project, 3).intentionalBlank).toBe(false);
    expect(resolvePresentationBackground(project, 1).intentionalBlank).toBe(true);
  });

  it('uses the last revealed lighting cue within a paragraph', () => {
    const text = '灯光熄灭。他打开了手电。四周一片漆黑。';
    const project = freshProject([text, '她屏住呼吸。']);
    for (const [offset, blank] of [[5, true], [text.indexOf('四周'), false], [text.length, true]] as const) {
      expect(detectedGroundedDarkness(text, offset)).toBe(blank);
      expect(resolvePresentationBackground(project, 0, offset).intentionalBlank).toBe(blank);
    }
    expect(resolvePresentationBackground(project, 1).intentionalBlank).toBe(true);
  });

  it('only restores light after the narrated cue, even when jumping back across a long dark passage', () => {
    const project = freshProject(['四周一片漆黑。', '他说：“天亮了。”', '他没有打开手电。', ...Array(120).fill('脚步声又近了一点。'),
      '又走了一会儿，他打开手电。', '前面是斑驳的墙壁。', '四周一片漆黑。', '他停下脚步。']);
    const at = 123;
    const cue = project.novel.paragraphs[at];
    expect(resolvePresentationBackground(project, at + 1).intentionalBlank).toBe(false);
    expect(resolvePresentationBackground(project, at, cue.start + 2).intentionalBlank).toBe(true);
    expect(resolvePresentationBackground(project, at - 1).intentionalBlank).toBe(true);
    expect(resolvePresentationBackground(project, at, cue.end).intentionalBlank).toBe(false);
    expect(resolvePresentationBackground(project, at + 3).intentionalBlank).toBe(true);
  });

  it('turns grounded darkness into an intentional blank, not an asset failure', () => {
    const texts = ['听雪院的灯突然熄灭，四周一片漆黑。', '黑暗里只有呼吸声。'];
    let project = freshProject(texts);
    const background = scene({
      id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }],
      image: approvedAsset()
    });
    project = { ...project, scenes: [background] };
    const presentation = resolveBackgroundPresentation(project, 0, project.novel.paragraphs[0].end);
    expect(presentation.intentionalBlank).toBe(true);
    expect(presentation.atmosphere).toBe('darkness');
    expect(presentation.candidates).toEqual([]);
    expect(presentation.diagnostic).toBeNull();
    expect(presentation.scope.intentionalBlank).toBe(true);
  });
});

describe('scene continuity timeline', () => {
  function continuityProject(history: Project['analysisHistory'], texts?: string[]): Project {
    const paragraphs = texts ?? ['听雪院的院门开着。', '风吹过院墙。', '石阶一片安静。', '仍能听见雪落。', '屋檐滴下水。', '天光渐暗。', '灯火亮起。', '夜色降临。'];
    let project = freshProject(paragraphs);
    const background = scene({
      id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }]
    });
    project = { ...project, scenes: [background] };
    return withHistory(project, history);
  }

  it('carries a verified location across consecutive legacy unknown windows without a transition', () => {
    const project = continuityProject([
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 4, success: true, errorMessage: null, sceneDisposition: 'unknown' },
      { timestamp: 't2', chunkStartIdx: 4, chunkEndIdx: 6, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ]);
    expect(resolvePresentationBackground(project, 3).scene?.id).toBe('scene-1');
    expect(resolvePresentationBackground(project, 5).scene?.id).toBe('scene-1');
  });

  it('stops the carry at the last verified point before an unanalyzed gap', () => {
    const project = continuityProject([
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 4, success: true, errorMessage: null, sceneDisposition: 'unknown' },
      { timestamp: 't2', chunkStartIdx: 4, chunkEndIdx: 6, success: true, errorMessage: null, sceneDisposition: 'unknown' },
      { timestamp: 't3', chunkStartIdx: 8, chunkEndIdx: 10, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ], ['听雪院的院门开着。', '风吹过院墙。', '石阶一片安静。', '仍能听见雪落。', '屋檐滴下水。', '天光渐暗。', '灯火亮起。', '夜色降临。', '远处的灯亮了。', '风停了。']);
    expect(resolvePresentationBackground(project, 5).scene?.id).toBe('scene-1');
    expect(resolvePresentationBackground(project, 6).scene).toBeNull();
    expect(resolvePresentationBackground(project, 7).scene).toBeNull();
  });

  it('accepts a human-occupied setting even when the evidence is not a posture clause', () => {
    const texts = ['散会之后，会议室只剩下三个人。', '会议室里很安静。'];
    let project = freshProject(texts);
    project = {
      ...project,
      scenes: [scene({
        id: 'scene-9', start: 0, end: 1, location: '会议室', locationId: 'loc-meeting',
        evidenceRefs: [{ paragraphId: 'p-0', quote: '散会之后，会议室只剩下三个人' }],
        environment: STUDY_ENVIRONMENT
      })]
    };
    // 这段证据没有“站在/坐在会议室”的强句式，但分析层已给出地点身份；
    // 演出层不能二次否决一张已经审核、已经生成的场景图。
    expect(resolvePresentationBackground(project, 0).scene?.id).toBe('scene-9');
    expect(resolvePresentationBackground(project, 1).scene?.id).toBe('scene-9');
  });

  it('does not manufacture a gap inside an analysed range that found no new location', () => {
    const paragraphs = Array.from({ length: 14 }, (_, index) => index === 0 ? '听雪院的院门开着。' : `第${index + 1}段。`);
    let project = freshProject(paragraphs);
    project = {
      ...project,
      scenes: [scene({
        id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
        evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }]
      })]
    };
    project = withHistory(project, [
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 6, success: true, errorMessage: null, sceneDisposition: 'unknown' },
      { timestamp: 't2', chunkStartIdx: 6, chunkEndIdx: 10, success: true, errorMessage: null, sceneDisposition: 'scenes' },
      { timestamp: 't3', chunkStartIdx: 10, chunkEndIdx: 14, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ]);
    // 6–10 被分析过，只是没有产出新地点；这不是“未分析空档”。
    expect(resolvePresentationBackground(project, 9).scene?.id).toBe('scene-1');
    expect(resolvePresentationBackground(project, 13).scene?.id).toBe('scene-1');
  });

  it('does not turn a passive generic room mention into a boundary', () => {
    const texts = ['圆桌会议室里坐满了人。', '大家继续讨论。', '苏眉怀疑包斩作弊，也许能从房间里的反光处偷看到背后的物体。'];
    let project = freshProject(texts);
    project = {
      ...project,
      scenes: [
        scene({
          id: 'scene-1', start: 0, end: 2, location: '圆桌会议室', locationId: 'loc-round-table',
          evidenceRefs: [{ paragraphId: 'p-0', quote: '圆桌会议室里坐满了人' }],
          environment: STUDY_ENVIRONMENT
        }),
        scene({
          id: 'scene-2', start: 2, end: 3, location: '房间', locationId: null,
          evidenceRefs: [{ paragraphId: 'p-2', quote: '苏眉怀疑包斩作弊，也许能从房间里的反光处偷看到背后的物体' }],
          environment: STUDY_ENVIRONMENT
        })
      ]
    };
    // 通称“房间”且证据是人物猜测/透视，不是场景建立；不能另起一张背景。
    expect(resolvePresentationBackground(project, 2).scene?.id).toBe('scene-1');
  });

  it('never retroactively clears an already-analysed range when a later gap is found', () => {
    const paragraphs = Array.from({ length: 24 }, (_, index) => index === 0 ? '听雪院的院门开着。' : `第${index + 1}段。`);
    let project = freshProject(paragraphs);
    project = {
      ...project,
      scenes: [scene({
        id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
        evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }]
      })]
    };
    project = withHistory(project, [
      { timestamp: 't1', chunkStartIdx: 0, chunkEndIdx: 12, success: true, errorMessage: null, sceneDisposition: 'scenes' },
      { timestamp: 't2', chunkStartIdx: 20, chunkEndIdx: 24, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ]);
    // 12–20 才是未分析空档；0–12 已被分析，不能因为后面发现空档而在第 2 段清空。
    expect(resolvePresentationBackground(project, 10).scene?.id).toBe('scene-1');
    expect(resolvePresentationBackground(project, 12).scene).toBeNull();
    expect(resolvePresentationBackground(project, 19).scene).toBeNull();
  });

  it('prefers a verified scene over a time-jump heuristic at the same paragraph', () => {
    const texts = ['第一天，众人还在听雪院。', '第二天，圆桌会议室里坐满了人。', '会议继续进行。'];
    let project = freshProject(texts);
    project = {
      ...project,
      scenes: [scene({
        id: 'scene-9', start: 1, end: 2, location: '圆桌会议室', locationId: 'loc-round-table',
        evidenceRefs: [{ paragraphId: 'p-1', quote: '第二天，圆桌会议室里坐满了人' }],
        environment: STUDY_ENVIRONMENT
      })]
    };
    // “第二天”是时间跳转；同一段的已验证场景更具体，不能被压回中性画面。
    expect(resolvePresentationBackground(project, 1).scene?.id).toBe('scene-9');
  });

  it('places a legacy transition boundary at the triggering paragraph, not the window start', () => {
    const texts = ['听雪院的院门开着。', '风声很轻。', '雪落无声。', '他走进书房。', '书房里很安静。', '灯影摇晃。'];
    let project = freshProject(texts);
    const background = scene({
      id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }]
    });
    project = withHistory({ ...project, scenes: [background] }, [
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 6, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ]);
    expect(resolvePresentationBackground(project, 2).scene?.id).toBe('scene-1');
    expect(resolvePresentationBackground(project, 3).scene).toBeNull();
    expect(resolvePresentationBackground(project, 3).continuity).toBe('change');
  });

  it('recognizes explicit darkness as intentional_blank from legacy data', () => {
    const texts = ['听雪院的院门开着。', '风声很轻。', '雪落无声。', '夜色渐深。', '四周一片漆黑。', '什么都看不见。'];
    let project = freshProject(texts);
    const background = scene({
      id: 'scene-1', start: 0, end: 2, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '听雪院' }]
    });
    project = withHistory({ ...project, scenes: [background] }, [
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 6, success: true, errorMessage: null, sceneDisposition: 'unknown' }
    ]);
    const scope = resolvePresentationBackground(project, 4);
    expect(scope.intentionalBlank).toBe(true);
    expect(scope.continuity).toBe('intentional_blank');
    expect(scope.scene).toBeNull();
    expect(resolvePresentationBackground(project, 3).scene?.id).toBe('scene-1');
  });

  it('keeps the old location when a structured change has no grounded transition', () => {
    const project = continuityProject([
      { timestamp: 't1', chunkStartIdx: 2, chunkEndIdx: 6, success: true, errorMessage: null,
        sceneDisposition: 'unknown', sceneContinuity: 'change' }
    ]);
    expect(resolvePresentationBackground(project, 1).scene?.id).toBe('scene-1');
    const scope = resolvePresentationBackground(project, 2);
    expect(scope.scene?.id).toBe('scene-1');
    expect(scope.continuity).toBe('continue');
  });
});

describe('text grounding boundaries', () => {
  it('excludes quoted dialogue and inner monologue from atmosphere, transition and darkness evidence', () => {
    const text = '他抬头看向窗外。“好大的雪啊。”';
    expect(groundedNarrativeText(text)).toBe('他抬头看向窗外。');
    expect(detectNarrativeAtmosphere(text)).toBeNull();

    const darkQuote = '她听见有人说：“停电了，四周一片漆黑。”';
    expect(detectedGroundedDarkness(darkQuote)).toBe(false);
    expect(detectedGroundedDarkness('灯突然熄灭，四周一片漆黑。')).toBe(true);
    expect(detectedGroundedTransition('“我们走进书房吧。”')).toBe(false);
    expect(detectedGroundedTransition('他走进书房。')).toBe(true);
  });

  it('ignores negated weather and transition phrases', () => {
    expect(detectNarrativeAtmosphere('这里没有下雪。')).toBeNull();
    expect(detectedGroundedDarkness('灯没有熄灭，房间仍然明亮。')).toBe(false);
    expect(detectedGroundedTransition('他没有走进书房。')).toBe(false);
  });
});

describe('strict presentation-only donor search', () => {
  function donorProject(
    withFutureEvidence = false,
    useManualReview = false,
    recipientUnreviewed = false
  ): Project {
    const texts = [
      '听雪院的院门开着。', '风掠过屋檐。', '石阶积着雪。', '院中很安静。',
      '不多时又回到听雪院。', '雪仍在下。', '院门紧闭。', '屋檐挂着冰凌。', '雪人出现在院中。'
    ];
    let project = freshProject(texts);
    const donor = scene({
      id: 'scene-1', start: 0, end: 4, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: withFutureEvidence
        ? [{ paragraphId: 'p-0', quote: '听雪院' }, { paragraphId: 'p-8', quote: '雪人' }]
        : [{ paragraphId: 'p-0', quote: '听雪院' }]
    });
    const recipient = scene({
      id: 'scene-2', start: 4, end: 8, location: '听雪院', locationId: 'loc-tingxue-yard',
      evidenceRefs: [{ paragraphId: 'p-4', quote: '听雪院' }]
    });
    project = { ...project, scenes: [donor, recipient] };
    if (recipientUnreviewed) {
      // A `continue` window occurrence is deliberately created with reset review
      // state; presentation must still find the exact approved donor picture.
      project.scenes[1] = { ...project.scenes[1], promptStatus: 'unreviewed', promptVersion: 0 };
    }
    const identity = deriveBackgroundIdentity(project, recipient)!;
    const donorIdentity = deriveBackgroundIdentity(project, donor)!;
    const image = approvedAsset(PNG_A, { backgroundVariantKey: identity.variantId });
    project = attachImage(project, donor.id, image);
    if (useManualReview) {
      project = applyAssetVisualFactsReview(project, donor.id, 'asset-snow', [
        { description: '积雪院落', evidenceParagraphIds: ['p-0'] }
      ]);
    }
    expect(donorIdentity.locationId).toBe(identity.locationId);
    return project;
  }

  it('reuses an exact approved donor only when recipient has no readable image and donor evidence is revealed', () => {
    const project = donorProject();
    const presentation = resolveBackgroundPresentation(project, 4, project.novel.paragraphs[4].end);
    expect(presentation.candidates).toHaveLength(1);
    expect(presentation.candidates[0].scene.id).toBe('scene-1');
    expect(presentation.candidates[0].asset.meta?.id).toBe('asset-snow');
    expect(presentation.diagnostic).toBeNull();
  });

  it('keeps using the exact approved picture for a continued occurrence whose prompt is unreviewed', () => {
    const project = donorProject(false, false, true);
    const recipient = project.scenes[1];
    expect(recipient.promptStatus).toBe('unreviewed');
    expect(recipient.type).toBe('background');
    const presentation = resolveBackgroundPresentation(project, 4, project.novel.paragraphs[4].end);
    expect(presentation.candidates).toHaveLength(1);
    expect(presentation.candidates[0].scene.id).toBe('scene-1');
    expect(presentation.candidates[0].asset.meta?.id).toBe('asset-snow');
  });

  it('rejects a donor whose evidence includes a future reveal fact', () => {
    const project = donorProject(true);
    expect(sceneEvidenceRevealed(project, project.scenes[0], project.novel.paragraphs[4].end)).toBe(false);
    const presentation = resolveBackgroundPresentation(project, 4, project.novel.paragraphs[4].end);
    expect(presentation.candidates).toEqual([]);
    expect(presentation.diagnostic).not.toBeNull();
  });

  it('requires an independently reviewed safe offset for a manually reviewed donor asset', () => {
    let project = donorProject(false, true);
    const donorScene = project.scenes[0];
    const image = donorScene.image!;
    expect(assetSourceFingerprint(image.dataUrl)).toBe(image.meta?.reveal?.reviewedAssetDigest);
    // The review only proves p-0 content, so a call before p-0 is complete fails.
    expect(assetRevealDecision(project, donorScene, image, project.novel.paragraphs[0].start).allowed).toBe(false);
    project = { ...project, updatedAt: 't' };
    expect(resolveBackgroundPresentation(project, 4, project.novel.paragraphs[4].end).candidates).toHaveLength(1);
  });

  it('uses precise donor facts before unrelated scene evidence, while preserving donor restrictions', () => {
    let project = donorProject(true, true);
    const at = project.novel.paragraphs[4].end;
    expect(sceneEvidenceRevealed(project, project.scenes[0], at)).toBe(false);
    expect(resolveBackgroundPresentation(project, 4, at).candidates.map(item => item.scene.id)).toEqual(['scene-1']);
    project = applyAssetVisualFactsReview(project, 'scene-1', 'asset-snow', [], { safeToShowAtOffset: null });
    expect(resolveBackgroundPresentation(project, 4, at).candidates).toEqual([]);
  });
});

describe('optional continuity annotation migration', () => {
  it('parses legacy projects without reveal metadata or sceneContinuity', () => {
    const project = freshProject(['听雪院的第一段。', '第二段。']);
    let legacy: Project = { ...project, scenes: [], analysisHistory: [] };
    legacy = {
      ...legacy,
      analysisHistory: [{
        timestamp: 'old', chunkStartIdx: 0, chunkEndIdx: 2, success: true, errorMessage: null,
        sceneDisposition: 'unknown'
      }]
    };
    const parsed = ProjectSchema.parse(legacy);
    expect(parsed.analysisHistory[0].sceneContinuity).toBeUndefined();
    expect(parsed.scenes).toEqual([]);
  });
});
