import { selectMode, productionSummary, wantsMoreText } from '../../src/shared/reading-mode';
import { describe, expect, it } from 'vitest';
import {
  acceptReadingAsset,
  applyReadingPreparation,
  approveReadingPlan,
  getPreparationContext,
  getReadingAssetQueue,
  getReadingAssetSchedule,
  getReadingTaskKey,
  getReadingWindow,
  hasApprovedReadingPlan,
  readingSceneAdmission,
  selectReadingCharacters,
  requiredReadingBackgrounds,
  setReadingPaused,
  validateReadingWindow
} from '../../src/shared/reading-flow';
import {
  CharacterSchema,
  DialogueLineSchema,
  ProjectSchema,
  SceneSchema,
  VisualAssetMetaSchema
} from '../../src/shared/schema';
import type { ImageTarget, Project } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import {
  createGeneratedAsset,
  buildImagePrompt,
  getGenerationContext,
  updateCharacterDesign,
  updateVisualStyle
} from '../../src/shared/visual-workflow';
import {
  approvedBaseProject,
  approvedScene,
  approvedStyle,
  baseProject,
  DESIGN,
  designedCharacter,
  PNG_A,
  PNG_B,
  testCutout,
  withCharacter
} from '../helpers/visual-fixture';

function lines(count: number, text = (index: number) => `第 ${index} 段。`): string {
  return Array.from({ length: count }, (_, index) => text(index)).join('\n');
}

it('defers a missing dream background without losing the approved current scene or the source', () => {
  const project = planReadyProject('雨打窗户。\n她梦见走廊。\n门廊隐在远处。\n她醒了。');
  const secondary = SceneSchema.parse({ ...project.scenes[0], id: 'scene-9', location: '走廊',
    narrativeFrame: 'dream', paragraphStartIdx: 1, paragraphEndIdx: 4, prompt: '',
    evidenceRefs: [{ paragraphId: 'p-1', quote: '她梦见走廊' }] });
  const draft = { ...project, scenes: [...project.scenes, secondary],
    readingPlan: { ...project.readingPlan, status: 'draft' as const, startIdx: 0, endIdx: 4 } };
  expect(requiredReadingBackgrounds(draft, 0, 4).some(scene => scene.id === secondary.id)).toBe(true);
  expect(readingSceneAdmission(draft, 0, 4).issues.get(secondary.id)).toContain('提示词为空');
  const approved = ProjectSchema.parse(JSON.parse(JSON.stringify(approveReadingPlan(draft))));
  expect(approved.readingPlan.deferredSceneIds).toEqual([secondary.id]);
  expect(hasApprovedReadingPlan(approved)).toBe(true);
  expect(approved.novel).toEqual(draft.novel);
  expect(getReadingAssetQueue(approved, 0).filter(row => row.type === 'scene').map(row => row.id)).toEqual(['scene-1']);
  const target = { type: 'scene', id: secondary.id } as const;
  expect(() => acceptReadingAsset(approved, target, generationResult(approved, target, PNG_A))).toThrow(/未包含/);
});

it('projects the empty mountain scene without changing the draft and still rejects a positive figure', () => {
  const prompt = '远处山脊隐在薄雾中，不见建筑与人影。';
  const project = approvedScene(approvedBaseProject(), prompt);
  const positive = buildImagePrompt(project, { type: 'scene', id: 'scene-1' }).positive;
  expect(positive).toContain('不见建筑');
  expect(positive).not.toContain('人影');
  expect(project.scenes[0].prompt).toBe(prompt);
  for (const description of ['山坡上出现人影。', '不见建筑，树下有人影。', prompt + '山坡上出现人影。']) {
    const invalid = approvedScene(approvedBaseProject(), description);
    expect(() => buildImagePrompt(invalid, { type: 'scene', id: 'scene-1' })).toThrow(/人影/);
  }
});

it('keeps repaired backgrounds out of the queue until explicitly reconfirmed, even if marked approved', () => {
  const original = planReadyProject();
  const bad = { ...original, scenes: original.scenes.map(scene => ({ ...scene, prompt: '山坡上出现人影。' })) };
  const deferred = approveReadingPlan(bad);
  expect(deferred.readingPlan.sceneVersions).toEqual({});
  expect(deferred.readingPlan.sceneKeys).toEqual({});
  expect(deferred.readingPlan.deferredSceneIds).toEqual(['scene-1']);
  const repaired = { ...deferred, scenes: original.scenes };
  expect(hasApprovedReadingPlan(repaired)).toBe(true);
  expect(getReadingAssetQueue(repaired, 0).some(task => task.type === 'scene')).toBe(false);
  expect(getReadingAssetQueue(approveReadingPlan(repaired), 0).some(task => task.id === 'scene-1')).toBe(true);
  expect(hasApprovedReadingPlan({ ...repaired, readingPlan: { ...repaired.readingPlan, sceneVersions: { 'scene-1': 1 } } })).toBe(false);
});

