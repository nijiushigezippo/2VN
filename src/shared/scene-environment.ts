import type { Project, Scene, SceneEnvironment } from './schema';
import { textPlaceholderProblem } from './reading-quality';
import { ignoreDormitoryDesignation, inspectUiContamination, projectEmptyBackground, projectLegacyImagePositive } from './image-prompt';

/**
 * 场景背景的环境边界。
 *
 * 背景图只展示环境；人物通过独立立绘显示。这里集中实现：
 * - 环境数据的完整性与“人物/动作/服装”污染检测；
 * - 背景提示词的唯一构造入口（预览、实际请求、分析草稿共用）；
 * - 场景背景内容指纹（版本、过期、同环境复用）。
 * 正则只用于内容质量检查，绝不靠“删除 char-*”或追加“无人”来修补旧提示词。
 */

export const ENVIRONMENT_TEXT_FIELDS = [
  'description',
  'layout',
  'camera',
  'ambient',
  'timeOfDay',
  'lighting',
  'weather'
] as const;

export const ENVIRONMENT_LIST_FIELDS = ['objects', 'materials', 'inferredAdditions'] as const;

export type EnvironmentTextField = typeof ENVIRONMENT_TEXT_FIELDS[number];

export const ENVIRONMENT_FIELD_LABELS: Record<EnvironmentTextField, string> = {
  description: '环境描述',
  layout: '空间布局',
  camera: '镜头构图',
  ambient: '环境氛围',
  timeOfDay: '时间',
  lighting: '光线',
  weather: '天气'
};

export function emptySceneEnvironment(): SceneEnvironment {
  return {
    description: '',
    layout: '',
    camera: '',
    objects: [],
    ambient: '',
    timeOfDay: '',
    lighting: '',
    weather: '',
    materials: [],
    inferredAdditions: []
  };
}

/** 旧场景没有 environment；所有调用都以完整空对象兜底，绝不改写场景字段。 */
export function sceneEnvironmentOf(scene: Pick<Scene, 'environment'>): SceneEnvironment {
  const raw = scene.environment;
  if (!raw) return emptySceneEnvironment();
  return {
    description: raw.description ?? '',
    layout: raw.layout ?? '',
    camera: raw.camera ?? '',
    ...(raw.cameraComposition ? { cameraComposition: { ...raw.cameraComposition } } : {}),
    objects: [...(raw.objects ?? [])],
    ambient: raw.ambient ?? '',
    timeOfDay: raw.timeOfDay ?? '',
    lighting: raw.lighting ?? '',
    weather: raw.weather ?? '',
    materials: [...(raw.materials ?? [])],
    inferredAdditions: [...(raw.inferredAdditions ?? [])]
  };
}

export function normalizedEnvironmentContent(environment: SceneEnvironment): unknown[] {
  return [
    environment.description.trim(),
    environment.layout.trim(),
    environment.camera.trim(),
    environment.objects.map(value => value.trim()).filter(Boolean),
    environment.ambient.trim(),
    environment.timeOfDay.trim(),
    environment.lighting.trim(),
    environment.weather.trim(),
    environment.materials.map(value => value.trim()).filter(Boolean),
    environment.inferredAdditions.map(value => value.trim()).filter(Boolean),
    ...(environment.cameraComposition && Object.keys(environment.cameraComposition).length
      ? [formatEnvironmentComposition(environment.cameraComposition)] : [])
  ];
}

export function formatEnvironmentComposition(composition: SceneEnvironment['cameraComposition']): string {
  if (!composition) return '';
  const density = { low: '简洁', normal: '适中', high: '细节丰富' };
  return [
    composition.shotType && { wide: '广角全景', medium: '中景', detail: '环境细节' }[composition.shotType],
    composition.cameraAngle && { eye_level: '平视', high: '俯视', low: '仰视' }[composition.cameraAngle],
    composition.focalPosition && `视觉焦点位于${{ left: '左侧', center: '中央', right: '右侧' }[composition.focalPosition]}`,
    composition.foregroundDensity && `前景的景物分布${density[composition.foregroundDensity]}`,
    composition.lowerAreaDensity && `画面下部的景物分布${density[composition.lowerAreaDensity]}`
  ].filter(Boolean).join('，');
}

/** 只投影掉旧版固定排版句/绑定版式句；真实环境文本按原顺序保留。 */
function projectedEnvironmentText(value: string): string {
  return projectLegacyImagePositive(value).text;
}

