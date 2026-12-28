import type { VisualDesign, VisualStyle } from './schema';
import { inspectUiContamination } from './image-prompt';

/**
 * 阅读优先模式的完整性校验。
 *
 * 阅读计划在确认前校验全书风格。每个角色的立绘通过完整性校验并确认后可单独作画。
 */

export const STYLE_COMPLETENESS_FIELDS = [
  'genre', 'era', 'region', 'rendering', 'palette',
  'lighting', 'texture', 'negativePrompt'
] as const;

export const LEGACY_PORTRAIT_FIELDS = [
  'age', 'face', 'hair', 'body', 'clothing', 'accessories',
  'identityFeatures'
] as const;

export const STYLE_FIELD_LABELS: Record<typeof STYLE_COMPLETENESS_FIELDS[number], string> = {
  genre: '题材',
  era: '时代',
  region: '地域',
  rendering: '呈现方式',
  palette: '主色调',
  lighting: '光线',
  texture: '质感',
  negativePrompt: '应避免元素'
};

const LEGACY_PORTRAIT_LABELS: Record<typeof LEGACY_PORTRAIT_FIELDS[number], string> = {
  age: '年龄感',
  face: '脸部',
  hair: '发型发色',
  body: '体型',
  clothing: '服装',
  accessories: '配饰',
  identityFeatures: '身份识别特征'
};

function legacyPortraitText(value: string): string {
  const text = value.trim();
  const normalized = text.replace(/[。．.!！?？]+$/u, '').trim();
  return /^(?:原文未明确|原文未描述|未描述|不详|待补充)$/u.test(normalized) || PLACEHOLDER_PATTERNS.some(pattern => pattern.test(text))
    ? '' : text;
}

export function characterPortraitDescription(design: VisualDesign): string {
  if (design.portraitPrompt !== undefined) return design.portraitPrompt.trim().replace(/\s*[\r\n]+\s*/gu, ' ');
  return LEGACY_PORTRAIT_FIELDS.flatMap(field => {
    const text = legacyPortraitText(design[field]);
    return text ? [`${LEGACY_PORTRAIT_LABELS[field]}：${text}`] : [];
  }).join('；');
}

export function describesAlternatePortraitStates(text: string): boolean {
  const layouts = /三视图|多视图|多角度|设定集|角色设定表|拼[版贴]|分[格镜]|组图|多[幅张](?:图|立绘|人像)|(?:两|多|不同)(?:个|种|套)(?:表情|姿[势态]|造型|发型|服装|形象)|(?:正面|侧面|背面)[、及和与并]+(?:正面|侧面|背面)|\b(?:contact sheet|character sheet|turnaround sheet|multiple (?:views|poses|outfits|portraits)|collage|split screen)\b/iu;
  const alternative = /(?:或者|亦可|也可(?:以)?(?:穿|戴|用|换|选择)|(?<![如倘抑])或(?![许然多少])|\bor\b)/iu;
  const changingLook = /(?:室内外|外出|在室[内外]|念稿|朗读|行走|站立|坐下|工作)(?:时|则|会|可|戴|穿|加|换)/u;
  const poses = new Set(text.match(/站姿|坐姿|蹲姿|跪姿|卧姿/gu));
  const alternatives = text.split(/[。；;，,\n]/u).some(part => {
    if (!alternative.test(part)) return false;
    // “不佩戴耳环或项链” is one fixed look; “无耳环或戴帽子” offers a choice.
    const excludesItems = /^(?:无|没有|未佩戴|不佩戴|不携带|不使用|不戴|no\b|without\b)/iu.test(part.trim());
    return !excludesItems || /(?:或(?:者)?\s*(?:有|佩戴|戴|穿|加|改|换|用|携带)|\bor\s+(?:wear|carry|use)\b)/iu.test(part);
  });
  return layouts.test(text) || alternatives || changingLook.test(text) || poses.size > 1;
}

export function singlePortraitDesignProblem(design: VisualDesign): string | null {
  const field = design.portraitPrompt === undefined
    ? LEGACY_PORTRAIT_FIELDS.find(key => describesAlternatePortraitStates(design[key])) : undefined;
  const content = design.portraitPrompt === undefined
    ? LEGACY_PORTRAIT_FIELDS.map(key => design[key]).join('；') : characterPortraitDescription(design);
  const problem = field || describesAlternatePortraitStates(content);
  return problem
    ? `角色${field ? `设计“${LEGACY_PORTRAIT_LABELS[field]}”` : '立绘提示词'}含有备选造型、情境动作或多视图描述。请选择一个固定状态。`
    : null;
}