it('skips a broken automatic closeup and leaves manual CGs outside the plan', () => {
  const original = planReadyProject();
  const cg = SceneSchema.parse({ ...original.scenes[0], type: 'illustration', id: 'scene-2', prompt: '' });
  const approved = approveReadingPlan({ ...original, scenes: [...original.scenes, cg, { ...cg, id: 'scene-3', closeup: true }] });
  expect(approved.readingPlan.deferredSceneIds).toEqual(['scene-3']);
  expect(approved.readingPlan.closeupVersions).toBeUndefined();
  expect(hasApprovedReadingPlan(approved)).toBe(true);
});

it('accepts a prepared range with no scene proposals without creating a background task', () => {
  const original = planReadyProject();
  const approved = approveReadingPlan({ ...original, scenes: [], readingPlan: { ...original.readingPlan, status: 'draft' } });
  expect(hasApprovedReadingPlan(approved)).toBe(true);
  expect(getReadingAssetQueue(approved, 0).every(task => task.type !== 'scene')).toBe(true);
});

function planReadyProject(text?: string): Project {
  let project = withCharacter(baseProject(text ?? lines(8)));
  project = approvedStyle(project);
  project = designedCharacter(project);
  project = approvedScene(project);
  project = {
    ...project,
    readingPlan: {
      status: 'draft',
      startIdx: 0,
      endIdx: 2,
      styleVersion: project.visualStyle.version,
      designVersions: {},
      sceneVersions: {},
      autoContinue: true,
      paused: false,
      approvedAt: null
    }
  };
  return approveReadingPlan(project);
}

function addDialogue(project: Project, paragraphIdx: number, speakerId: string, emotion: string): Project {
  const line = DialogueLineSchema.parse({
    paragraphId: `p-${paragraphIdx}`, speakerId, speakerName: null, emotion,
    isNarration: false, isInternalThought: false
  });
  return { ...project, dialogueLines: [...project.dialogueLines, line].sort((a, b) =>
    Number(a.paragraphId.slice(2)) - Number(b.paragraphId.slice(2))) };
}

function generationResult(project: Project, target: ImageTarget, dataUrl: string) {
  const asset = createGeneratedAsset(project, target, dataUrl, '测试生成');
  // base/expression/pose 在采用前必须携带有效透明副本；场景/参考图不需要。
  if (target.type === 'character' && (target.kind === 'base' || target.kind === 'expression' || target.kind === 'pose')) {
    asset.cutout = testCutout(dataUrl);
  }
  return {
    dataUrl,
    projectId: project.id,
    targetId: target.id,
    contextToken: getGenerationContext(project, target),
    kind: asset.meta!.kind,
    requestId: 'test-request',
    asset,
    ...(target.expression ? { expression: target.expression } : {}),
    ...(target.pose ? { pose: target.pose } : {})
  };
}

function addCompleteCharacter(project: Project, id: string, name: string, evidence = 'p-3'): Project {
  const character = CharacterSchema.parse({
    id,
    name,
    aliases: [],
    appearanceFacts: [{ description: `${name}穿着与原文一致的服装`, evidenceParagraphIds: [evidence] }],
    visualSuggestions: [],
    unknowns: [],
    prompt: '',
    visualDesign: DESIGN
  });
  return { ...project, characters: [...project.characters, character] };
}

describe('schema migration', () => {
  it('defaults readingPlan and optional approvalMode without disturbing old projects', () => {
    const legacy = JSON.parse(JSON.stringify(createProject('甲\n乙', '旧项目', 'utf-8')));
    delete legacy.readingPlan;
    const parsed = ProjectSchema.parse(legacy);
    expect(parsed.readingPlan).toEqual({
      status: 'empty', startIdx: 0, endIdx: 0, styleVersion: 0,
      designVersions: {}, sceneVersions: {}, sceneKeys: {}, autoContinue: true,
      paused: false, approvedAt: null
    });
    expect(VisualAssetMetaSchema.parse({ id: 'legacy' }).approvalMode).toBeUndefined();
    expect(VisualAssetMetaSchema.parse({ id: 'new', approvalMode: 'reading-plan' }).approvalMode)
      .toBe('reading-plan');
    expect(ProjectSchema.parse({ ...parsed, schemaVersion: 1 }).readingPlan.status).toBe('empty');
  });
});

