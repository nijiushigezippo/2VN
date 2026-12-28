import { describe, expect, it } from 'vitest';
import type { ImageTarget, Project } from '../../src/shared/schema';
import {
  IMAGE_PROMPT_TEMPLATE_VERSION,
  STYLE_ALIAS_BY_TYPE,
  inspectUiContamination,
  projectLegacyImagePositive,
  resolveImagePromptTypeAlias,
  validateImagePrompt,
  type ImagePromptSpec
} from '../../src/shared/image-prompt';
import {
  buildAssetPrompt,
  buildEventCgPrompt,
  buildImagePrompt,
  buildUiAssetPrompt,
  previewBasePortraitPrompt,
  getGenerationBlockReason
} from '../../src/shared/visual-workflow';
import {
  buildEnvironmentPrompt,
  environmentUiContaminationProblems,
  isSceneBackgroundPlanReady
} from '../../src/shared/scene-environment';
import {
  approvedBaseProject,
  approvedScene
} from '../helpers/visual-fixture';

const UI_WORDS = /对话框|对话文字|对话气泡|对白框|文字框|文本框|字幕|立绘|游戏UI|游戏界面|界面元素|截图|屏幕截图/;

function withSceneEnvironment(project: Project, patch: Record<string, unknown>): Project {
  return {
    ...project,
    scenes: project.scenes.map(scene => ({
      ...scene,
      environment: { ...(scene.environment ?? {
        description: '', layout: '', camera: '', objects: [], ambient: '',
        timeOfDay: '', lighting: '', weather: '', materials: [], inferredAdditions: []
      }), ...patch }
    }))
  };
}

describe('image prompt spec contract', () => {
  it('exports a split positive/negative spec and keeps buildAssetPrompt as the positive string', () => {
    const project = approvedScene(approvedBaseProject());
    const target: ImageTarget = { type: 'scene', id: 'scene-1' };
    const spec = buildImagePrompt(project, target);
    expect(Object.keys(spec).sort()).toEqual(['negative', 'positive', 'type', 'version']);
    expect(spec.type).toBe('background');
    expect(spec.version).toBe(IMAGE_PROMPT_TEMPLATE_VERSION);
    expect(spec.positive).not.toMatch(UI_WORDS);
    expect(spec.negative).toContain('对话框');
    expect(spec.negative).toContain('人物');
    expect(buildAssetPrompt(project, target)).toBe(spec.positive);
  });

  it('maps character/expression/pose targets to their distinct spec types', () => {
    const project = approvedBaseProject();
    expect(buildImagePrompt(project, { type: 'character', id: 'char-a', kind: 'base' }).type).toBe('character');
    expect(buildImagePrompt(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    }).type).toBe('expression');
    expect(buildImagePrompt(project, {
      type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting'
    }).type).toBe('pose');
  });
});

