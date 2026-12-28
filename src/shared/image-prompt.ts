/**
 * InkScene V0.2.3 —— 图片提示词的唯一契约边界。
 *
 * 本模块只负责“可交给图片模型的正向/负向文本”的纯函数规则，不调用任何模型，
 * 也不改动项目数据。核心约束：
 * 1. `positive` 只写可渲染的画面内容；界面、对话框、字幕、截图、立绘等 UI 词
 *    一律不得出现在正向文本中（包括否定用法），只能进入 `negative`。
 * 2. `ui_asset` 是唯一允许在正向文本里描述界面元素的隔离契约；它不读取、也不
 *    回退到任何场景背景数据。
 * 3. 旧版本内置的固定排版句和“为人物立绘与对话预留空间”这类绑定版式句，
 *    只允许在 `projectLegacyImagePositive()` 投影时被忽略；其余界面绘制要求
 *    必须阻塞并给出可操作原因，已审核字段保持原样。
 * 4. “招牌/告示牌/信纸上的字”属于场景内的叙事文字（diegetic text），不是 UI，
 *    不得误判为污染。
 */

export type ImagePromptType = 'background' | 'character' | 'expression' | 'pose' | 'event_cg' | 'ui_asset';

export interface ImagePromptSpec {
  positive: string;
  negative: string;
  type: ImagePromptType;
  version: string;
}

export const IMAGE_PROMPT_TYPES: readonly ImagePromptType[] = [
  'background',
  'character',
  'expression',
  'pose',
  'event_cg',
  'ui_asset'
];

/**
 * 当前提示词模板版本。更改正向模板、UI 词表或事件 CG/UI 素材契约时必须递增。
 * 资产元数据可用它判断旧提示词是否仍适用于当前生成路径。
 */
export const IMAGE_PROMPT_TEMPLATE_VERSION = '0.5.1';

export type ImagePromptValidationCode =
  | 'invalid_type'
  | 'empty_positive'
  | 'empty_version'
  | 'version_mismatch'
  | 'ui_in_positive'
  | 'ambiguous_ui_in_positive'
  | 'people_in_background';

export interface ImagePromptValidationIssue {
  code: ImagePromptValidationCode;
  field: 'positive' | 'negative' | 'type' | 'version';
  message: string;
  /** 触发问题的原文片段，便于界面精准定位。 */
  token?: string;
}

export interface ImagePromptValidationResult extends Array<ImagePromptValidationIssue> {
  ok: boolean;
  valid: boolean;
  issues: ImagePromptValidationIssue[];
}

export interface ImagePromptValidationOptions {
  /** 兼容旧资产/旧记录时允许 `version` 不是当前模板版本；新建提示词不要开启。 */
  allowLegacyVersion?: boolean;
  /** 兼容旧数据时，先投影掉已知内置版式句再检查 UI；新提示词不要开启。 */
  projectLegacy?: boolean;
}

// ---------- 旧版内置排版文本（仅投影忽略，绝不回写项目） ----------

/**
 * 旧版 `buildEnvironmentPrompt()` / `buildAssetPrompt()` 追加过的固定句子。
 * 只按“完整片段”匹配；单独出现的同名单词或用户真实描述不会命中。
 */
export const LEGACY_IMAGE_PROMPT_FRAGMENTS: readonly string[] = [
  '画面为纯环境空镜，不出现人物、人物剪影或可识别人形；前景干净，为人物立绘与对话保留可读空间，该留白区域不绘制对话框、文字或字幕。高质量。',
  '画面为纯环境空镜，不出现人物、人物剪影或可识别人形；前景干净，为人物立绘与对话保留可读空间，该留白区域不绘制对话框、文字或字幕。',
  '该留白区域不绘制对话框、文字或字幕',
  '为人物立绘与对话预留构图空间',
  '为人物立绘与对话保留可读空间',
  '为人物立绘与对话留出可读空间',
  '为人物立绘与对话预留空间',
  '为人物立绘和对话预留空间',
  '为人物立绘和对话保留可读空间',
  '为立绘与对话保留空间',
  '为立绘与对话预留空间',
  // 旧版 buildAssetPrompt 追加的视觉小说镜头套话；只移除固定句，不改真实构图。
  '镜头采用视觉小说常用的平视广角或中景广角',
  '采用视觉小说常用的平视广角或中景广角',
  '为底部对话框留白',
  '画面下方预留对话框区域',
  '左侧与下方保留立绘和对话空间',
  '底部/侧边为对话框、对话文字或立绘预留空间',
  '人物立绘与对话预留空间',
  '对话框、对话文字或立绘预留空间'
];