describe('getReadingWindow', () => {
  it('uses the current reading position and caps at 50 paragraphs without altering text', () => {
    const project = createProject(lines(100), '窗口测试', 'utf-8');
    project.readingProgress = { paragraphIdx: 10, timestamp: null };
    const original = JSON.stringify(project.novel);
    expect(getReadingWindow(project)).toEqual({ startIdx: 10, endIdx: 60 });
    expect(getReadingWindow(project, 52)).toEqual({ startIdx: 52, endIdx: 100 });
    expect(JSON.stringify(project.novel)).toBe(original);
    expect(project.novel.paragraphs[59].text).toBe('第 59 段。');
  });

  it('caps the window by the 24000 character budget', () => {
    const project = createProject(lines(60, () => '雨'.repeat(500)), '长段落', 'utf-8');
    const window = getReadingWindow(project, 0);
    expect(window.startIdx).toBe(0);
    expect(window.endIdx).toBe(48);
    expect(validateReadingWindow(project, 0, 48).endIdx).toBe(48);
    expect(() => validateReadingWindow(project, 0, 49)).toThrow(/24000/);
  });

  it('keeps a long paragraph as one source paragraph for analysis fragmentation', () => {
    const project = createProject('x'.repeat(5001), '过长', 'utf-8');
    expect(getReadingWindow(project, 0)).toEqual({ startIdx: 0, endIdx: 1 });
    expect(() => validateReadingWindow(project, 0, 2)).toThrow(/无效阅读范围/);
    expect(validateReadingWindow(project, 0, 1)).toEqual({ startIdx: 0, endIdx: 1 });
    expect(() => validateReadingWindow(project, -1, 1)).toThrow(/无效阅读范围/);
  });

  it('returns an empty window past the end without fabricating text', () => {
    const project = createProject(lines(3), '结尾', 'utf-8');
    expect(getReadingWindow(project, 3)).toEqual({ startIdx: 3, endIdx: 3 });
    expect(() => validateReadingWindow(project, 3, 3)).toThrow(/无效阅读范围/);
  });
});

describe('preparation context', () => {
  it('preserves the context across IPC key reordering after adopting a generated scene', () => {
    const draft = planReadyProject();
    const target = { type: 'scene', id: 'scene-1', kind: 'base' } as const;
    const result = generationResult(draft, target, PNG_A);
    result.asset.meta!.promptTemplateVersion = 'fixture-v1';
    const accepted = acceptReadingAsset(draft, target, result);
    const parsed = ProjectSchema.parse(accepted);
    expect(getPreparationContext(accepted)).toEqual(getPreparationContext(parsed));
    parsed.scenes[0].image!.meta!.promptTemplateVersion = 'fixture-v2';
    expect(getPreparationContext(accepted)).not.toEqual(getPreparationContext(parsed));
  });

  it('ignores readingProgress and updatedAt but includes source, assets, style and consent', () => {
    let project = planReadyProject();
    const token = getPreparationContext(project);
    const readForward: Project = {
      ...project,
      readingProgress: { paragraphIdx: 3, timestamp: '2026-01-01T00:00:00.000Z' },
      updatedAt: '2030-01-01T00:00:00.000Z'
    };
    expect(getPreparationContext(readForward)).toBe(token);

    const styleChanged = updateVisualStyle(project, { palette: '完全不同的暖色调' });
    expect(getPreparationContext(styleChanged)).not.toBe(token);

    const withImage: Project = {
      ...project,
      characters: project.characters.map(character => ({ ...character, basePortrait: { dataUrl: PNG_A } }))
    };
    const otherImage: Project = {
      ...project,
      characters: project.characters.map(character => ({ ...character, basePortrait: { dataUrl: PNG_B } }))
    };
    expect(getPreparationContext(withImage)).not.toBe(getPreparationContext(otherImage));
  });
});