const PLACEHOLDER_PATTERNS = [
  /^(?:原文|小说)?(?:中)?未描述[。.]?$/,
  /自行填写/,
  /待填写/,
  /待补充/,
  /待完善/,
  /占位/,
  /\bTODO\b/i,
  /\bN\/A\b/i,
  /^无具体(内容|描述)?[。.]?$/,
  /^省略$/,
  /^同上$/,
  /^(?:unknown|未知|(?:原文)?未说明|(?:原文)?未提供|不详)[。.]?$/i
];

/** 返回占位/空泛文本的问题描述；null 表示可用。 */
export function textPlaceholderProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return '内容为空';
  if (PLACEHOLDER_PATTERNS.some(pattern => pattern.test(text))) return '不能使用“未描述/自行填写”等占位文本';
  if (text.replace(/[\s。，,、；;：:！!？?\-—_]/g, '').length < 2) return '内容过于简略';
  return null;
}

/** 返回风格完整性问题的中文描述列表；空列表表示完整。 */
export function styleCompletenessProblems(style: VisualStyle): string[] {
  const problems: string[] = [];
  for (const field of STYLE_COMPLETENESS_FIELDS) {
    const value = style[field];
    const label = STYLE_FIELD_LABELS[field];
    if (field === 'negativePrompt' && /^(无|没有|无额外要求)[。.]?$/.test(String(value).trim())) continue;
    if (!String(value ?? '').trim()) {
      problems.push(`全书风格缺少“${label}”`);
      continue;
    }
    const placeholder = textPlaceholderProblem(String(value));
    if (placeholder) problems.push(`全书风格“${label}”${placeholder}`);
  }
  return problems;
}

export function designCompletenessProblems(design: VisualDesign): string[] {
  const portrait = characterPortraitDescription(design);
  const content = design.portraitPrompt === undefined
    ? LEGACY_PORTRAIT_FIELDS.map(field => legacyPortraitText(design[field])).filter(Boolean).join('，')
    : portrait;
  if (!content) return ['缺少角色立绘提示词。'];
  const detail = content.replace(/[^\p{L}\p{N}]/gu, '');
  if (textPlaceholderProblem(content) || detail.length < 6 || /^(?:一(?:名|个|位))?(?:年轻|年迈|中年)?(?:男|女|男性|女性|女生|男生|学生|少年|少女|主角)$/u.test(detail)) {
    return ['角色立绘提示词需要具体可见的描述。'];
  }
  const layoutProblem = singlePortraitDesignProblem(design);
  if (layoutProblem) return [layoutProblem];
  const ui = inspectUiContamination(portrait);
  return ui.contaminated ? [`角色立绘提示词包含界面内容：${ui.message}`] : [];
}

export function isCompleteVisualStyle(style: VisualStyle): boolean {
  return styleCompletenessProblems(style).length === 0;
}

export function isCompleteVisualDesign(design: VisualDesign): boolean {
  return designCompletenessProblems(design).length === 0;
}

/** Complete old reviewed drafts without replacing the user's existing choices. */
export function fillMissingStyleFields(current: VisualStyle, proposal: VisualStyle): VisualStyle {
  const next = { ...proposal };
  for (const field of STYLE_COMPLETENESS_FIELDS) {
    if (current[field].trim() && (!textPlaceholderProblem(current[field]) ||
      (['negativePrompt', 'notes'].includes(field) && /^(无|没有|无额外要求)[。.]?$/.test(current[field].trim())))) next[field] = current[field];
  }
  // notes 不参与生图与完整度，但仍需保留用户已有记录，避免文本准备覆盖人工编辑。
  if (current.notes.trim()) next.notes = current.notes;
  next.evidenceParagraphIds = [...new Set([...current.evidenceParagraphIds, ...proposal.evidenceParagraphIds])];
  return next;
}

export function formatFirstProblems(problems: string[], limit = 4): string {
  return problems.slice(0, limit).join('；');
}