const LAYOUT_POSITION =
  '(?:画面|构图|镜头|取景|版式|版面|前景|背景|'
  + '左侧|右侧|左下方|右下方|左下角|右下角|左下|右下|'
  + '下方|底部|上方|顶部|上侧|下侧|两侧|中间|中央|左|右)';

const LAYOUT_NOUN =
  '(?:'
  + '(?:人物|角色)?立绘(?:叠加|覆盖)?(?:区域|空间|位置|留白)?'
  + '|对话框'
  + '|对话(?:区域|空间|位置|文字|框|气泡)?'
  + '|对白(?:框|区域|空间)'
  + '|文字框|文本框|文字(?:区域|空间|位置|面板|层)'
  + '|字幕(?:框|区域|空间)?'
  + '|UI(?:区域|空间|位置|留白|元素)?'
  + '|界面(?:区域|空间|位置|留白)?'
  + ')';

const LAYOUT_NOUNS = `${LAYOUT_NOUN}(?:(?:与|和|及|、|/|或)${LAYOUT_NOUN})*`;
const LAYOUT_VERB = '(?:保留|留出|留白|预留出|预留|空出|腾出|留给|留|空)';
const LAYOUT_SPACE = '(?:可读)?(?:空间|位置|区域|留白|区|处)?';
const LAYOUT_CONNECTOR = '(?:供|用于|给|为|留给)?';
const LAYOUT_LEAD =
  `(?:(?:为|给|供|用于|${LAYOUT_POSITION})(?:(?:为|给|供|用于|与|和|及|、|/|${LAYOUT_POSITION})(?:与|和|及|、|/)?)*)?`;

/**
 * 只匹配“为某块区域留出空间”的版式说明，不匹配“绘制/显示/叠加一个对话框”的作画要求。
 * 例：为底部对话框留白 / 画面下方预留对话框区域 / 左侧与下方保留立绘和对话空间。
 */
const BOUND_UI_LAYOUT_PATTERN = new RegExp(
  [
    `${LAYOUT_LEAD}${LAYOUT_NOUNS}${LAYOUT_VERB}${LAYOUT_SPACE}(?:${LAYOUT_CONNECTOR}${LAYOUT_NOUNS})?`,
    `${LAYOUT_LEAD}${LAYOUT_VERB}${LAYOUT_SPACE}${LAYOUT_CONNECTOR}${LAYOUT_NOUNS}`,
    `${LAYOUT_LEAD}(?:人物|角色)${LAYOUT_VERB}(?:可读)?(?:空间|位置|区域|留白|区|处)`
  ].join('|'),
  'gi'
);

/** 旧项目里同类英文版式说明也只做投影忽略，不误当作“绘制对话框”的作画要求。 */
const BOUND_UI_LAYOUT_EN_PATTERN =
  /\b(?:leave|leaves|reserve|reserves|reserved|keep|provide|set\s+aside)\s+(?:a\s+|the\s+)?(?:bottom\s+|foreground\s+|side\s+|lower\s+)?(?:space|area|room)\s+(?:for|to)\s+(?:a\s+|the\s+)?(?:dialogue|dialog)\s+box\b|\breserved\s+(?:foreground|bottom|lower|side)\s+(?:space|area|room)\s+for\s+(?:portrait|character|sprite)\s+overlays?\b/gi;

const UI_DRAWING_VERB = '(?:绘制|画出|画上|画进|显示|展示|出现|添加|加上|放置|叠加|覆盖|带有|包含|内嵌|嵌入|生成|做|加)';

/** 明确指出“要画/显示某个界面元素”的子句。 */
const EXPLICIT_UI_CN_PATTERN = new RegExp(
  `${UI_DRAWING_VERB}(?:一个|一张|一排|一段|一条|游戏)?(?:UI|HUD|界面|用户界面|对话框|对话气泡|对白框|姓名栏|姓名框|文本框|文字框|字幕|按钮|菜单|状态栏|血条|提示框|选项框|弹窗|截图|游戏画面|屏幕截图)`,
  'i'
);