describe('selectReadingCharacters', () => {
  it('selects only characters referenced in the window, in stable source order', () => {
    const project = createProject(lines(20), '选角', 'utf-8');
    const characters = [
      CharacterSchema.parse({
        id: 'char-a', name: '证据角色',
        appearanceFacts: [{ description: '黑发', evidenceParagraphIds: ['p-5'] }]
      }),
      CharacterSchema.parse({ id: 'char-b', name: '场景角色' }),
      CharacterSchema.parse({ id: 'char-c', name: '对话角色' }),
      CharacterSchema.parse({
        id: 'char-d', name: '未来角色',
        appearanceFacts: [{ description: '黑发', evidenceParagraphIds: ['p-15'] }]
      })
    ];
    let projectWithCast: Project = { ...project, characters };
    projectWithCast = {
      ...projectWithCast,
      scenes: [SceneSchema.parse({
        id: 'scene-1', paragraphStartIdx: 2, paragraphEndIdx: 4,
        presentCharacters: ['char-b'], prompt: ''
      })],
      dialogueLines: [DialogueLineSchema.parse({
        paragraphId: 'p-4', speakerId: 'char-c', speakerName: '对话角色',
        emotion: '平静', isNarration: false, isInternalThought: false
      })]
    };
    expect(selectReadingCharacters(projectWithCast, 0, 10).map(character => character.id))
      .toEqual(['char-b', 'char-c', 'char-a']);
    expect(selectReadingCharacters(projectWithCast, 0, 2).map(character => character.id))
      .toEqual([]);
    expect(selectReadingCharacters(projectWithCast, 12, 20).map(character => character.id))
      .toEqual(['char-d']);
  });

  it('does not turn a mention-only character into a portrait requirement when its mention falls outside the window', () => {
    const project = createProject(lines(20, index => index === 1 ? '她提到了二伢子。'
      : index === 15 ? '二伢子走进来。' : `第 ${index} 段。`), '提及范围', 'utf-8');
    const character = CharacterSchema.parse({ id: 'char-mention', name: '二伢子' });
    const scoped: Project = {
      ...project,
      characters: [character],
      scenes: [SceneSchema.parse({
        id: 'scene-1', paragraphStartIdx: 10, paragraphEndIdx: 14,
        presentCharacters: [character.id], prompt: ''
      })],
      storyState: {
        facts: [], identities: [{
          characterId: character.id, presence: 'mentioned', provisional: false,
          evidence: { paragraphId: 'p-1', quote: '她提到了二伢子' }, appearance: []
        }], windows: [], conflicts: []
      }
    };
    // The mention is in p-1, while the scene overlaps p-10–p-13. The
    // window-local selector must not promote it to a visible character.
    expect(selectReadingCharacters(scoped, 10, 18).map(item => item.id)).toEqual([]);
    // A genuine present identity elsewhere makes the character eligible when
    // a scene actually references them in this window.
    const present: Project = { ...scoped, storyState: {
      ...scoped.storyState!,
      identities: [{ ...scoped.storyState!.identities[0], presence: 'present', evidence: { paragraphId: 'p-15', quote: '二伢子走进来' } }]
    } };
    expect(selectReadingCharacters(present, 10, 18).map(item => item.id)).toEqual([character.id]);
  });
});

