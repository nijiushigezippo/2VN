import type {
  CharacterDesignProposal,
  ImageTarget,
  Project,
  VisualAsset,
  VisualStyleProposal
} from '../../src/shared/schema';
import type { PortraitCutout } from '../../src/shared/portrait-cutout';
import {
  PORTRAIT_CUTOUT_ALGORITHM_VERSION,
  PORTRAIT_CUTOUT_MODEL,
  assetSourceFingerprint
} from '../../src/shared/portrait-cutout';
import { CharacterSchema, SceneSchema, VisualDesignSchema, VisualStyleSchema } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import {
  applyGeneratedAsset,
  approveCharacterDesign,
  approveVisualStyle,
  confirmCharacterAsset,
  createGeneratedAsset,
  designProposalContextToken,
  getGenerationContext,
  styleProposalContextToken,
  updateCharacterDesign,
  updateVisualStyle
} from '../../src/shared/visual-workflow';

export const PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export const PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
export const PNG_C = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+aXl8AAAAASUVORK5CYII=';
/** 1x1 RGBA PNG fixture; enough for schema/alpha contract tests, never a visual assertion. */
export const CUTOUT_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export function testCutout(dataUrl: string): PortraitCutout {
  return {
    dataUrl: CUTOUT_PNG,
    sourceFingerprint: assetSourceFingerprint(dataUrl),
    algorithmVersion: PORTRAIT_CUTOUT_ALGORITHM_VERSION,
    model: PORTRAIT_CUTOUT_MODEL,
    geometry: {
      sourceWidth: 1,
      sourceHeight: 1,
      canvasWidth: 3,
      canvasHeight: 4,
      contentLeft: 0.1,
      contentTop: 0.05,
      contentWidth: 0.8,
      contentHeight: 0.9
    }
  };
}

export function withTestCutout(asset: VisualAsset): VisualAsset {
  return { ...asset, cutout: testCutout(asset.dataUrl) };
}

export const STYLE = {
  genre: '古风',
  era: '架空古代',
  region: '江南水乡',
  rendering: '水彩与细腻数字绘画结合',
  palette: '青灰与浅蓝',
  lighting: '柔和自然光',
  texture: '纸面水彩质感',
  negativePrompt: '文字、水印',
  notes: '保持统一柔和色调',
  status: 'approved' as const,
  version: 1,
  evidenceParagraphIds: ['p-0'],
  sourceDescription: '测试样本'
};

export const DESIGN = {
  age: '约十八岁',
  face: '清秀柔和的脸型，杏眼',
  hair: '乌黑长发，简单发髻',
  body: '纤瘦中等身高',
  clothing: '浅蓝色古代衣裙',
  accessories: '半旧油纸伞',
  identityFeatures: '浅蓝衣裙与温婉气质',
  avoid: '不要添加原文未提及的伤疤',
  designNotes: '便于后续表情与姿态编辑'
};

export const PORTRAIT = { portraitPrompt: '约十八岁的年轻人，清秀柔和的脸型，杏眼。乌黑长发简单挽起，穿浅蓝色衣裙。' };

export function baseProject(text = '第一段。\n第二段。\n第三段。\n第四段。'): Project {
  return createProject(text, '视觉测试', 'utf-8');
}

export function withCharacter(project: Project, id = 'char-a', name = '林溪'): Project {
  const character = CharacterSchema.parse({
    id,
    name,
    aliases: ['溪儿'],
    appearanceFacts: [{ description: '浅蓝色衣裙，乌黑长发', evidenceParagraphIds: ['p-0'] }],
    visualSuggestions: ['温婉']
  });
  return { ...project, characters: [...project.characters, character] };
}

export function approvedStyle(project: Project, patch: Partial<typeof STYLE> = {}): Project {
  const style = VisualStyleSchema.parse({ ...STYLE, ...patch });
  return approveVisualStyle({ ...project, visualStyle: style });
}

export function designedCharacter(project: Project, id = 'char-a'): Project {
  const withDesign = updateCharacterDesign(project, id, DESIGN);
  return approveCharacterDesign(withDesign, id);
}