/** 本身已明确是界面/截图/游戏屏幕的短语，无需作画动词也视为明确 UI。 */
const EXPLICIT_UI_CN_NOUN =
  /(?:游戏\s*UI|游戏界面|游戏画面|游戏截图|游戏菜单|游戏按钮|Galgame|视觉小说界面|视觉小说UI|屏幕截图|界面元素|用户界面|UI元素|\bHUD\b|状态栏|血条|选项框|弹窗|对话框|对话气泡|对白框|姓名栏|姓名框|文字框|文本框|文字面板|文字层|叠加文字|屏幕文字|字幕|立绘)/i;

const EXPLICIT_UI_EN_PATTERN =
  /\b(?:ui|hud|dialogue\s*(?:box|window)|dialog\s*box|speech\s*(?:bubble|balloon)|text\s*box|subtitles?|screenshots?|game\s*(?:screens?|buttons?|menu)|visual\s+novel\s+(?:ui|interface)|user\s+interface|character\s+sprites?|on-?screen\s+text|overlay\s+text|status\s+bar|health\s+bar|menu\s+bar)\b/i;

/**
 * 可能被当作 UI、但也可能是叙事描述（招牌、信件、书页）的弱信号：
 * 只有缺少绑定版式说明时才阻塞，并给出“请改为负向约束或明确画面内容”的原因。
 */
const AMBIGUOUS_UI_LIKE =
  /(?:界面(?:面板|按钮|元素|布局|版式)?|\bUI\b(?:面板|按钮|元素|布局|版式)?|(?:对话框|对白框|文本框|文字框)(?:区域|空间|位置)?|(?:字幕)(?:区域|空间|位置|框)?|(?:游戏)?菜单栏|状态栏|血条|选项框|弹窗|画面中的文字|屏幕上的文字)/i;

/**
 * 旧版精确风格别名。按图片类型映射到规范描述，避免把“日系视觉小说风格”
 * 误读成“请画视觉小说界面/截图”。映射只作用于显式 styleAlias 输入，
 * 不改写用户已审核的风格字段。
 */
export const EXACT_STYLE_ALIASES = [
  'japanese visual novel',
  'japanese visual novel style',
  '日系视觉小说风格',
  '日系视觉小说'
] as const;

export type ExactStyleAlias = typeof EXACT_STYLE_ALIASES[number];

export function isExactStyleAlias(value: string): value is ExactStyleAlias {
  const normalized = value.trim().toLowerCase();
  return (EXACT_STYLE_ALIASES as readonly string[]).includes(normalized);
}

/**
 * `styleAlias` 必须按目标图片类型映射：背景/角色/表情/姿态/剧情 CG/界面素材
 * 都得到对应的规范风格描述，绝不让“视觉小说”这一别名升级成界面绘制请求。
 */
export const STYLE_ALIAS_BY_TYPE: Record<ImagePromptType, string> = {
  background: '日系动画环境绘画',
  character: '日系动画人物插画',
  expression: '日系动画人物面部插画',
  pose: '日系动画人物姿态插画',
  event_cg: '日系动画叙事插画',
  ui_asset: '日系动画风格界面素材'
};

export function resolveStyleAliasForType(value: string, type: ImagePromptType): string | null {
  return isExactStyleAlias(value) ? STYLE_ALIAS_BY_TYPE[type] : null;
}

/** 兼容旧别名/中文类型名的精确类型映射；未知别名返回 null，绝不做模糊猜测。 */
export function resolveImagePromptTypeAlias(value: string): ImagePromptType | null {
  const normalized = value.trim().toLowerCase();
  const aliases: Record<string, ImagePromptType> = {
    background: 'background',
    bg: 'background',
    scene: 'background',
    'scene-background': 'background',
    场景: 'background',
    场景背景: 'background',
    背景: 'background',
    character: 'character',
    portrait: 'character',
    角色: 'character',
    角色图: 'character',
    expression: 'expression',
    'expression-face': 'expression',
    表情: 'expression',
    表情图: 'expression',
    pose: 'pose',
    姿态: 'pose',
    姿态图: 'pose',
    'event_cg': 'event_cg',
    'event-cg': 'event_cg',
    'event cg': 'event_cg',
    cg: 'event_cg',
    illustration: 'event_cg',
    剧情cg: 'event_cg',
    剧情CG: 'event_cg',
    插画: 'event_cg',
    'ui_asset': 'ui_asset',
    'ui-asset': 'ui_asset',
    'ui asset': 'ui_asset',
    ui: 'ui_asset',
    界面素材: 'ui_asset',
    ui素材: 'ui_asset'
  };
  return aliases[normalized] ?? null;
}