describe('applyReadingPreparation', () => {
  it('extends a reviewed background range without replacing its prompt or visual assets', () => {
    const current = planReadyProject('她坐在书房。\n　\n书房里依然安静。');
    const original = SceneSchema.parse({ ...current.scenes[0], paragraphStartIdx: 0, paragraphEndIdx: 1,
      evidenceRefs: [{ paragraphId: 'p-0', quote: '书房' }], image: { dataUrl: PNG_A },
      imageArchive: [{ dataUrl: PNG_B }] });
    current.scenes = [original];
    const project = { ...current, scenes: [{ ...original, paragraphEndIdx: 3, image: null, imageArchive: [] }] };
    const applied = applyReadingPreparation(current, {
      projectId: current.id, contextToken: getPreparationContext(current), project, startIdx: 0, endIdx: 3
    });
    expect(applied.scenes).toEqual([{ ...original, paragraphEndIdx: 3 }]);
    expect(applied.readingPlan.status).toBe('draft');
  });

  it('never self-approves, preserves approved style/design, source, reading progress and imagery', () => {
    let current = planReadyProject();
    current = {
      ...current,
      readingProgress: { paragraphIdx: 3, timestamp: '2026-01-01T00:00:00.000Z' },
      characters: current.characters.map(character => ({ ...character, basePortrait: { dataUrl: PNG_A } })),
      scenes: current.scenes.map(scene => scene.id === 'scene-1'
        ? {
            ...scene,
            image: { dataUrl: PNG_A, meta: { id: 'scene-current', kind: 'base', status: 'approved', styleVersion: current.visualStyle.version, designVersion: 0, baseId: null, referenceId: null, createdAt: '', prompt: '', promptVersion: scene.promptVersion } },
            imageArchive: [{ dataUrl: PNG_B }]
          }
        : scene)
    };
    const incoming: Project = ProjectSchema.parse({
      ...JSON.parse(JSON.stringify(current)),
      readingProgress: { paragraphIdx: 0, timestamp: null },
      updatedAt: '1999-01-01T00:00:00.000Z',
      readingPlan: { ...current.readingPlan, status: 'approved', approvedAt: '1999-01-01T00:00:00.000Z' },
      visualStyle: { ...current.visualStyle, notes: '模型试图覆盖已审核风格' },
      characters: current.characters.map(character => ({
        ...character,
        visualDesign: { ...character.visualDesign, face: '模型试图覆盖已审核设计' },
        basePortrait: { dataUrl: PNG_B }
      }))
    });
    const result = {
      projectId: current.id,
      contextToken: getPreparationContext(current),
      project: incoming,
      startIdx: 0,
      endIdx: 2
    };
    const applied = applyReadingPreparation(current, result);
    expect(applied.readingProgress.paragraphIdx).toBe(3);
    expect(applied.readingPlan.status).toBe('draft');
    expect(applied.readingPlan.approvedAt).toBeNull();
    expect(hasApprovedReadingPlan(applied)).toBe(false);
    expect(JSON.stringify(applied.novel)).toBe(JSON.stringify(current.novel));
    expect(applied.visualStyle.status).toBe('approved');
    expect(applied.visualStyle.notes).toBe(current.visualStyle.notes);
    expect(applied.characters[0].visualDesign.status).toBe('approved');
    expect(applied.characters[0].visualDesign.face).toBe(current.characters[0].visualDesign.face);
    expect(applied.characters[0].basePortrait?.dataUrl).toBe(PNG_A);
    expect(applied.scenes[0].image?.dataUrl).toBe(PNG_A);
    expect(applied.scenes[0].imageArchive[0].dataUrl).toBe(PNG_B);
  });

  it('rejects stale contexts and mismatched projects/sources', () => {
    const current = planReadyProject();
    const result = {
      projectId: current.id,
      contextToken: getPreparationContext(current),
      project: JSON.parse(JSON.stringify(current)),
      startIdx: 0,
      endIdx: 2
    };
    const changed = updateVisualStyle(current, { palette: '在准备期间被修改' });
    expect(() => applyReadingPreparation(changed, result))
      .toThrow(/过期/);
    expect(() => applyReadingPreparation(current, { ...result, projectId: 'proj-other' }))
      .toThrow(/其他项目/);
    const wrongSource = JSON.parse(JSON.stringify(result.project));
    wrongSource.novel.paragraphs[0].text = '被篡改的原文';
    expect(() => applyReadingPreparation(current, { ...result, project: wrongSource }))
      .toThrow(/原文/);
  });

  it('prepares the next window as a draft and preserves prior approved settings', () => {
    const current = planReadyProject();
    const incoming = JSON.parse(JSON.stringify(current)) as Project;
    const withNewCast: Project = addCompleteCharacter(
      { ...incoming, scenes: incoming.scenes }, 'char-b', '新角色', 'p-3'
    );
    const newScene = SceneSchema.parse({
      id: 'scene-2', paragraphStartIdx: 2, paragraphEndIdx: 6,
      summary: '新窗口场景', location: '院落', timeOfDay: '午后',
      prompt: '场景背景：午后的安静院落，木门与院墙围绕，光线柔和。纯环境空镜。', promptStatus: 'unreviewed',
      presentCharacters: ['char-b'],
      environment: {
        description: '午后的安静院落，木门与院墙围绕',
        layout: '院落围合，前景地面开阔',
        camera: '平视中景广角，前景干净，为人物立绘保留空间',
        objects: ['木门', '院墙', '石阶'],
        ambient: '午后安静温暖',
        timeOfDay: '午后',
        lighting: '柔和自然光',
        weather: '晴',
        materials: ['木材', '青石'],
        inferredAdditions: []
      }
    });
    const result = {
      projectId: current.id,
      contextToken: getPreparationContext(current),
      project: ProjectSchema.parse({
        ...withNewCast,
        scenes: [...withNewCast.scenes, newScene]
      }),
      startIdx: 2,
      endIdx: 6
    };
    const extended = applyReadingPreparation(current, result);
    expect(extended.readingPlan.status).toBe('draft');
    expect(extended.readingPlan.startIdx).toBe(2);
    expect(extended.readingPlan.endIdx).toBe(6);
    expect(extended.readingPlan.approvedAt).toBeNull();
    expect(extended.visualStyle.status).toBe('approved');
    expect(extended.visualStyle.notes).toBe(current.visualStyle.notes);
    const newCharacter = extended.characters.find(character => character.id === 'char-b')!;
    expect(newCharacter.visualDesign.status).toBe('unreviewed');
    expect(extended.scenes.find(scene => scene.id === 'scene-2')!.promptStatus).toBe('unreviewed');
    expect(hasApprovedReadingPlan(extended)).toBe(false);
  });


});