/** Approved style + design + a confirmed current base, generated through the same pure pipeline. */
export function approvedBaseProject(text?: string, id = 'char-a'): Project {
  let project = withCharacter(baseProject(text), id);
  project = approvedStyle(project);
  project = designedCharacter(project, id);
  const target: ImageTarget = { type: 'character', id, kind: 'base' };
  const asset = withTestCutout(createGeneratedAsset(project, target, PNG_A, '已审核的基准图提示词'));
  const result = {
    dataUrl: PNG_A,
    projectId: project.id,
    targetId: id,
    contextToken: getGenerationContext(project, target),
    kind: 'base',
    asset
  };
  project = applyGeneratedAsset(project, target, result);
  return confirmCharacterAsset(project, id, 'base');
}

/** 与主进程提案一致的“新鲜”风格提案夹具：令牌来自应用前的同一快照。 */
export function freshStyleProposal(
  project: Project,
  patch: Partial<typeof STYLE> = {}
): VisualStyleProposal {
  return {
    projectId: project.id,
    sourceVersion: project.visualStyle.version,
    reviewContextToken: styleProposalContextToken(project),
    style: VisualStyleSchema.parse({
      ...project.visualStyle,
      ...patch,
      status: 'unreviewed',
      version: 0
    })
  };
}

/** 与主进程提案一致的“新鲜”角色设计提案夹具（默认使用 char-a）。 */
export function freshDesignProposal(
  project: Project,
  id = 'char-a',
  patch: Partial<typeof DESIGN> = {}
): CharacterDesignProposal {
  const character = project.characters.find(item => item.id === id);
  if (!character) throw new Error(`测试角色不存在：${id}`);
  return {
    projectId: project.id,
    characterId: id,
    styleVersion: project.visualStyle.version,
    designVersion: character.visualDesign.version,
    reviewContextToken: designProposalContextToken(project, id),
    design: VisualDesignSchema.parse({
      ...character.visualDesign,
      ...patch,
      status: 'unreviewed',
      version: 0
    })
  };
}

export function addApprovedExpression(project: Project, id = 'char-a', expression = 'happy' as const, dataUrl = PNG_B): Project {
  const target: ImageTarget = { type: 'character', id, kind: 'expression', expression };
  const asset = withTestCutout(createGeneratedAsset(project, target, dataUrl, '表情图提示词'));
  const result = {
    dataUrl,
    projectId: project.id,
    targetId: id,
    contextToken: getGenerationContext(project, target),
    kind: 'expression',
    expression,
    asset
  };
  const applied = applyGeneratedAsset(project, target, result);
  return confirmCharacterAsset(applied, id, 'expression', expression);
}

export function approvedScene(project: Project, prompt = '雨后的江南小巷，青石板反射微光'): Project {
  const scene = SceneSchema.parse({
    id: 'scene-1',
    paragraphStartIdx: 0,
    paragraphEndIdx: 2,
    summary: prompt,
    location: '江南小巷',
    timeOfDay: '雨后傍晚',
    lighting: '柔和自然光',
    composition: '中景',
    requiredObjects: ['青石板'],
    presentCharacters: ['char-a'],
    environment: {
      description: prompt,
      layout: '小巷沿河延伸，两侧白墙、石阶与木门形成纵深',
      camera: '平视中景广角，前景干净，为人物立绘保留空间',
      objects: ['青石板', '木门', '屋檐', '灯笼'],
      ambient: '雨后湿润、安静而略带暮色',
      timeOfDay: '傍晚',
      lighting: '柔和自然光与屋檐阴影',
      weather: '雨后',
      materials: ['青石板', '木材', '白墙'],
      inferredAdditions: []
    },
    prompt,
    promptStatus: 'approved',
    promptVersion: 1,
    type: 'background'
  });
  return { ...project, scenes: [...project.scenes, scene] };
}

/** Convenience for tests that need a deliberate fresh style revision after assets exist. */
export function reviseStyle(project: Project, palette = '暖黄与朱红'): Project {
  return updateVisualStyle(project, { palette });
}