describe('portrait style isolation', () => {
  it('keeps the medium and palette but not subjects from global style in any reusable portrait', () => {
    const project = approvedScene(approvedBaseProject(), '雪地和走廊的灯光');
    Object.assign(project.visualStyle, {
      genre: '暴雪中的悬疑故事', region: '雨中的小镇', era: '冬季',
      rendering: '写实数字绘画，雪景与走廊使用纵深构图，室内窗外有雨滴',
      palette: '冷灰、雪白、铁青、暗蓝为主，整体低饱和度',
      lighting: '雪地反光，室内顶灯，烛火',
      texture: '雪粒粗粝、衣物纤维真实，胶片质感，falling snowflakes, rain drops, foggy street'
    });
    const before = JSON.stringify(project);
    for (const kind of ['base', 'front', 'side', 'back', 'face', 'pose', 'expression'] as const) {
      const spec = buildImagePrompt(project, { type: 'character', id: 'char-a', kind,
        ...(kind === 'pose' ? { pose: 'sitting' as const } : {}),
        ...(kind === 'expression' ? { expression: 'happy' as const } : {}) });
      expect(spec.positive).not.toMatch(/雪|走廊|雨|室内|窗外|顶灯|烛火|snow|rain|foggy/i);
      expect(spec.positive).toMatch(/写实数字绘画.*冷灰.*纯白.*暗蓝.*胶片质感/);
      if (kind === 'base') expect(spec).toEqual(previewBasePortraitPrompt(project, 'char-a'));
    }
    expect(buildImagePrompt(project, { type: 'scene', id: 'scene-1' }).positive).toContain('雪地');
    expect(JSON.stringify(project)).toBe(before);
  });

  it('preserves appearance facts and explicit user choices, including snow on this individual', () => {
    const project = approvedBaseProject();
    project.visualStyle.texture = '窗外飘雪，细腻笔触';
    project.characters[0].visualDesign.portraitPrompt = '雪白长发，蓝色衣领上有一片雪花。';
    project.characters[0].appearanceFacts = [{ description: '睫毛沾了细雪', evidenceParagraphIds: ['p-0'] }];
    const { positive } = buildImagePrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
    expect(positive).toContain('睫毛沾了细雪');
    expect(positive).toContain('雪白长发，蓝色衣领上有一片雪花');
    expect(positive).not.toContain('窗外飘雪');
  });
});

describe('background positive stays pure and legacy layout is projected only', () => {
  it.each([
    '平视中景广角，小院门位于画面右侧，左侧与下方保留立绘和对话空间',
    '画面下方预留对话框区域',
    '为底部对话框留白'
  ])('projects the bound legacy layout phrase %s while preserving factual text', phrase => {
    const base = approvedScene(approvedBaseProject());
    const project = withSceneEnvironment(base, { camera: phrase, layout: '为底部对话框留白，前景干净' });
    const scene = project.scenes[0];
    expect(isSceneBackgroundPlanReady(project, scene)).toBe(true);
    // 生成投影使用环境数据构造的已审核背景提示词，存储字段保持旧值。
    const approved: Project = {
      ...project,
      scenes: project.scenes.map(item => ({
        ...item,
        prompt: buildEnvironmentPrompt(item.environment!),
        promptStatus: 'approved' as const
      }))
    };
    const spec = buildImagePrompt(approved, { type: 'scene', id: scene.id });
    expect(spec.positive).not.toMatch(UI_WORDS);
    expect(spec.positive).toContain('前景干净');
    // 存储字段不被改写。
    expect(scene.environment?.camera).toBe(phrase);
  });

  it('ignores the exact legacy built-in suffix but keeps adjacent environment text', () => {
    const legacy = '场景背景：安静的庭院，木桌摆在屋檐下。画面为纯环境空镜，不出现人物、人物剪影或可识别人形；前景干净，为人物立绘与对话保留可读空间，该留白区域不绘制对话框、文字或字幕。高质量。';
    const projected = projectLegacyImagePositive(legacy);
    expect(projected.text).toContain('安静的庭院');
    expect(projected.text).toContain('木桌摆在屋檐下');
    expect(projected.text).not.toMatch(UI_WORDS);
    expect(projected.ignored.length).toBeGreaterThan(0);
  });

  it('ignores the exact legacy visual-novel camera/layout boilerplate from the audit', () => {
    const legacy = '镜头采用视觉小说常用的平视广角或中景广角，为人物立绘和对话预留空间。';
    const projected = projectLegacyImagePositive(legacy);
    expect(projected.text).not.toMatch(UI_WORDS);
    expect(projected.text).not.toContain('视觉小说');
    expect(projected.ignored.length).toBeGreaterThan(0);
  });
});