function projectedEnvironmentValues(values: readonly string[]): string[] {
  return values.map(projectedEnvironmentText).filter(Boolean);
}

/**
 * 背景提示词只由环境数据生成；叙事 summary/composition/presentCharacters 不参与。
 *
 * V0.2.3 起正向文本保持纯画面语义：不写“不出现对话框/文字/字幕”这类界面否定句，
 * 也不写“为立绘与对话留白”。旧版内置的精确排版句仅在投影时忽略，存储的环境
 * 字段不被修改。界面/文字/人物排除由图片契约的 negative 承担。
 */
export function buildEnvironmentPrompt(environment: SceneEnvironment): string {
  const parts: string[] = [];
  const description = projectedEnvironmentText(environment.description);
  const layout = projectedEnvironmentText(environment.layout);
  const camera = [projectedEnvironmentText(environment.camera), formatEnvironmentComposition(environment.cameraComposition)]
    .filter(Boolean).join('，');
  if (description) parts.push(`环境：${description}`);
  if (layout) parts.push(`空间布局：${layout}`);
  if (camera) parts.push(`镜头：${camera}`);
  const objects = projectedEnvironmentValues(environment.objects);
  if (objects.length) parts.push(`环境物件：${objects.join('、')}`);
  const ambient = projectedEnvironmentText(environment.ambient);
  if (ambient) parts.push(`氛围：${ambient}`);
  const timeOfDay = projectedEnvironmentText(environment.timeOfDay);
  if (timeOfDay) parts.push(`时间：${timeOfDay}`);
  const lighting = projectedEnvironmentText(environment.lighting);
  if (lighting) parts.push(`光线：${lighting}`);
  const weather = projectedEnvironmentText(environment.weather);
  if (weather) parts.push(`天气：${weather}`);
  const materials = projectedEnvironmentValues(environment.materials);
  if (materials.length) parts.push(`材质：${materials.join('、')}`);
  const inferred = projectedEnvironmentValues(environment.inferredAdditions);
  if (inferred.length) parts.push(`视觉补全：${inferred.join('、')}`);
  if (!parts.length) return '';
  return `场景背景：${parts.join('，')}。纯环境空镜，画面中只有地点、空间与场景物件。`;
}

/**
 * 只在投影后仍残留的界面绘制要求才返回问题；绑定版式句（如“为底部对话框留白”）
 * 属于旧数据兼容，已在 `buildEnvironmentPrompt` 投影时忽略。
 */
export function environmentUiContaminationProblems(scene: Pick<Scene, 'environment'>): string[] {
  const environment = sceneEnvironmentOf(scene);
  for (const raw of environmentFieldTexts(environment)) {
    const projected = projectedEnvironmentText(raw);
    if (!projected) continue;
    const issue = inspectUiContamination(projected);
    if (issue.contaminated) return [issue.message];
  }
  return [];
}

/** 用户可编辑场景提示词的界面污染检查：先投影旧内置句，再检查剩余文本。 */
export function scenePromptUiContaminationProblems(prompt: string): string[] {
  const projected = projectedEnvironmentText(prompt);
  if (!projected) return [];
  const issue = inspectUiContamination(projected);
  return issue.contaminated ? [issue.message] : [];
}

/** 生成实际使用的投影文本；存储的已审核字段保持原样。 */
export function projectedSceneStoredPrompt(scene: Pick<Scene, 'prompt'>): string {
  return projectedEnvironmentText(scene.prompt.trim());
}

/** 环境数据完整性：除“无天气”等明确空值外，核心环境字段必须具体。 */
export function environmentCompletenessProblems(scene: Pick<Scene, 'environment'>): string[] {
  const environment = sceneEnvironmentOf(scene);
  const problems: string[] = [];
  for (const field of ENVIRONMENT_TEXT_FIELDS) {
    const value = environment[field];
    const label = ENVIRONMENT_FIELD_LABELS[field];
    const optional = ['weather', 'timeOfDay'].includes(field) &&
      (/^(无|没有|无特别|不明|原文未明确)[。.]?$/.test(value.trim()) || !value.trim());
    if (optional) continue;
    if (!value.trim()) {
      problems.push(`场景环境缺少“${label}”`);
      continue;
    }
    const placeholder = textPlaceholderProblem(value);
    if (placeholder) {
      // 天气/时间可以是“晴”“雨”“夜”这类单字有效值，不能按一般字段的最短长度误判。
      const conciseButSpecific = ['weather', 'timeOfDay'].includes(field) &&
        placeholder === '内容过于简略' &&
        !/^(未|待|自|空|填|无|不)/.test(value.trim());
      if (!conciseButSpecific) {
        problems.push(`场景环境“${label}”${placeholder}`);
      }
    }
    if (field === 'description' && value.replace(/[\s。，,、；;：:！!？?\-—_]/g, '').length < 6) {
      problems.push('场景环境“环境描述”过于简略，需要可直接作画的纯环境描述');
    }
  }
  if (!environment.objects.length && !environment.inferredAdditions.length) {
    problems.push('场景环境缺少环境物件或明确的视觉补全');
  }
  return problems;
}