// ---------- 文本投影与检查 ----------

export interface ImagePromptProjection {
  text: string;
  ignored: string[];
}

function cleanPromptText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/([，,。.；;：:])(?:\s*[，,。.；;：:])+/g, '$1')
    .replace(/^[\s，,。.；;：:、]+/, '')
    .replace(/[\s，,、]+$/, '')
    .trim();
}

/**
 * 只在“生成投影”时忽略精确内置排版句和绑定版式句，并保留相邻的真实环境/画面文本。
 * 不修改任何存储字段，不删除人物动作或剧情描述（这些仍交给既有污染检查）。
 */
export function projectLegacyImagePositive(positive: string): ImagePromptProjection {
  let text = positive;
  const ignored: string[] = [];
  for (const fragment of LEGACY_IMAGE_PROMPT_FRAGMENTS) {
    if (!text.includes(fragment)) continue;
    text = text.split(fragment).join(' ');
    ignored.push(fragment);
  }
  text = text.replace(BOUND_UI_LAYOUT_PATTERN, matched => {
    ignored.push(matched);
    return ' ';
  });
  text = text.replace(BOUND_UI_LAYOUT_EN_PATTERN, matched => {
    ignored.push(matched);
    return ' ';
  });
  // 没有旧版片段时不改写原文，避免投影步骤顺手“格式化”用户已写的有效画面文本。
  if (!ignored.length) return { text: positive.trim(), ignored };
  return { text: cleanPromptText(text), ignored };
}

/** `projectLegacyImagePositive` 的别名：只返回投影后的文本。 */
export function projectImagePositive(positive: string): string {
  return projectLegacyImagePositive(positive).text;
}

/** 结构化镜头是可选输入；不写入 schema，由 root 后续评估是否持久化。 */
export interface StructuredCamera {
  angle?: string;
  shot?: string;
  subject?: string;
  framing?: string;
  safeArea?: string;
}

export type CameraInput = string | StructuredCamera;

/** 只输出取景/构图事实，不输出“为对话框/立绘留白”这类界面语言。 */
export function formatCamera(camera: CameraInput | undefined): string {
  const trimmedCamera = typeof camera === 'string' ? camera.trim() : '';
  const projectedCamera = trimmedCamera ? projectImagePositive(trimmedCamera) : '';
  if (projectedCamera) return projectedCamera;
  if (!camera || typeof camera === 'string') return '';
  const parts = [
    camera.angle?.trim(),
    camera.shot?.trim(),
    camera.subject?.trim(),
    camera.framing?.trim(),
    camera.safeArea?.trim()
  ]
    .filter((value): value is string => Boolean(value))
    .map(value => projectImagePositive(value))
    .filter(Boolean);
  return parts.length ? parts.join('，') : '';
}

export type UiPromptIssueKind = 'explicit_ui' | 'ambiguous_ui';

export interface UiPromptInspection {
  contaminated: boolean;
  kind: UiPromptIssueKind | null;
  token: string | null;
  message: string;
}

function uiIssue(kind: UiPromptIssueKind, token: string): UiPromptInspection {
  const explicit = kind === 'explicit_ui';
  return {
    contaminated: true,
    kind,
    token,
    message: explicit
      ? `正向提示词要求绘制游戏界面元素「${token}」，可能被模型画进画面。请删去该界面/截图/立绘描述；如需禁止，请写入 negative。只有 ui_asset 类型可以正向描述界面元素。`
      : `正向提示词提到可能被理解为游戏界面的元素「${token}」，含义不够明确。请改写为具体的场景画面；如需禁止界面元素，请写入 negative。只有 ui_asset 类型可以正向描述界面元素。`
  };
}

export interface UiPromptInspectionOptions {
  /** 旧提示词投影：先忽略精确内置排版句与绑定版式句，再检查剩余文本。 */
  projectLegacy?: boolean;
}

/**
 * 检查正向文本里的界面污染。`ui_asset` 调用方应跳过本函数（允许界面描述）。
 * 明确作画要求优先报 `explicit_ui`；仅剩模糊界面词时报 `ambiguous_ui`。
 */