describe('explicit or ambiguous UI requests block with actionable reasons', () => {
  it('blocks a free/manual scene prompt that asks to draw UI, without changing approved fields', () => {
    const base = approvedScene(approvedBaseProject());
    const project: Project = {
      ...base,
      scenes: base.scenes.map(scene => ({
        ...scene,
        prompt: '场景背景：安静的庭院，木桌摆在屋檐下。画出游戏UI对话框和按钮。',
        promptStatus: 'approved' as const
      }))
    };
    const scene = project.scenes[0];
    const reason = getGenerationBlockReason(project, { type: 'scene', id: scene.id });
    expect(reason).toContain('界面');
    expect(reason).toMatch(/negative|ui_asset/);
    expect(() => buildImagePrompt(project, { type: 'scene', id: scene.id })).toThrow(/界面/);
    expect(project.scenes[0].prompt).toBe(scene.prompt);
    expect(project.scenes[0].promptStatus).toBe('approved');
  });

  it('blocks ambiguous UI mentions such as a stray dialog box or screenshot', () => {
    const explicit = inspectUiContamination('画面底部有一个对话框，右侧是游戏截图');
    expect(explicit.contaminated).toBe(true);
    expect(explicit.kind).toBe('explicit_ui');
    const ambiguous = inspectUiContamination('场景里出现了按钮和文字框');
    expect(ambiguous.contaminated).toBe(true);
    expect(ambiguous.message).toContain('negative');
  });

  it('does not treat diegetic signs or letters as UI contamination', () => {
    const environment = {
      description: '院门口挂着写有「茶」字的木招牌，窗边桌上放着一封写了几行字的信',
      layout: '招牌位于门楣上方，信纸压在茶杯旁',
      camera: '平视中景广角',
      objects: ['木招牌', '信纸', '茶杯'],
      ambient: '安静',
      timeOfDay: '午后',
      lighting: '柔和日光',
      weather: '晴',
      materials: ['木材', '纸张'],
      inferredAdditions: []
    };
    const base = approvedScene(approvedBaseProject());
    const project: Project = {
      ...base,
      scenes: base.scenes.map(scene => ({
        ...scene,
        environment,
        prompt: buildEnvironmentPrompt(environment),
        promptStatus: 'approved' as const
      }))
    };
    expect(environmentUiContaminationProblems(project.scenes[0])).toEqual([]);
    expect(isSceneBackgroundPlanReady(project, project.scenes[0])).toBe(true);
    const spec = buildImagePrompt(project, { type: 'scene', id: project.scenes[0].id });
    expect(spec.positive).toContain('招牌');
    expect(spec.positive).toContain('信');
    expect(spec.positive).not.toMatch(UI_WORDS);
  });
});

describe('event CG and UI asset are isolated builders', () => {
  it('builds an event CG from the reviewed visual prompt, style whitelist and grounded props', () => {
    const project = approvedBaseProject();
    const spec = buildEventCgPrompt(project, {
      visualPrompt: '雨夜，林溪撑着油纸伞站在青石路尽头，远处院门透出暖光',
      groundedProps: ['半旧油纸伞', '青石路'],
      characterIds: ['char-a'],
      camera: '平视中景，人物位于画面右侧'
    });
    expect(spec.type).toBe('event_cg');
    expect(spec.version).toBe(IMAGE_PROMPT_TEMPLATE_VERSION);
    expect(spec.positive).toContain('雨夜，林溪撑着油纸伞');
    expect(spec.positive).toContain('半旧油纸伞');
    expect(spec.positive).toContain('水彩与细腻数字绘画结合');
    expect(spec.positive).not.toMatch(UI_WORDS);
    expect(spec.negative).toContain('UI');
    // 不读取场景 environment/summary/requiredObjects。
    expect(spec.positive).not.toContain(project.scenes[0]?.summary ?? '__NONE__');
  });

  it('rejects an event CG prompt that asks for game UI', () => {
    const project = approvedBaseProject();
    expect(() => buildEventCgPrompt(project, {
      visualPrompt: '林溪站在雨里，画面上叠加游戏UI对话框'
    })).toThrow(/界面|ui_asset/);
  });

  it('allows UI words only in the isolated ui_asset contract and never falls back to a scene', () => {
    const project = approvedScene(approvedBaseProject());
    const spec = buildUiAssetPrompt(project, {
      screenName: '主菜单',
      visualPrompt: '顶部标题栏、三个按钮与底部选项框',
      elements: ['标题', '开始游戏按钮', '设置按钮']
    });
    expect(spec.type).toBe('ui_asset');
    expect(spec.positive).toContain('主菜单');
    expect(spec.positive).toContain('按钮');
    // 不读取场景背景提示词。
    expect(spec.positive).not.toContain(project.scenes[0].prompt);
    expect(() => buildUiAssetPrompt(project, { visualPrompt: '   ' })).toThrow(/不会回退到场景背景/);
  });
});