/**
 * 已知角色名/ID、明显人物动作与服装词不应出现在环境数据或背景提示词中。
 *
 * 职业词（教授/警察/侦探/黑客/助理）不再裸匹配，否则会误伤“教授办公室”“警察局会议室”
 * 这类合法地点。只有在明确的人称/数量前缀后，或紧跟人物动作/复数/出现类动词时才视为人物。
 * “剪影”不再裸匹配：山峦剪影、建筑剪影是环境构图词，人物剪影仍由“人物/角色”覆盖。
 */
const OCCUPATION_PERSON_PATTERN = /(?:(?:一名|一位|两位|三位|几名|那位|这位|年轻|年长|女|男|老)[^，。；;\n,。:：！!？?、]{0,4}(?:助理|教授|警察|侦探|黑客|警官))|(?:(?:助理|教授|警察|侦探|黑客|警官)(?:们|正在|在|站着|站立|坐在|坐着|走在|走进|走出|穿|戴|微笑|说话|询问|打量|点名|出现|登场|来到|进入|离开))/;

const HUMAN_ACTION_COSTUME_PATTERN = new RegExp(
  '(?:穿着|身着|换上|制服|校服|西装|白领|\\bOL\\b|丝巾|领带|围巾|连衣裙|裙装|衣裙|衬衫|外套|风衣|披风|盔甲|抱着|怀抱|围在|围着|围桌|围坐|站(?:立|着|在)|坐(?:在|着)|坐姿|躺(?:在|着)|微笑|哭泣|表情|动作|人物|角色|身影|人形|人群|人们|群众|男子|女子|少女|少年|老人|他们|她们|说话|交谈|谈话|对谈|攀谈|聊天|争论|争吵|说笑|谈论|打量|点名|加入特案组)'
  + '|(?:人物|角色|二人|两人|三人|四人|数人|众人|群人|人群|人们|群众|大家|双方|夫妻|情侣|家人|(?:一|两|三|四|五|六|七|八|九|十|几|数|多)个(?:人|男子|女子|少年|少女|老人|孩子|男人|女人)|男子|女子|男人们|女人们|少年|少女|老人|他们|她们|朋友们?|同学们?|同事们?|士兵们?|卫兵们?|客人们?|孩子们?|对方|彼此)[^，,。.；;：:！!？?\\n]{0,10}(?:对话|交谈|谈话|对谈|攀谈|聊天|争论|争吵|说笑|谈论|讨论|商讨|商议|交流)'
  + '|(?:正在|互相|相互|彼此|一起)\\s*(?:对话|交谈|谈话|聊天|沟通|争论|争吵)'
  + `|${OCCUPATION_PERSON_PATTERN.source}`,
  'i'
);

/**
 * 英文正向人物/动作。只匹配明确的人称名词或“代词 + 动作”，
 * 不把 police station、standing lamp 这类环境名词短语误判为人物。
 */
const ENGLISH_HUMAN_ACTION_PATTERN = /\b(?:man|woman|men|women|boy|girl|boys|girls|child|children|person|persons|people|human|humans|character|characters|crowd|police officer|police officers|someone|somebody|anyone|everyone)\b|\b(?:he|she|they)\s+(?:is|are|was|were|stands?|stood|sits?|sat|walks?|walked|smiles?|smiled|wears?|wore|holds?|held|looks?|looked|talks?|talked)\b/i;