export function inspectUiContamination(
  positive: string,
  options: UiPromptInspectionOptions = {}
): UiPromptInspection {
  const projected = options.projectLegacy ? projectLegacyImagePositive(positive).text : positive;
  const text = projected.trim();
  if (!text) {
    return { contaminated: false, kind: null, token: null, message: '' };
  }

  const drawing = EXPLICIT_UI_CN_PATTERN.exec(text);
  if (drawing) return uiIssue('explicit_ui', drawing[0]);
  const explicitCn = EXPLICIT_UI_CN_NOUN.exec(text);
  if (explicitCn) return uiIssue('explicit_ui', explicitCn[0]);
  const explicitEn = EXPLICIT_UI_EN_PATTERN.exec(text);
  if (explicitEn) return uiIssue('explicit_ui', explicitEn[0]);
  const ambiguous = AMBIGUOUS_UI_LIKE.exec(text);
  if (ambiguous) return uiIssue('ambiguous_ui', ambiguous[0]);

  return { contaminated: false, kind: null, token: null, message: '' };
}

/**
 * 背景正向里出现明确人物时同样阻塞；招牌/信件等 diegetic 文字不在此列。
 * 只用于 `background` 类型，事件 CG 与角色类型允许人物。
 */
const BACKGROUND_PERSON_CN =
  /(?:人物|人物剪影|可识别人形|人影|人形|人群|人群剪影|人们|群众|男子|女子|少女|少年|男孩|女孩|男人|女人|老人|孩子|他们|她们|一位角色|一名角色|角色|立绘)/;
const BACKGROUND_PERSON_EN =
  /\b(?:man|woman|men|women|boy|girl|boys|girls|person|persons|people|human|humans|character|characters|crowd)\b/i;

/**
 * 全书风格行是媒介描述（如“人物结构清晰”），不是背景里的人物内容；
 * 纯否定的人物排除也不该被当成正向人物。只在剩余画面正文里检查。
 */
const BACKGROUND_NEGATED_PERSON =
  /(?:无|没有|不出现|不含|不包含|不添加|不要|不得|禁止|避免|不可出现|切勿|请勿|未见)(?:任何)?(?:出现|描绘|展示|包含|带有|添加)?(?:人物|角色|人形|人影|人群|人们|群众|人)(?:[\s、,，或和与及/]*(?:可识别|可辨认)?(?:人物|角色|人形|人影|人群|人们|群众|人))*|\b(?:no|without|zero|free of|absence of|devoid of)\s+(?:any\s+|visible\s+)?(?:people|persons?|humans?|characters?|men|women|boys?|girls?|children|child|crowd)\b|\b(?:nobody|no one|no-one)\b/gi;