describe('prompt validator and exact style aliases', () => {
  it('validates positive purity, version and the ui_asset exception', () => {
    const base: ImagePromptSpec = {
      positive: '安静的庭院，木桌与院墙',
      negative: '人物、文字、对话框',
      type: 'background',
      version: IMAGE_PROMPT_TEMPLATE_VERSION
    };
    expect(validateImagePrompt(base).ok).toBe(true);
    expect(validateImagePrompt({ ...base, positive: '绘制一个游戏对话框' }).ok).toBe(false);
    expect(validateImagePrompt({ ...base, version: '0.1.0' }).ok).toBe(false);
    const ui: ImagePromptSpec = {
      positive: '主菜单界面，三个按钮',
      negative: '水印',
      type: 'ui_asset',
      version: IMAGE_PROMPT_TEMPLATE_VERSION
    };
    expect(validateImagePrompt(ui).ok).toBe(true);
  });

  it('keeps exact Japanese visual-novel aliases as style text and maps aliases by type', () => {
    for (const alias of ['Japanese Visual Novel', '日系视觉小说风格']) {
      const project: Project = {
        ...approvedBaseProject(),
        visualStyle: { ...approvedBaseProject().visualStyle, rendering: alias }
      };
      const spec = buildImagePrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
      // 精确别名按类型映射为规范画面风格，而不是保留“视觉小说”界面措辞。
      expect(spec.positive).toContain(STYLE_ALIAS_BY_TYPE.character);
      expect(spec.positive).not.toMatch(UI_WORDS);
    }
    expect(resolveImagePromptTypeAlias('剧情CG')).toBe('event_cg');
    expect(resolveImagePromptTypeAlias('ui_asset')).toBe('ui_asset');
    expect(resolveImagePromptTypeAlias('unknown-style-alias')).toBeNull();
  });

  it('blocks an ambiguous game-UI screenshot style and preserves stored approved fields', () => {
    const base = approvedScene(approvedBaseProject());
    const project: Project = {
      ...base,
      visualStyle: { ...base.visualStyle, rendering: '游戏UI截图' }
    };
    const scene = project.scenes[0];
    const reason = getGenerationBlockReason(project, { type: 'scene', id: scene.id });
    expect(reason).toContain('界面');
    expect(() => buildImagePrompt(project, { type: 'scene', id: scene.id })).toThrow(/界面/);
    expect(project.visualStyle.rendering).toBe('游戏UI截图');
    expect(project.visualStyle.status).toBe('approved');
    expect(scene.prompt).toBe(base.scenes[0].prompt);
  });
});

describe('old environment compatibility', () => {
  it('still builds a pure prompt from legacy environment data and stores the same projection', () => {
    const base = approvedScene(approvedBaseProject());
    const project = withSceneEnvironment(base, {
      camera: '平视中景广角，小院门位于画面右侧，左侧与下方保留立绘和对话空间',
      layout: '为底部对话框留白，前景干净'
    });
    const built = buildEnvironmentPrompt(project.scenes[0].environment!);
    expect(built).not.toMatch(UI_WORDS);
    expect(built).toContain('前景干净');
    // 存储字段保持旧值，生成投影才忽略版式句。
    expect(project.scenes[0].environment?.camera).toContain('立绘');
    expect(project.scenes[0].environment?.layout).toContain('对话框');
  });
});