describe('approveReadingPlan and consent invalidation', () => {
  it('rejects incomplete styles/designs/scenes and approves only the prepared window', () => {
    const incompleteStyleProject = {
      ...planReadyProject(),
      visualStyle: { ...planReadyProject().visualStyle, rendering: '' },
      readingPlan: { ...planReadyProject().readingPlan, status: 'draft' as const, approvedAt: null }
    };
    expect(() => approveReadingPlan(incompleteStyleProject)).toThrow(/尚未完整/);

    const notesEmptyProject = {
      ...planReadyProject(),
      visualStyle: { ...planReadyProject().visualStyle, notes: '', status: 'approved' },
      readingPlan: { ...planReadyProject().readingPlan, status: 'draft' as const, approvedAt: null }
    };
    expect(() => approveReadingPlan(notesEmptyProject)).not.toThrow();

    const futureCharacter = CharacterSchema.parse({
      id: 'char-future', name: '未来角色',
      visualDesign: { ...DESIGN, face: '', status: 'unreviewed', version: 0 }
    });
    const withFuture = {
      ...planReadyProject(),
      characters: [...planReadyProject().characters, futureCharacter],
      readingPlan: { ...planReadyProject().readingPlan, status: 'draft' as const, approvedAt: null }
    };
    const approved = approveReadingPlan(withFuture);
    expect(approved.characters.find(character => character.id === 'char-future')!.visualDesign.status)
      .toBe('unreviewed');
  });

  it('invalidates style and scene consent, and pauses only the changed character', () => {
    const project = planReadyProject();
    expect(hasApprovedReadingPlan(project)).toBe(true);
    expect(hasApprovedReadingPlan(updateVisualStyle(project, { notes: '只更新审核记录，不参与生图' }))).toBe(true);
    expect(hasApprovedReadingPlan(updateCharacterDesign(project, 'char-a', { designNotes: '只更新审核记录，不参与生图' }))).toBe(true);
    expect(hasApprovedReadingPlan(updateVisualStyle(project, { palette: '暖黄与朱红' }))).toBe(false);
    const target = { type: 'character', id: 'char-a', kind: 'base' } as const;
    const stale = generationResult(project, target, PNG_A);
    const edited = updateCharacterDesign(project, 'char-a', { hair: '更短的黑发' });
    expect(hasApprovedReadingPlan(edited)).toBe(true);
    expect(getReadingAssetQueue(edited)).toEqual([{ type: 'scene', id: 'scene-1', kind: 'base' }]);
    expect(() => acceptReadingAsset(edited, target, stale)).toThrow(/该角色的当前立绘需要重新确认/);
    expect(hasApprovedReadingPlan({
      ...project,
      scenes: project.scenes.map(scene => ({ ...scene, prompt: scene.prompt + '，改为夜晚', promptVersion: scene.promptVersion + 1, promptStatus: 'edited' }))
    })).toBe(false);
    expect(hasApprovedReadingPlan({
      ...project,
      readingProgress: { paragraphIdx: 3, timestamp: null }
    })).toBe(true);
    expect(hasApprovedReadingPlan(setReadingPaused(project, true))).toBe(true);
  });
});