/** Match a fixed architectural designation during validation. Keep the original prompt text. */
export function ignoreDormitoryDesignation(text: string): string {
  return text
    .replace(/(?:女生|男生|女子|男子|女职工|男职工)宿舍/gu, '宿舍')
    .replace(/\b(?:women|men|girls|boys)['’]s?\s+(?:student\s+)?(?:dormitories|dormitory|dorms?|residence halls?)\b/giu, 'dormitory');
}

/** 只投影明确结束的否定短语。保留建筑限制和其他子句，不改写原文或保存的提案。 */
export function projectEmptyBackground(text: string): string {
  return text.replace(/(?<!并非|不是|不能|不会|没有|不)(?:不见|未见|看不见|没有)(?:任何)?(?:(建筑物?|房屋|楼宇)(?:与|和|或|及|、))?(?:任何)?(?:人影|人物|人群)(?=[\s，,。；;：:、！？!?）)]|$)/gu,
    (_, buildings?: string) => buildings ? '不见' + buildings + '，四周空旷' : '四周空旷');
}

function backgroundPeopleIssue(positive: string): ImagePromptValidationIssue | null {
  const content = ignoreDormitoryDesignation(projectEmptyBackground(positive))
    .split('\n')
    .filter(line => !/^(?:全书统一视觉风格|风格别名映射)[：:]/.test(line.trim()))
    .join('\n')
    .replace(BACKGROUND_NEGATED_PERSON, ' ');
  const cn = BACKGROUND_PERSON_CN.exec(content);
  const en = BACKGROUND_PERSON_EN.exec(content);
  const token = cn?.[0] ?? en?.[0];
  if (!token) return null;
  return {
    code: 'people_in_background',
    field: 'positive',
    token,
    message: `背景正向提示词包含人物元素「${token}」，背景只展示环境；请把人物写入角色立绘/事件 CG，人物排除写入 negative。`
  };
}

export interface ImagePromptCandidate {
  positive: string;
  negative: string;
  type: ImagePromptType;
  version?: string;
}

/**
 * 纯校验函数。返回值既是问题数组，也带 `.ok/.valid/.issues`，
 * 调用方可按任意习惯使用，不需要额外的 wrapper。
 */
export function validateImagePromptSpec(
  spec: ImagePromptSpec,
  options: ImagePromptValidationOptions = {}
): ImagePromptValidationResult {
  const issues: ImagePromptValidationIssue[] = [];
  const push = (issue: ImagePromptValidationIssue) => issues.push(issue);
  const positive = typeof spec.positive === 'string' ? spec.positive : '';
  const negative = typeof spec.negative === 'string' ? spec.negative : '';
  const version = typeof spec.version === 'string' ? spec.version : '';

  if (!IMAGE_PROMPT_TYPES.includes(spec.type)) {
    push({
      code: 'invalid_type',
      field: 'type',
      message: `未知图片提示词类型「${String(spec.type)}」。允许值：${IMAGE_PROMPT_TYPES.join('、')}。`
    });
  }
  if (!positive.trim()) {
    push({ code: 'empty_positive', field: 'positive', message: '图片正向提示词为空。' });
  }
  if (!version.trim()) {
    push({ code: 'empty_version', field: 'version', message: '图片提示词模板版本为空。' });
  } else if (!options.allowLegacyVersion && version !== IMAGE_PROMPT_TEMPLATE_VERSION) {
    push({
      code: 'version_mismatch',
      field: 'version',
      message: `图片提示词模板版本为「${version}」，当前要求「${IMAGE_PROMPT_TEMPLATE_VERSION}」；请重新构造提示词而不是沿用旧模板。`
    });
  }
  void negative;

  if (spec.type !== 'ui_asset' && positive.trim()) {
    const ui = inspectUiContamination(positive, { projectLegacy: options.projectLegacy });
    if (ui.contaminated) {
      push({
        code: ui.kind === 'explicit_ui' ? 'ui_in_positive' : 'ambiguous_ui_in_positive',
        field: 'positive',
        ...(ui.token ? { token: ui.token } : {}),
        message: ui.message
      });
    }
  }
  if (spec.type === 'background' && positive.trim()) {
    const peopleText = options.projectLegacy
      ? projectLegacyImagePositive(positive).text
      : positive;
    const people = backgroundPeopleIssue(peopleText);
    if (people) push(people);
  }

  const result = issues as ImagePromptValidationResult;
  result.ok = issues.length === 0;
  result.valid = result.ok;
  result.issues = issues;
  return result;
}

/** `validateImagePromptSpec` 的短别名；不会抛错。 */
export function validateImagePrompt(
  spec: ImagePromptSpec,
  options: ImagePromptValidationOptions = {}
): ImagePromptValidationResult {
  return validateImagePromptSpec(spec, options);
}

export function isValidImagePromptSpec(spec: ImagePromptSpec, options: ImagePromptValidationOptions = {}): boolean {
  return validateImagePromptSpec(spec, options).ok;
}

/** 生成前使用：任何问题都直接抛出可操作原因，绝不静默清洗。 */
export function assertValidImagePromptSpec(
  spec: ImagePromptSpec,
  options: ImagePromptValidationOptions = {}
): ImagePromptSpec {
  const result = validateImagePromptSpec(spec, options);
  if (!result.ok) throw new Error(result.issues[0].message);
  return spec;
}

/** 同一校验器的别名，便于调用方按语义命名。 */
export const assertImagePromptSpec = assertValidImagePromptSpec;
export const checkImagePromptSpec = validateImagePromptSpec;

/**
 * 组装正向/负向文本的小工具：去空、去重，不改变用户原文顺序。
 * 负向可以使用界面词（如“不得出现对话框”），但仍不在这里做正则清洗。
 */
export function joinPromptSegments(segments: readonly (string | null | undefined)[], separator = '，'): string {
  return segments
    .map(segment => (segment ?? '').trim())
    .filter(Boolean)
    .join(separator);
}

export function appendNegativeSegments(segments: readonly (string | null | undefined)[]): string {
  return joinPromptSegments(segments, '、');
}