// 不把顿号当子句分隔符：固定负向说明“不出现人物、人物剪影或可识别人形”是一个完整否定列举。
const CLAUSE_SEPARATOR = /[，,。.；;：:！!？?\n\r]+/;
const PERSON_CATEGORY = '(?:人物|角色|人形|人影|身影|剪影|人群|人们|群众|人)';
const PERSON_CATEGORY_EN = '(?:people|persons?|humans?|characters?|men|women|boys?|girls?|children|child|crowd)';

const CN_NEGATED_PERSON = new RegExp(
  `(?:无|没有|不出现|不含|不包含|不添加|不要|不得|禁止|避免|不可出现|切勿|请勿|未见)`
  + `(?:任何)?(?:出现|描绘|展示|包含|带有|添加)?${PERSON_CATEGORY}`
  + `(?:[\\s、,，或和与及/]*(?:可识别|可辨认)?${PERSON_CATEGORY})*`,
  'g'
);
const EN_NEGATED_PERSON = new RegExp(
  `(?:no|without|zero|free of|absence of|devoid of)\\s+(?:any\\s+|visible\\s+)?${PERSON_CATEGORY_EN}`,
  'gi'
);
const EN_NOBODY = /\b(?:nobody|no one|no-one)\b/gi;
/** 否定词移除后只剩下的“或/和”连接的人物类别，同样属于纯否定子句。 */
const CN_LEFT_CONJUNCTION_PERSON_ONLY = new RegExp(
  `^(?:[\\s或和与及、,/,]*(?:的)?${PERSON_CATEGORY})*[\\s或和与及、,/,]*$`
);
const EN_LEFT_CONJUNCTION_PERSON_ONLY = new RegExp(
  `^(?:\\s*(?:or|and|,|/)?\\s*(?:the\\s+)?${PERSON_CATEGORY_EN})*[\\s,]*$`,
  'i'
);

/**
 * 视觉小说界面留白（底部/侧边为对话框、对话文字或立绘预留空间）是版式用语，
 * 不是画面中的对话或人物。这里只剥离明确的 UI 构图片段，再对同一子句的剩余原文
 * 继续检查人称/动作；绝不因为子句出现“留白/对话框”就整段放行，
 * 也不把“人物对话/二人对话/站着交谈/围桌对话”等真实动作当作版式说明。
 */
const LAYOUT_POSITION_TOKEN = '(?:画面|构图|镜头|取景|版式|版面|前景|背景|左侧|右侧|左下方|右下方|左下角|右下角|左下|右下|下方|底部|上方|顶部|上侧|下侧|两侧|中间|中央|左|右)';
const LAYOUT_NOUN = '(?:'
  + '(?:人物|角色)?立绘(?:与|和|及|、|/)?对话(?:区域|空间|位置|文字|留白)?'
  + '|对话框(?:区域|空间|位置)?'
  + '|对话(?:区域|空间|位置|文字|框)'
  + '|对白(?:框|文字|区域|空间)'
  + '|文字框|文本框|文本(?:区域|空间|位置)'
  + '|字幕(?:框|区域|空间)'
  + '|(?:人物|角色)?立绘(?:叠加|覆盖)?(?:区域|空间|位置|留白)?'
  + ')';
const LAYOUT_NOUNS = `${LAYOUT_NOUN}(?:(?:与|和|及|、|/|或)${LAYOUT_NOUN})*`;
const LAYOUT_VERB = '(?:保留|留出|留白|预留出|预留|空出|腾出|留给|留|空)';
const LAYOUT_SPACE = '(?:可读)?(?:空间|位置|区域|留白|区|处)?';
/** 允许“为/给/供”与画面位置任意组合；只消费版式词，不会跨过人物动作。 */
const LAYOUT_LEAD = `(?:(?:为|给|供|用于|${LAYOUT_POSITION_TOKEN})(?:(?:为|给|供|用于|${LAYOUT_POSITION_TOKEN})(?:与|和|及|、|/)?)*)?`;
const LAYOUT_INSTRUCTION_PATTERN = new RegExp(
  [
    `${LAYOUT_LEAD}${LAYOUT_NOUNS}${LAYOUT_VERB}${LAYOUT_SPACE}`,
    `${LAYOUT_LEAD}${LAYOUT_VERB}${LAYOUT_SPACE}${LAYOUT_NOUNS}`,
    // 保留既有合法说法“为角色保留可读空间”；必须带明确的留白/空间词，
    // 避免把“角色保留对话内容”里的“角色”单独剥掉。
    `${LAYOUT_LEAD}(?:人物|角色)${LAYOUT_VERB}(?:可读)?(?:空间|位置|区域|留白|区|处)`,
    `${LAYOUT_LEAD}${LAYOUT_NOUNS}${LAYOUT_SPACE}`
  ].join('|'),
  'g'
);