describe('reading asset queue', () => {
  function queueProject(text?: string): Project {
    let project = withCharacter(baseProject(text ?? lines(8)));
    project = approvedStyle(project);
    project = designedCharacter(project);
    project = approvedScene(project);
    project = addDialogue(project, 1, 'char-a', '开心');
    project = addDialogue(project, 6, 'char-a', '悲伤');
    project = {
      ...project,
      readingPlan: {
        status: 'draft', startIdx: 0, endIdx: 2, styleVersion: project.visualStyle.version,
        designVersions: {}, sceneVersions: {}, autoContinue: true, paused: false, approvedAt: null
      }
    };
    return approveReadingPlan(project);
  }

  it('separates full text approval from distant image authorization', () => {
    const base = queueProject(lines(50));
    const far = SceneSchema.parse({ ...base.scenes[0], id: 'scene-42', location: '雨中操场',
      locationAuthority: 'manual', paragraphStartIdx: 41, paragraphEndIdx: 48,
      evidenceRefs: [{ paragraphId: 'p-41', quote: '第 41 段。' }] });
    const closeup = SceneSchema.parse({ ...far, id: 'scene-43', type: 'illustration', closeup: true,
      prompt: '一把钥匙放在石头上，雨后柔光。' });
    const full = approveReadingPlan({ ...base, scenes: [...base.scenes, far, closeup],
      readingPlan: { ...base.readingPlan, endIdx: 50 } });
    const continuous = selectMode(full, 'continuous');
    expect(getReadingAssetQueue(continuous).every(item => item.id !== far.id && item.id !== closeup.id)).toBe(true);
    const draft = selectMode(continuous, 'production');
    expect(getReadingAssetQueue(draft)).toHaveLength(0);
    const approved = approveReadingPlan(draft, false);
    const targets = getReadingAssetQueue(approved);
    expect(targets.map(item => item.id)).toEqual(expect.arrayContaining([far.id, closeup.id]));
    expect(productionSummary(draft)?.total).toBe(targets.length);
    expect(getReadingAssetQueue(selectMode(approved, 'instant')).map(t => t.id)).not.toContain(far.id);
    expect(getReadingAssetQueue(selectMode(approved, 'text'))).toEqual([]);
    expect(getReadingAssetQueue(continuous, 39).map(t => t.id)).toContain(far.id);
    expect(approved.readingProgress).toEqual(base.readingProgress);
    expect(approved.novel).toEqual(base.novel);
  });

  it('prepares approved distant art only with explicit scope and reorders on a jump', () => {
    const base = addDialogue(addCompleteCharacter(queueProject(lines(100).replace('第 70 段。','第 70 段。陈平说：“到了。”')), 'char-future', '陈平', 'p-69'), 70, 'char-future', '平静');
    const far = SceneSchema.parse({ ...base.scenes[0], id: 'scene-70', location: '图书馆',
      locationAuthority: 'manual', presentCharacters: ['char-future'], paragraphStartIdx: 70, paragraphEndIdx: 75,
      evidenceRefs: [{ paragraphId: 'p-70', quote: '第 70 段。' }] });
    const detail = SceneSchema.parse({ ...far, id: 'scene-71', type: 'illustration', closeup: true,
      prompt: '一把钥匙放在石头上，雨后柔光。' });
    const pending = { ...base, scenes: [...base.scenes, far, detail], readingMode: 'continuous' as const };
    const full = approveReadingPlan({ ...pending, readingPlan: { ...base.readingPlan, endIdx: 100 } });
    const enabled = selectMode(full, 'continuous', 'all');
    const expected = [far.id, 'char-future', detail.id];
    const ids = (p: Project) => getReadingAssetQueue(p).map(task => task.id);
    expect(ids(full)).not.toContain(far.id);
    expect(ids(ProjectSchema.parse(JSON.parse(JSON.stringify(enabled))))).toEqual(expect.arrayContaining(expected));
    expect(ids(selectMode(enabled, 'instant'))).not.toContain(far.id);
    expect(ids(selectMode(enabled, 'text'))).toEqual([]);
    expect(ids(selectMode(pending, 'continuous', 'all'))).not.toContain(far.id);
    expect(getReadingAssetQueue(enabled, 0, 20)).toEqual(getReadingAssetQueue(full));
    const jumped = { ...enabled, readingProgress: { paragraphIdx: 70, timestamp: null } };
    const schedule = getReadingAssetSchedule(jumped);
    expect(schedule.slice(0, 3).map(item => item.target.id)).toEqual(expected);
    expect(schedule.slice(0, 3).every(item => item.zone === 'current')).toBe(true);
    expect(schedule.at(-1)?.zone).toBe('backlog');
    expect(ids(jumped).sort()).toEqual(ids(enabled).sort());
    expect(ids({ ...enabled, readingPlan: { ...enabled.readingPlan, status: 'draft' } })).toHaveLength(0);
  });

  it('limits unattended analysis to the selected policy', () => {
    const project = queueProject(lines(50));
    const far = { ...project, readingPlan: { ...project.readingPlan, endIdx: 30 } };
    expect(wantsMoreText(far)).toBe(false);
    expect(wantsMoreText(selectMode(far, 'instant'))).toBe(false);
    expect(wantsMoreText(selectMode(far, 'continuous'))).toBe(true);
    expect(wantsMoreText(selectMode(far, 'text'))).toBe(false);
  });

  it('queues scenes and base portraits without adding expression jobs for emotional dialogue', () => {
    let project = queueProject(lines(8).replace('第 1 段。','林溪说：“快看。”'));
    const first = getReadingAssetQueue(project, 0, 2);
    expect(first).toEqual([
      { type: 'scene', id: 'scene-1', kind: 'base' },
      { type: 'character', id: 'char-a', kind: 'base' }
    ]);
    expect(first.some(target => target.kind === 'expression')).toBe(false);

    const baseTarget: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    project = acceptReadingAsset(project, baseTarget, generationResult(project, baseTarget, PNG_A));
    expect(project.characters[0].basePortrait?.meta?.approvalMode).toBe('reading-plan');
    expect(getReadingAssetQueue(project, 0, 2)).toEqual([{ type: 'scene', id: 'scene-1', kind: 'base' }]);
  });

  it('never queues distant/future cast, optional poses, or duplicate targets', () => {
    let project = withCharacter(baseProject(lines(40).replace('第 1 段。','林溪说：“在这里。”'))) as Project;
    project = approvedStyle(project);
    project = designedCharacter(project, 'char-a');
    const farCharacter = CharacterSchema.parse({
      id: 'char-far', name: '远处角色',
      appearanceFacts: [{ description: '远处站着', evidenceParagraphIds: ['p-39'] }],
      visualDesign: DESIGN
    });
    project = { ...project, characters: [...project.characters, farCharacter] };
    project = approvedScene(project);
    project = {
      ...project,
      readingPlan: {
        status: 'draft', startIdx: 0, endIdx: 2, styleVersion: project.visualStyle.version,
        designVersions: {}, sceneVersions: {}, autoContinue: true, paused: false, approvedAt: null
      }
    };
    project = approveReadingPlan(project);
    const queue = getReadingAssetQueue(project, 0, 2);
    expect(queue).toHaveLength(2);
    expect(queue.some(target => target.id === 'char-far')).toBe(false);
    expect(queue.some(target => target.pose !== undefined || target.type === 'scene' && target.kind !== 'base' && target.kind !== undefined)).toBe(false);
    expect(new Set(queue.map(target => JSON.stringify(target))).size).toBe(queue.length);
  });

  it('preserves replaced images in archives while auto-adopting approved results', () => {
    let project = queueProject();
    const sceneTarget: ImageTarget = { type: 'scene', id: 'scene-1' };
    project = acceptReadingAsset(project, sceneTarget, generationResult(project, sceneTarget, PNG_A));
    expect(project.scenes[0].image?.dataUrl).toBe(PNG_A);
    project = acceptReadingAsset(project, sceneTarget, generationResult(project, sceneTarget, PNG_B));
    expect(project.scenes[0].image?.dataUrl).toBe(PNG_B);
    expect(project.scenes[0].imageArchive.some(asset => asset.dataUrl === PNG_A)).toBe(true);
    expect(project.scenes[0].image?.meta?.approvalMode).toBe('reading-plan');
  });

  it('rejects automatic adoption of expression jobs and jobs without consent', () => {
    let project = queueProject();
    const baseTarget: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    project = acceptReadingAsset(project, baseTarget, generationResult(project, baseTarget, PNG_A));
    const expression: ImageTarget = { type: 'character', id: 'char-a', kind: 'expression', expression: 'happy', reference: 'base' };
    expect(() => acceptReadingAsset(project, expression, generationResult(project, expression, PNG_A)))
      .toThrow(/角色表情生成已暂停/);
    const draft = {
      ...project,
      readingPlan: { ...project.readingPlan, status: 'draft' as const, approvedAt: null }
    };
    expect(() => acceptReadingAsset(draft, baseTarget, generationResult(draft, baseTarget, PNG_A)))
      .toThrow(/尚未确认/);
  });

  it('computes deterministic, context-sensitive task keys', () => {
    const project = queueProject();
    const base: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    const expression: ImageTarget = { type: 'character', id: 'char-a', kind: 'expression', expression: 'happy', reference: 'base' };
    expect(getReadingTaskKey(project, base)).toBe(getReadingTaskKey(project, { ...base }));
    expect(getReadingTaskKey(project, base)).not.toBe(getReadingTaskKey(project, expression));
    expect(getReadingTaskKey(project, base)).toContain('ctx1:');
    expect(getReadingTaskKey(updateVisualStyle(project, { palette: '不同配色' }), base))
      .not.toBe(getReadingTaskKey(project, base));
  });
});