interface NegationRemoval {
  residual: string;
  removed: boolean;
}

/**
 * 只移除本子句内“否定词直接支配人物类别”的短语，绝不跨子句、
 * 也绝不连同后面的正向动作/角色名一起吞掉。真正的污染检查始终基于剩余原文字句。
 */
function removeNegatedPeople(clause: string): NegationRemoval {
  let removed = false;
  let residual = clause.replace(CN_NEGATED_PERSON, () => {
    removed = true;
    return '';
  });
  residual = residual.replace(EN_NEGATED_PERSON, () => {
    removed = true;
    return '';
  });
  residual = residual.replace(EN_NOBODY, () => {
    removed = true;
    return '';
  });
  if (removed) {
    if (CN_LEFT_CONJUNCTION_PERSON_ONLY.test(residual)) residual = '';
    else if (EN_LEFT_CONJUNCTION_PERSON_ONLY.test(residual)) residual = '';
  }
  return { residual: residual.trim(), removed };
}

/** 只剥离明确的界面留白片段；剩余原文仍要接受同一套人称/动作/服装检查。 */
function removeLayoutInstructions(clause: string): string {
  return clause.replace(LAYOUT_INSTRUCTION_PATTERN, ' ').replace(/\s+/g, ' ').trim();
}

function hasPositiveContamination(text: string, identities: CharacterIdentity[]): { token: string; identity: boolean } | null {
  for (const clause of text.split(CLAUSE_SEPARATOR)) {
    const raw = ignoreDormitoryDesignation(projectEmptyBackground(clause.trim()));
    if (!raw) continue;
    // 已知角色名/ID 绝不被邻近否定词隐藏：先在原始子句上检查身份泄漏。
    const leaked = identifyLeak(raw, identities);
    if (leaked) return { token: leaked, identity: true };

    const { residual } = removeNegatedPeople(raw);
    if (!residual) continue;
    // 版式说明不是人物内容；但同一子句里未被版式片段覆盖的真实人物动作必须继续拒绝。
    const content = removeLayoutInstructions(residual);
    if (!content) continue;

    const cnMatch = HUMAN_ACTION_COSTUME_PATTERN.exec(content);
    const enMatch = ENGLISH_HUMAN_ACTION_PATTERN.exec(content);
    const token = cnMatch?.[0] ?? enMatch?.[0];
    if (token) return { token, identity: false };
  }
  return null;
}

interface CharacterIdentity {
  name: string;
  aliases: string[];
  ids: string[];
}

function projectCharacterIdentities(project: Project): CharacterIdentity[] {
  return project.characters.map(character => ({
    name: character.name,
    aliases: [...character.aliases],
    ids: [character.id]
  }));
}

function identifyLeak(text: string, identities: CharacterIdentity[]): string | null {
  for (const identity of identities) {
    if (identity.ids.some(id => text.includes(id))) return identity.name || identity.ids[0];
    if (identity.name.trim().length >= 2 && text.includes(identity.name.trim())) return identity.name.trim();
    for (const alias of identity.aliases) {
      if (alias.trim().length >= 2 && text.includes(alias.trim())) return alias.trim();
    }
  }
  const idMatch = /char-[a-z0-9-]+/i.exec(text);
  if (idMatch) return idMatch[0];
  return null;
}

function environmentFieldTexts(environment: SceneEnvironment): string[] {
  return [
    environment.description,
    environment.layout,
    environment.camera,
    environment.ambient,
    environment.timeOfDay,
    environment.lighting,
    environment.weather,
    ...environment.objects,
    ...environment.materials,
    ...environment.inferredAdditions
  ].filter(value => value.trim().length > 0);
}

/** 检查环境数据本身的污染。knownCharacterNames 允许调用方补充本次分析新角色。 */
export function environmentContaminationProblems(
  scene: Pick<Scene, 'environment'>,
  project: Project,
  extraIdentities: CharacterIdentity[] = []
): string[] {
  const environment = sceneEnvironmentOf(scene);
  const identities = [...projectCharacterIdentities(project), ...extraIdentities];
  const problems: string[] = [];
  for (const raw of environmentFieldTexts(environment)) {
    const contamination = hasPositiveContamination(raw, identities);
    if (!contamination) continue;
    if (contamination.identity) {
      problems.push(`场景环境包含角色名或角色 ID「${contamination.token}」，背景只展示环境`);
    } else {
      problems.push(`场景环境包含人物动作或服装描写「${contamination.token}」，请只保留环境数据`);
    }
    break;
  }
  return problems;
}

/** 用户可编辑的场景提示词也必须通过同一环境边界，不允许用旧的人物/剧情文本绕过。 */
export function scenePromptContaminationProblems(
  prompt: string,
  project: Project,
  extraIdentities: CharacterIdentity[] = []
): string[] {
  const text = prompt.trim();
  if (!text) return ['场景背景提示词为空'];
  const identities = [...projectCharacterIdentities(project), ...extraIdentities];
  const contamination = hasPositiveContamination(text, identities);
  if (!contamination) return [];
  return contamination.identity
    ? [`场景背景提示词包含角色名或角色 ID「${contamination.token}」`]
    : [`场景背景提示词包含人物动作、剧情或服装描写「${contamination.token}」`];
}

/** 生成/审核前必须具备可信环境计划的判定；不修改数据，只给出可操作原因。 */
export function sceneBackgroundPlanProblems(
  project: Project,
  scene: Scene,
  options: { includePrompt?: boolean } = {}
): string[] {
  const problems = environmentCompletenessProblems(scene);
  problems.push(...environmentContaminationProblems(scene, project));
  problems.push(...environmentUiContaminationProblems(scene));
  if (options.includePrompt !== false && scene.prompt.trim()) {
    const projectedPrompt = projectedSceneStoredPrompt(scene);
    problems.push(...scenePromptContaminationProblems(projectedPrompt, project));
    problems.push(...scenePromptUiContaminationProblems(scene.prompt));
  }
  return problems;
}

export function isSceneBackgroundPlanReady(project: Project, scene: Scene): boolean {
  return environmentCompletenessProblems(scene).length === 0 &&
    environmentContaminationProblems(scene, project).length === 0 &&
    environmentUiContaminationProblems(scene).length === 0;
}

/** 背景实际使用的提示词：优先已审核/用户编辑的提示词，其次由环境数据构造。 */
export function effectiveSceneBackgroundPrompt(project: Project, scene: Scene): string {
  const stored = scene.prompt.trim();
  if (stored) {
    // 旧版固定排版句/绑定版式句只在生成投影中忽略；已审核字段与状态保持原样。
    const projected = projectedSceneStoredPrompt(scene);
    const problems = scenePromptContaminationProblems(projected, project);
    if (problems.length) throw new Error(`${problems[0]}。背景只展示环境，人物通过立绘显示；请重新准备当前窗口或改写环境提示词。`);
    const uiProblems = scenePromptUiContaminationProblems(stored);
    if (uiProblems.length) throw new Error(uiProblems[0]);
    if (!projected) throw new Error('场景提示词在移除旧版界面版式后为空。请重写为纯环境画面提示词，并重新审核；已审核字段不会被自动改写。');
    return projected;
  }
  if (!isSceneBackgroundPlanReady(project, scene)) {
    throw new Error('场景背景环境数据尚未准备完整。背景只展示环境，人物通过立绘显示；请在阅读准备中重新生成当前窗口。');
  }
  const built = buildEnvironmentPrompt(sceneEnvironmentOf(scene));
  if (!built) throw new Error('场景背景环境数据为空，请先在阅读准备中补全当前窗口。');
  return built;
}

/** 稳定内容指纹：环境内容 + 最终背景提示词。用于版本、consent、复用与过期判断。 */
export function sceneBackgroundContentKey(scene: Scene): string {
  return JSON.stringify({
    environment: normalizedEnvironmentContent(sceneEnvironmentOf(scene)),
    prompt: scene.prompt.trim()
  });
}

/** 无依赖短摘要，供资产元数据保存 sceneKey。 */
export function sceneBackgroundKeyDigest(scene: Scene): string {
  const input = sceneBackgroundContentKey(scene);
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 同环境复用要求环境内容、最终已审核提示词、当前全书风格三者完全一致。 */
export function scenesShareBackgroundContent(left: Scene, right: Scene): boolean {
  return sceneBackgroundContentKey(left) === sceneBackgroundContentKey(right);
}