describe('reading plan round trips', () => {
  it('keeps complete projects valid after approval and persisted schema parsing', () => {
    const project = planReadyProject();
    const parsed = ProjectSchema.parse(project);
    expect(parsed.readingPlan.status).toBe('approved');
    expect(parsed.readingPlan.designVersions['char-a']).toBe(project.characters[0].visualDesign.version);
    expect(parsed.readingPlan.sceneVersions['scene-1']).toBe(project.scenes[0].promptVersion);
    expect(getReadingWindow(parsed, 0).endIdx).toBe(parsed.novel.paragraphs.length);
  });
});

it('keeps old authorizations scoped while requiring new locative entries on the next approval', () => {
  const draft = planReadyProject('她走进江南小巷。\n会议室内，大家都到了。\n讨论开始。');
  const project = approveReadingPlan({ ...draft, scenes: [{ ...draft.scenes[0],
    evidenceRefs: [{ paragraphId: 'p-0', quote: '她走进江南小巷' }] }] });
  const scene = SceneSchema.parse({ ...project.scenes[0], id: 'scene-9', location: '会议室',
    narrativeFrame: 'current', paragraphStartIdx: 1, paragraphEndIdx: 2, prompt: '',
    evidenceRefs: [{ paragraphId: 'p-1', quote: '会议室内' }] });
  const restored = ProjectSchema.parse({ ...project, scenes: [...project.scenes, scene],
    readingPlan: { ...project.readingPlan, backgroundRuleVersion: undefined } });
  expect(hasApprovedReadingPlan(restored)).toBe(true);
  expect(getReadingAssetQueue(restored, 0).some(target => target.id === scene.id)).toBe(false);
  const renewed = ProjectSchema.parse(approveReadingPlan(restored));
  expect(hasApprovedReadingPlan(renewed)).toBe(true);
  expect(renewed.readingPlan.deferredSceneIds).toContain(scene.id);
  expect(hasApprovedReadingPlan({ ...renewed, readingPlan: { ...renewed.readingPlan, deferredSceneIds: [] } })).toBe(false);
});
