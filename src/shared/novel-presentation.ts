/**
 * 小说演出系统的共享“原文切片”编译器。
 *
 * 本模块只读取原文与已持久化的段落级/段内分析元数据，不修改 Project、Paragraph
 * 或 DialogueLine，也不发起任何模型请求。所有片段的 start/end 都是相对于
 * `paragraph.text` 的 UTF-16 代码单元偏移，左闭右开；文本始终由原文切片得到。
 * 分析元数据不完整或不可信时降级为完整旁白，绝不猜测说话人。
 */
import type { DialogueLine, DialogueSegment, Paragraph, Project } from './schema';
import { CHARACTER_PORTRAIT_EXPRESSIONS } from './constants';
import { activeWorld, worldKnownPerson, worldRecordId } from './worldbible';

export type PresentationSegmentType = 'narration' | 'dialogue' | 'inner_monologue';

export interface NovelPresentationSegment {
  id: string;
  paragraphId: string;
  /** 相对 paragraph.text 的 UTF-16 偏移，左闭右开。 */
  start: number;
  /** 相对 paragraph.text 的 UTF-16 偏移，左闭右开。 */
  end: number;
  type: PresentationSegmentType;
  speakerId: string | null;
  sourceSpeakerId?: string;
  speakerName: string | null;
  emotion: string | null;
  /** 模型给出的可选动作元数据；永远不是原文的一部分。 */
  action?: string | null;
  /** 仅用于降级/诊断的可选原因，不参与显示文本。 */
  reason?: string;
}

export interface SourcePresentationSpan {
  start: number;
  end: number;
}

/** 当前支持的情绪分类。未知值不会进入表情资产枚举，而是由显示层安全回退。 */
export const PRESENTATION_EMOTIONS = [
  'neutral', 'happy', 'sad', 'angry', 'fear', 'surprised', 'thinking', 'embarrassed'
] as const;
export type PresentationEmotion = (typeof PRESENTATION_EMOTIONS)[number];

const EMOTION_ALIASES: Record<string, PresentationEmotion> = {
  neutral: 'neutral', 中性: 'neutral', 平静: 'neutral', 冷静: 'neutral', 淡淡: 'neutral',
  happy: 'happy', joy: 'happy', joyful: 'happy', smile: 'happy', smiling: 'happy',
  开心: 'happy', 高兴: 'happy', 微笑: 'happy', 喜悦: 'happy', 愉快: 'happy', 欣喜: 'happy',
  sad: 'sad', sorrow: 'sad', 悲伤: 'sad', 难过: 'sad', 哀伤: 'sad', 落寞: 'sad', 伤心: 'sad',
  angry: 'angry', anger: 'angry', 愤怒: 'angry', 生气: 'angry', 恼怒: 'angry', 愠怒: 'angry', 发火: 'angry',
  fear: 'fear', afraid: 'fear', scared: 'fear', frightened: 'fear',
  恐惧: 'fear', 害怕: 'fear', 惊恐: 'fear', 畏惧: 'fear', 胆怯: 'fear', 发怵: 'fear',
  surprised: 'surprised', surprise: 'surprised', shocked: 'surprised',
  惊讶: 'surprised', 震惊: 'surprised', 吃惊: 'surprised', 诧异: 'surprised', 意外: 'surprised',
  thinking: 'thinking', thought: 'thinking', 思考: 'thinking', 沉思: 'thinking',
  疑惑: 'thinking', 犹豫: 'thinking', 思索: 'thinking',
  embarrassed: 'embarrassed', embarrassment: 'embarrassed',
  尴尬: 'embarrassed', 害羞: 'embarrassed', 羞怯: 'embarrassed', 脸红: 'embarrassed', 难为情: 'embarrassed'
};

const CUE_EMOTION_PATTERNS: Array<[RegExp, PresentationEmotion]> = [
  [/恐惧|害怕|惊恐|畏惧|胆怯|发怵/, 'fear'],
  [/尴尬|害羞|羞怯|脸红|难为情|窘迫/, 'embarrassed'],
  [/愤怒|生气|恼怒|发火|暴怒|愠怒/, 'angry'],
  [/悲伤|难过|哀伤|落寞|伤心|痛哭/, 'sad'],
  [/惊讶|震惊|吃惊|诧异|意外/, 'surprised'],
  [/开心|高兴|微笑|喜悦|愉快|欣喜/, 'happy'],
  [/思考|沉思|疑惑|犹豫|思索/, 'thinking'],
  [/平静|冷静|淡淡|中性/, 'neutral']
];

/**
 * 归一化情绪标注。已知中英文同义词映射到稳定分类；未知非空值原样保留，
 * 显示层通过 `presentationEmotionAssetKey` 安全回退，绝不扩展旧资产枚举。
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizePresentationEmotion(value: string | null | undefined): string | null {
  const text = asText(value);
  if (!text) return null;
  const key = text.toLowerCase();
  return EMOTION_ALIASES[key] ?? EMOTION_ALIASES[text] ?? text;
}

/**
 * 情绪 → 现有立绘表情槽位。fear/embarrassed 等新分类不在旧资产枚举中，
 * 这里返回 null，让显示层继续使用已审核的基准立绘，而不是强制生成新表情。
 */
export function presentationEmotionAssetKey(value: string | null | undefined): string | null {
  const emotion = normalizePresentationEmotion(value);
  if (!emotion) return null;
  return (CHARACTER_PORTRAIT_EXPRESSIONS as readonly string[]).includes(emotion) ? emotion : null;
}

// ---------- 原文边界识别 ----------

interface TypedSourceSpan extends SourcePresentationSpan {
  type: PresentationSegmentType;
}

const QUOTE_PAIRS: Record<string, string> = {
  '「': '」', '『': '』', '“': '”', '‘': '’', '"': '"'
};
const QUOTE_CLOSERS = new Set(Object.values(QUOTE_PAIRS));
const THOUGHT_CUE = /(?:心里想着|心里想|心想|心中想着|心中想|暗自想|暗想|暗道|心里默念)(?:道)?\s*[：:]?\s*$/u;

const SPEECH_VERB = /(?:轻声|低声|大声|高声|冷冷地|淡淡地|愤怒地|恐惧地|害怕地|笑着|哭着|冷笑|微笑)?(?:说(?:道)?|问(?:道)?|答(?:道)?|道|喊(?:道)?|叫(?:道)?|吼(?:道)?|嚷(?:道)?|念(?:叨)?|嘀咕|嘟囔|喃喃|开口|回答|回应|解释|提醒|警告|补充|宣布|声称|表示|告诉|宣称|低语|叹(?:道)?|骂(?:道)?)/;
const SPEECH_VERB_GLOBAL = new RegExp(SPEECH_VERB.source, 'g');
const SPEECH_VERB_TAIL = /(?:轻声|低声|大声|高声|冷冷地|淡淡地|愤怒地|恐惧地|害怕地|笑着|哭着|冷笑|微笑)?(?:说(?:道)?|问(?:道)?|答(?:道)?|道|喊(?:道)?|叫(?:道)?|吼(?:道)?|嚷(?:道)?|念(?:叨)?|嘀咕|嘟囔|喃喃|开口|回答|回应|解释|提醒|警告|补充|宣布|声称|表示|告诉|宣称|低语|叹(?:道)?|骂(?:道)?)(?:着|了|地|的)?\s*$/;

const GENERIC_SPEAKERS = [
  '女生', '男生', '少女', '少年', '女孩', '男孩', '女人', '男人', '女子', '男子',
  '老人', '老者', '青年', '中年人', '对方', '那人', '此人', '众人', '人群',
  '他们', '她们', '他', '她', '我', '你', '它', '声音', '有人'
];
const PRONOUN_LABELS = new Set(['他', '她', '它', '他们', '她们', '我', '你', '我们', '你们']);
const LABEL_STOPWORDS = new Set([
  '突然', '忽然', '立刻', '马上', '缓缓', '慢慢', '轻轻', '低声', '大声', '高声', '冷冷',
  '淡淡', '愤怒', '恐惧', '害怕', '悲伤', '难过', '开心', '高兴', '惊讶', '震惊', '犹豫',
  '沉思', '平静', '接着', '然后', '随即', '终于', '不禁', '忍不住', '一边', '连忙', '赶紧',
  '转身', '抬头', '低头', '站起', '坐下', '开口', '笑', '哭'
]);

/** 找到所有最外层引号区域（嵌套引号留在外层区域内），包含首尾定界符。 */
function findQuoteRegions(text: string): SourcePresentationSpan[] {
  const regions: SourcePresentationSpan[] = [];
  const stack: Array<{ open: number; close: string }> = [];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (QUOTE_CLOSERS.has(char) && stack.at(-1)?.close === char) {
      const top = stack.pop()!;
      if (stack.length === 0) regions.push({ start: top.open, end: index + 1 });
    } else if (QUOTE_PAIRS[char]) {
      stack.push({ open: index, close: QUOTE_PAIRS[char] });
    }
  }
  return regions;
}

function hasSpeechCueBefore(text: string, regionStart: number): boolean {
  const before = text.slice(0, regionStart);
  if (before.trim() === '') return true;
  const tail = before.slice(Math.max(0, regionStart - 32)).trimEnd();
  if (/[：:]\s*$/.test(tail)) return true;
  if (SPEECH_VERB_TAIL.test(tail) || THOUGHT_CUE.test(tail)) return true;
  // 紧邻上一条已被认定为对白的闭合引号（中间只有标点/空白）也算对白。
  if (/[」』”’"]\s*[，,。.！!？?；;：:]?\s*$/.test(tail)) return true;
  return false;
}

function hasAttributionAfter(text: string, regionEnd: number): boolean {
  const after = text.slice(regionEnd, Math.min(text.length, regionEnd + 28));
  return /^[，,。.!！？?；;：:\s]*(?:[^。！？\n]{0,10}?)(?:说(?:道)?|问(?:道)?|答(?:道)?|喊(?:道)?|叫(?:道)?|吼(?:道)?|嘀咕|嘟囔|喃喃)(?:着|了|道|地|的)?/.test(after);
}

function followingAttribution(text: string, end: number) {
  const suffix = text.slice(end, end + 40).replace(/^[，,。.!！？?；;\s]+/u, '');
  const clause = /^[^，,。.!！？?；;：:\r\n“‘「『"]+/u.exec(suffix)?.[0].trim() ?? '';
  // A colon introduces the next utterance, so that cue cannot identify this one.
  if (!clause || /^[：:]/u.test(suffix.slice(clause.length).trimStart())) return null;
  if (THOUGHT_CUE.test(clause)) return { text: clause, type: 'inner_monologue' as const };
  return SPEECH_VERB_TAIL.test(clause) ? { text: clause, type: 'dialogue' as const } : null;
}

function isSpeechRegion(text: string, region: SourcePresentationSpan, previousDialogueEnd: number): boolean {
  if (previousDialogueEnd >= 0) {
    const gap = text.slice(previousDialogueEnd, region.start);
    if (/^[，,。.！!？?；;：:\s]*$/.test(gap)) return true;
    // “前半句。”某人说，“后半句。” 原文切分必须在模型到达前就保留第二次开口的边界。
    if (/^[^。！？!?；;“”「」『』"\r\n]{1,64}[，,]\s*$/u.test(gap) &&
        (SPEECH_VERB_TAIL.test(gap.replace(/[，,]\s*$/u, '')) ||
         /[。！？!?…][”」』"]$/u.test(text.slice(region.start, region.end)))) return true;
  }
  return hasSpeechCueBefore(text, region.start) || hasAttributionAfter(text, region.end);
}

function lastSpeechVerbIndex(text: string): number {
  SPEECH_VERB_GLOBAL.lastIndex = 0;
  let index = -1;
  let match: RegExpExecArray | null;
  while ((match = SPEECH_VERB_GLOBAL.exec(text)) !== null) {
    index = match.index;
    if (match[0].length === 0) SPEECH_VERB_GLOBAL.lastIndex++;
  }
  return index;
}

function stripEmotionWords(text: string): string {
  let result = text;
  for (const [pattern] of CUE_EMOTION_PATTERNS) result = result.replace(new RegExp(pattern.source, 'g'), '');
  return result.replace(/\s+/g, '');
}

function beforeAddressee(prefix: string): string {
  const addressed = /(?:对|向|朝)[^，。！？\r\n]{1,18}$/u.exec(prefix);
  return addressed && addressed.index > 0 ? prefix.slice(0, addressed.index) : prefix;
}

/** 从对白提示语中提取原文已出现的标签与情绪。 */
function cueMetadata(
  cue: string,
  project?: Project
): { label: string | null; emotion: string | null } {
  const cleaned = cue.trim();
  if (!cleaned) return { label: null, emotion: null };
  let emotion: string | null = null;
  for (const [pattern, canonical] of CUE_EMOTION_PATTERNS) {
    if (pattern.test(cleaned)) { emotion = canonical; break; }
  }

  const withoutColon = cleaned.replace(/[：:]\s*$/, '');
  const verbIndex = THOUGHT_CUE.exec(withoutColon)?.index ?? lastSpeechVerbIndex(withoutColon);

  // 1) 原文明确出现且最靠近说话动词的角色姓名/别名。
  if (project) {
    const prefix = verbIndex >= 0 ? withoutColon.slice(0, verbIndex) : withoutColon;
    const subject = beforeAddressee(prefix);
    let best: { label: string; index: number } | null = null;
    for (const character of project.characters) {
      for (const name of [character.name, ...character.aliases]) {
        const trimmed = name.trim();
        if (!trimmed) continue;
        const index = subject.lastIndexOf(trimmed);
        if (index >= 0 && (!best || index > best.index || (index === best.index && trimmed.length > best.label.length))) {
          best = { label: trimmed, index };
        }
      }
    }
    if (best) return { label: best.label, emotion };
  }

  // 2) 动词前的最后一个短句，去掉情绪词、副词与助词后只剩通用称呼或短姓名。
  const clause = (verbIndex >= 0 ? withoutColon.slice(0, verbIndex) : withoutColon)
    .split(/[，,。.!！？?；;、\s]/u)
    .filter(Boolean)
    .at(-1) ?? '';
  let candidate = stripEmotionWords(clause)
    .replace(/(?:轻声|低声|大声|高声|冷冷地?|淡淡地?|愤怒地?|恐惧地?|害怕地?|笑着|哭着|冷笑|微笑|慢慢|缓缓|轻轻|突然|忽然|立刻|马上)/gu, '')
    .replace(/[地着的]\s*$/u, '')
    .replace(/[，,。.!！？?；;：:\s]+$/u, '')
    .trim();

  for (const generic of GENERIC_SPEAKERS) {
    if (candidate.endsWith(generic)) return { label: generic, emotion };
  }
  if (candidate.length >= 1 && candidate.length <= 4 &&
      !LABEL_STOPWORDS.has(candidate) && !/\s/u.test(candidate)) {
    return { label: candidate, emotion };
  }
  return { label: null, emotion };
}

// 可能尚未建档的排行或称呼。只认分句开头的主语，不把“揪住老三”中的宾语当说话人。
function descriptiveSubject(before: string, project: Project): string | null {
  const clauses = before.split(/[，,]/u).map(part => part.trim()).filter(Boolean);
  const tail = clauses.at(-1) ?? '';
  const subject = /^(?:就|又|便|忙)?(?:对|向|朝)/u.test(tail) ? clauses.at(-2) : tail;
  if (!subject) return null;
  const label = /^(?:然后|随后|于是)?(?:听到|听见)?(?:那|这)?(?:[\p{Script=Han}]{1,8}的那)?(老[大二三四五六七八九十]|[他她][爹娘]|[他她]?[大二三四五六七八九][哥姐]|少年|少女|老人|老者)(?=说|问|答|叫|喊|吼|大叫|大喊|大吼|等得|不服气|这下|在|笑|道|$)/u.exec(subject)?.[1];
  if (!label) return null;
  // 同一位置已有更完整的名字时，避免把“老三叔”等截短。
  return project.characters.some(character => [character.name, ...character.aliases].some(name =>
    name.length > label.length && name.startsWith(label) && subject.includes(name))) ? null : label;
}

/** 找出无引号但“明确标签 + 说话动词 + 冒号”的对白边界。 */
function findUnquotedCue(text: string): { start: number; type: 'inner_monologue' | 'dialogue' } | null {
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== '：' && text[index] !== ':') continue;
    const prefix = text.slice(0, index);
    const tail = prefix.slice(Math.max(0, prefix.length - 48));
    const thought = THOUGHT_CUE.test(tail);
    if (!thought && !SPEECH_VERB_TAIL.test(tail)) continue;
    const metadata = cueMetadata(prefix);
    if (!metadata.label) continue;
    let start = index + 1;
    while (start < text.length && /\s/u.test(text[start])) start++;
    if (start >= text.length) continue;
    return { start, type: thought ? 'inner_monologue' : 'dialogue' };
  }
  return null;
}

function buildTypedSourceSpans(text: string): TypedSourceSpan[] {
  if (!text) return [];
  const regions = findQuoteRegions(text);
  const speechRegions: SourcePresentationSpan[] = [];
  let previousDialogueEnd = -1;
  for (const region of regions) {
    if (isSpeechRegion(text, region, previousDialogueEnd)) {
      speechRegions.push(region);
      previousDialogueEnd = region.end;
    }
  }

  if (speechRegions.length) {
    const spans: TypedSourceSpan[] = [];
    let cursor = 0;
    for (const region of speechRegions) {
      if (region.start > cursor) spans.push({ start: cursor, end: region.start, type: 'narration' });
      const type = THOUGHT_CUE.test(text.slice(cursor, region.start)) ? 'inner_monologue' : 'dialogue';
      spans.push({ start: region.start, end: region.end, type });
      cursor = region.end;
    }
    if (cursor < text.length) {
      const unquoted = findUnquotedCue(text.slice(cursor));
      if (unquoted) {
        spans.push({ start: cursor, end: cursor + unquoted.start, type: 'narration' });
        spans.push({ start: cursor + unquoted.start, end: text.length, type: unquoted.type });
      } else {
        spans.push({ start: cursor, end: text.length, type: 'narration' });
      }
    }
    return spans;
  }

  const unquoted = findUnquotedCue(text);
  if (unquoted) {
    return [
      { start: 0, end: unquoted.start, type: 'narration' },
      { start: unquoted.start, end: text.length, type: unquoted.type }
    ];
  }
  return [{ start: 0, end: text.length, type: 'narration' }];
}

export interface TypedSourcePresentationSpan extends SourcePresentationSpan {
  type: PresentationSegmentType;
}

/**
 * 原文中最外层引号区域（含定界符）。无说话人提示语的引号也可能被分段器
 * 保守地视为旁白，因此场景连续性等“客观环境事实”判断需要额外排除这些区域：
 * 引号里角色说的“下雪了/停电了”不是旁白证据。
 */
export function sourceQuotedRegions(text: string): SourcePresentationSpan[] {
  return findQuoteRegions(text);
}

/**
 * 与 `sourcePresentationSpans` 相同边界，但保留 narration/dialogue/
 * inner_monologue 分类。场景连续性只允许从 narration 取词，引号内对白与
 * 内心独白里的“下雪了/停电了”不是客观环境证据。
 */
export function sourcePresentationTypedSpans(text: string): TypedSourcePresentationSpan[] {
  return buildTypedSourceSpans(text);
}

/**
 * 仅基于原文的稳定分段边界（Ren'Py 实时阅读可在 AI 分析前使用）。
 * 返回覆盖 `text` 的完整有序区间；对白区间包含引号定界符且只出现一次。
 * 嵌套中文引号保留在外层对白区间内；无法确定时整段作为旁白。
 */
export function sourcePresentationSpans(text: string): SourcePresentationSpan[] {
  return sourcePresentationTypedSpans(text).map(span => ({ start: span.start, end: span.end }));
}

// ---------- 说话人约束 ----------

export interface SpeakerResolution {
  speakerId: string | null;
  speakerName: string | null;
}

function matchingCharacters(project: Project, name: string | null | undefined) {
  const key = name?.trim().toLowerCase();
  if (!key) return [];
  return project.characters.filter(character =>
    character.name.trim().toLowerCase() === key ||
    character.aliases.some(alias => alias.trim().toLowerCase() === key)
  );
}

function findCharacter(project: Project, id: string | null | undefined, name: string | null | undefined) {
  if (id) return project.characters.find(character => character.id === id) ?? null;
  const matches = matchingCharacters(project, name);
  return matches.length === 1 ? matches[0] : null;
}

/** 原文里披露的别名优先于角色档案中的主名称。 */
function disclosedNameFor(character: { name: string; aliases: string[] }, context: string): string {
  let best: { alias: string; index: number } | null = null;
  for (const alias of character.aliases) {
    const trimmed = alias.trim();
    if (!trimmed) continue;
    const index = context.lastIndexOf(trimmed);
    if (index >= 0 && (!best || index > best.index || (index === best.index && trimmed.length > best.alias.length))) {
      best = { alias: trimmed, index };
    }
  }
  return best?.alias ?? character.name;
}

function appearancesInContext(project: Project, context: string): string[] {
  const ids: string[] = [];
  for (const character of project.characters) {
    const names = [character.name, ...character.aliases].map(name => name.trim()).filter(Boolean);
    if (names.some(name => context.includes(name))) ids.push(character.id);
  }
  return ids;
}

/**
 * 校验说话人是否有原文依据。未知（null）始终允许；代词只有在上下文中
 * 恰好只有一个可指代角色时才可绑定，否则保持未知。
 *
 * 该实现同时服务于持久化片段与 V0.2.5 锚点编译：分析结果中的新角色
 * 由调用方先用临时 Project 视图注入，再按原文前缀做作者依据校验。
 */
export function resolveGroundedSpeaker(
  project: Project,
  speakerId: string | null | undefined,
  speakerName: string | null | undefined,
  context: string,
  fallbackName?: string | null
): { speaker: SpeakerResolution; problem: string | null } {
  const label = asText(speakerName) || asText(fallbackName);
  const character = findCharacter(project, speakerId ?? null, label || null);

  if (speakerId && !character) return { speaker: { speakerId: null, speakerName: label || null }, problem: '未知角色 ID' };

  if (!character) {
    // A shared alias is not a new, unregistered speaker. Keep the voice
    // unknown when the text doesn't distinguish the two identities.
    if (!label || matchingCharacters(project, label).length > 1) {
      return { speaker: { speakerId: null, speakerName: null }, problem: null };
    }
    // 未登记的角色名/通用称呼必须真实出现在原文上下文中，否则视为编造。
    if (context.includes(label)) {
      const pronounProblem = PRONOUN_LABELS.has(label) && appearancesInContext(project, context).length !== 1
        ? '代词说话人缺少唯一原文依据'
        : null;
      return { speaker: { speakerId: null, speakerName: label }, problem: pronounProblem };
    }
    return { speaker: { speakerId: null, speakerName: null }, problem: '说话人缺少原文依据' };
  }

  if (PRONOUN_LABELS.has(label)) {
    const referenced = appearancesInContext(project, context);
    if (referenced.length !== 1 || referenced[0] !== character.id) {
      return { speaker: { speakerId: null, speakerName: label }, problem: '代词说话人缺少唯一原文依据' };
    }
  } else {
    const knownNames = [character.name, ...character.aliases].map(name => name.trim()).filter(Boolean);
    if (!knownNames.some(name => context.includes(name)) ||
        (label && !knownNames.includes(label))) {
      return { speaker: { speakerId: null, speakerName: null }, problem: '说话人缺少原文依据' };
    }
  }

  return {
    speaker: {
      speakerId: character.id,
      speakerName: label && !PRONOUN_LABELS.has(label) && context.includes(label)
        ? label
        : disclosedNameFor(character, context)
    },
    problem: null
  };
}

export function sourceDialogueAttribution(project: Project, paragraph: Paragraph, start: number, end: number) {
  const text = paragraph.text;
  const quoted = sourceQuotedRegions(text).find(span => span.start <= start && end <= span.end);
  const leading = text.slice(0, quoted?.start ?? start).split(/[。.!！？?；;\r\n」』”’"]/u).at(-1)?.trim() ?? '';
  const before = leading.replace(/[：:，,]\s*$/u, '');
  const namedLabel = /[：:]$/u.test(leading) && findCharacter(project, null, before) ? before : null;
  const subject = /[：:]$/u.test(leading) ? descriptiveSubject(before, project) : null;
  const beforeType = THOUGHT_CUE.test(before) ? 'inner_monologue' as const
    : (namedLabel || subject || SPEECH_VERB_TAIL.test(before)) ? 'dialogue' as const : null;
  const after = quoted ? followingAttribution(text, quoted.end) : null;
  const front = namedLabel || subject ? { label: namedLabel || subject, emotion: null } : beforeType ? cueMetadata(before, project) : null;
  const back = after ? cueMetadata(after.text, project) : null;
  if (front?.label && back?.label && front.label !== back.label) {
    const id = findCharacter(project, null, front.label)?.id;
    if (!id || id !== findCharacter(project, null, back.label)?.id) {
      return { type: null, context: '', label: null, emotion: null, conflict: true };
    }
  }
  const cue = front?.label ? front : back;
  const type = front?.label ? beforeType : after?.type ?? beforeType;
  let context = front?.label ? before : after?.text ?? '';
  if (cue?.label && /^[他她]$/u.test(cue.label)) {
    const index = Number(paragraph.id.slice(2));
    let prior = index - 1;
    while (prior >= 0 && index - prior < 8 && !project.novel.paragraphs[prior]?.text.trim()) prior--;
    const previous = project.novel.paragraphs[prior];
    const sameChapter = project.novel.chapters.some(chapter => chapter.paragraphStartIdx <= prior && index < chapter.paragraphEndIdx);
    if (previous && sameChapter) {
      const narration = buildTypedSourceSpans(previous.text).filter(span => span.type === 'narration')
        .map(span => previous.text.slice(span.start, span.end)).join('\n');
      if (appearancesInContext(project, narration).length === 1) context = `${narration}\n${context}`;
    }
  }
  return { type, context, label: cue?.label ?? null, emotion: cue?.emotion ?? null, conflict: false,
    leadingLabel: beforeType === 'dialogue' ? front?.label : null };
}

/** 只核对模型明确给出的角色。引号中的称呼不算出场证据，不凭相邻顺序猜测轮流发言。 */
function nearbySpeaker(project: Project, paragraph: Paragraph, start: number, end: number,
  id: string | null | undefined, name: string | null | undefined): SpeakerResolution | null {
  const character = findCharacter(project, id, name);
  if (!character || (name && ![character.name, ...character.aliases].includes(name))) return null;
  const quote = sourceQuotedRegions(paragraph.text).find(part => part.start <= start && end <= part.end);
  if (!quote) return null;
  const after = paragraph.text.slice(quote.end, quote.end + 64).trimStart();
  const names = [character.name, ...character.aliases].filter(Boolean).sort((a, b) => b.length - a.length);
  // 引语后的动作可以佐证已标角色，但不能把下一句的发言人倒推给上一句。
  const actor = names.find(label => after.startsWith(label) &&
    /^(?:把|举手|一听|拍了|点了点头|摇了摇头|接着道|说着)/u.test(after.slice(label.length)) &&
    !/^[^。！？“”\n]*[：:]/u.test(after));
  if (actor && findCharacter(project, null, actor)?.id === character.id) {
    return { speakerId: character.id, speakerName: actor };
  }
  if (PRONOUN_LABELS.has(character.name)) return null;
  const index = Number(paragraph.id.slice(2));
  const chapter = project.novel.chapters.find(item => item.paragraphStartIdx <= index && index < item.paragraphEndIdx);
  if (!chapter) return null;
  let from = chapter.paragraphStartIdx;
  for (const scene of project.scenes) {
    if (scene.type === 'background' && scene.paragraphStartIdx <= index &&
        (!scene.narrativeFrame || scene.narrativeFrame === 'current')) from = Math.max(from, scene.paragraphStartIdx);
  }
  let remaining = 5;
  for (let i = index - 1; i >= from && remaining > 0; i--) {
    const previous = project.novel.paragraphs[i];
    if (paragraph.start - previous.start > 640) break;
    if (!previous.text.trim()) continue;
    remaining--;
    const narration = buildTypedSourceSpans(previous.text).filter(part => part.type === 'narration')
      .map(part => previous.text.slice(part.start, part.end)).join('\n');
    const label = names.find(item => !PRONOUN_LABELS.has(item) && narration.includes(item) &&
      findCharacter(project, null, item)?.id === character.id);
    if (!label) continue;
    const suffix = narration.slice(narration.lastIndexOf(label) + label.length);
    if (/^(?:已经|早已|却|并)?(?:离开|走远|不在|不见了|离去|睡着|昏迷|死去)/u.test(suffix)) return null;
    return { speakerId: character.id, speakerName: label };
  }
  return null;
}

export function resolveSourceDialogueSpeaker(project: Project, paragraph: Paragraph, start: number, end: number,
  speakerId?: string | null, speakerName?: string | null) {
  const cue = sourceDialogueAttribution(project, paragraph, start, end);
  if (cue.conflict) return { speaker: { speakerId: null, speakerName: null }, problem: '前后说话提示冲突' };
  if (!cue.label) {
    const quote = sourceQuotedRegions(paragraph.text).find(part => part.start <= start && end <= part.end);
    const before = paragraph.text.slice(0, quote?.start ?? start);
    const context = buildTypedSourceSpans(before).filter(part => part.type === 'narration')
      .map(part => before.slice(part.start, part.end)).join('\n');
    const grounded = resolveGroundedSpeaker(project, speakerId, speakerName, context);
    if (!grounded.problem) return grounded;
    const nearby = nearbySpeaker(project, paragraph, start, end, speakerId, speakerName);
    return nearby ? { speaker: nearby, problem: null } : grounded;
  }
  const matches = PRONOUN_LABELS.has(cue.label) ? appearancesInContext(project, cue.context) : [];
  const speaker = resolveGroundedSpeaker(project, matches.length === 1 ? matches[0] : null, cue.label, cue.context).speaker;
  if (!speaker.speakerId && /^[他她]$/u.test(cue.label) && !matches.length) {
    const nearby = nearbySpeaker(project, paragraph, start, end, speakerId, speakerName);
    if (nearby) return { speaker: nearby, problem: null };
  }
  if (speakerId && speakerId !== speaker.speakerId) return { speaker, problem: '说话人标注与原文提示语不符' };
  if (speakerName && speakerName !== cue.label && speakerName !== speaker.speakerName &&
      (!speaker.speakerId || findCharacter(project, null, speakerName)?.id !== speaker.speakerId)) {
    return { speaker, problem: '说话人名称与原文提示语不符' };
  }
  return { speaker, problem: null };
}

/**
 * Models sometimes include the attribution in an exact dialogue quote. Locate
 * the body before checking the speaker. Only inspect a model-selected range,
 * never add stops to the source-only script (including existing save slots).
 */
export function annotatedSpeechStart(project: Project, paragraph: Paragraph, start: number, end: number,
  speakerId?: string | null, speakerName?: string | null): number {
  const text = paragraph.text.slice(start, end);
  const before = paragraph.text.slice(0, start).trimEnd();
  if (/[：:]$/u.test(before) || /^\s*[“‘「『"]/u.test(text)) return start;
  const actor = findCharacter(project, speakerId, speakerName);
  const names = actor ? [actor.name, ...actor.aliases] : speakerName ? [speakerName] : [];
  // A cue can end with a colon, a comma, or damaged punctuation in imported TXT.
  for (const match of text.matchAll(/[：:，,?]\s*/gu)) {
    const head = text.slice(0, match.index).trim();
    if (!head || /[。！？；;“”「」『』"\r\n]/u.test(head)) break;
    const body = start + match.index + match[0].length;
    if (body >= end) break;
    const colon = /^[：:]/u.test(match[0]);
    const verb = SPEECH_VERB_TAIL.test(head);
    const named = names.some(name => name && head.includes(name));
    const tag = colon && (names.includes(head) || findCharacter(project, null, head) ||
      (!speakerId && !speakerName && !SPEECH_VERB.test(head) && /^[\p{L}\p{N}·]{1,16}$/u.test(head)));
    // “甲问乙：…” includes the addressee. Don't select the last name as speaker.
    const addressed = named && !/[，,]/u.test(head) && lastSpeechVerbIndex(head) > 0;
    if (!tag && !verb && !addressed) continue;
    if (THOUGHT_CUE.test(head) || PRONOUN_LABELS.has(speakerName ?? '')) break;
    if (before && sourceDialogueAttribution(project, paragraph, start, end).type) break;
    return body;
  }
  return start;
}

// Old drafts could lose an unregistered title when speaker validation failed.
// Index only captions, never dialogue text or an inferred character ID.
const captionCache = new WeakMap<Project['dialogueLines'], Map<string, DialogueSegment[]>>();
function nearbyCaption(project: Project, paragraph: Paragraph, subject: string) {
  let captions = captionCache.get(project.dialogueLines);
  if (!captions) {
    captions = new Map();
    for (const line of project.dialogueLines) {
      const titles = line.segments?.filter(s => s.type === 'dialogue' && !s.speakerId && s.speakerName);
      if (titles?.length) captions.set(line.paragraphId, titles);
    }
    captionCache.set(project.dialogueLines, captions);
  }
  const index = Number(paragraph.id.slice(2));
  const chapter = project.novel.chapters.find(c => c.paragraphStartIdx <= index && index < c.paragraphEndIdx);
  if (!chapter) return;
  const matches = new Set<string>();
  for (let i = Math.max(index - 3, chapter.paragraphStartIdx); i < Math.min(index + 4, chapter.paragraphEndIdx); i++) {
    const other = project.novel.paragraphs[i];
    if (i === index || !other) continue;
    for (const part of captions.get(other.id) ?? []) {
      const name = part.speakerName;
      if (name && !PRONOUN_LABELS.has(name) && subject.startsWith(name) &&
          other.text.slice(0, part.start).includes(name)) matches.add(name);
    }
  }
  if (matches.size === 1) return [...matches][0];
}

/** A named model turn can be supported by earlier identity evidence. Never
 * search inside the utterance for the speaker or disclose a future identity. */
export function resolveAnnotatedSpeech(project: Project, paragraph: Paragraph, start: number, end: number,
  speakerId?: string | null, speakerName?: string | null) {
  const result = resolveSourceDialogueSpeaker(project, paragraph, start, end, speakerId, speakerName);
  if (!result.problem && result.speaker.speakerName && (speakerId || speakerName)) return result;
  const cue = sourceDialogueAttribution(project, paragraph, start, end);
  if (cue.conflict || cue.type === 'inner_monologue') return result;
  const prefix = paragraph.text.slice(0, start).trimEnd();
  const head = prefix.split(/[。！？；;“”「」『』"\r\n]/u).at(-1)?.trim().replace(/[：:，,?]$/u, '') ?? '';
  const verb = lastSpeechVerbIndex(head);
  const clause = (verb >= 0 ? head.slice(0, verb) : head).split(/[，,]/u).filter(Boolean).at(-1)?.trim() ?? '';
  const subject = beforeAddressee(clause);
  // A verb can have two named participants. Prefer the model's literal
  // subject over a local "last name before the verb" guess.
  const actor = speakerId ? findCharacter(project, speakerId, null) : null;
  const labels = actor ? [actor.name, ...actor.aliases] : speakerName ? [speakerName] : [];
  const literal = labels.find(label => label && !PRONOUN_LABELS.has(label) && subject.startsWith(label));
  if (literal && (verb >= 0 || subject === literal) &&
      !(cue.label && result.speaker.speakerId && cue.label !== literal && cue.label.startsWith(literal)) &&
      (!actor || findCharacter(project, null, literal)?.id === actor.id)) {
    return resolveGroundedSpeaker(project, speakerId, literal, subject);
  }
  if (!speakerId && !speakerName && clause !== subject && subject && !PRONOUN_LABELS.has(subject)) {
    const name = cueMetadata(subject)?.label;
    if (name) return resolveGroundedSpeaker(project, null, name, subject);
  }
  if (!speakerId && !speakerName && subject && verb >= 0) {
    const caption = nearbyCaption(project, paragraph, subject);
    if (caption) return { speaker: { speakerId: null, speakerName: caption }, problem: null };
  }
  const quoted = sourceQuotedRegions(paragraph.text).some(q => q.start <= start && end <= q.end);
  // Trust a checked, previously introduced speaker on an unquoted model turn,
  // including a role or pronoun in place of the character's proper name.
  if (actor && !quoted && (!speakerName || [actor.name, ...actor.aliases].includes(speakerName)) &&
      !result.speaker.speakerId && worldKnownPerson(project, actor.id, speakerName || actor.name, paragraph.start + start) &&
      project.storyState?.identities.some(i => i.characterId === actor.id && i.presence === 'present' &&
        project.novel.paragraphs[Number(i.evidence.paragraphId.slice(2))]?.end <= paragraph.start + start)) {
    return { speaker: { speakerId: actor.id, speakerName: speakerName || actor.name }, problem: null };
  }
  // Unregistered speakers can have a caption without a portrait. Only accept
  // a literal label at the head of an already annotated turn.
  if (!speakerId && !speakerName && !quoted) {
    const tag = /^\s*([\p{L}\p{N}·]{1,16})[：:]$/u.exec(prefix)?.[1];
    if (tag && !SPEECH_VERB.test(tag)) return resolveGroundedSpeaker(project, null, tag, prefix);
  }
  return result;
}

// ---------- 分析元数据校验与编译 ----------

function isSegmentType(value: unknown): value is PresentationSegmentType {
  return value === 'narration' || value === 'dialogue' || value === 'inner_monologue';
}

/** 校验段内元数据是否完整、连续、按序且不拆 Unicode 字符。 */
function segmentStructureProblem(paragraph: Paragraph, segments: readonly DialogueSegment[]): string | null {
  const text = paragraph.text;
  if (!segments.length) return '缺少段内片段';
  let offset = 0;
  let lastType: PresentationSegmentType | null = null;
  for (const segment of segments as readonly DialogueSegment[]) {
    if (!isSegmentType(segment.type)) return '未知片段类型';
    if (segment.start !== offset || segment.end <= segment.start || segment.end > text.length) {
      return '片段必须按原文 UTF-16 偏移完整连续覆盖';
    }
    if (segment.end < text.length && /[\uD800-\uDBFF]/u.test(text[segment.end - 1])) {
      return '片段不能拆开 Unicode 字符';
    }
    if (segment.start > 0 && /[\uDC00-\uDFFF]/u.test(text[segment.start])) {
      return '片段不能拆开 Unicode 字符';
    }
    if (segment.type === 'narration' && (segment.speakerId || asText(segment.speakerName))) {
      return '旁白片段不能绑定说话人';
    }
    if (segment.type === 'dialogue' && lastType === null && text.slice(offset, segment.end).trim() === '') return '空片段';
    lastType = segment.type;
    offset = segment.end;
  }
  return offset === text.length ? null : '片段没有覆盖段尾原文';
}

function fallbackSegments(paragraph: Paragraph, reason: string): NovelPresentationSegment[] {
  return [{
    id: `${paragraph.id}-s0`,
    paragraphId: paragraph.id,
    start: 0,
    end: paragraph.text.length,
    type: 'narration',
    speakerId: null,
    speakerName: null,
    emotion: null,
    action: null,
    reason
  }];
}

function normalizeStoredTurns(project: Project, paragraph: Paragraph, segments: readonly DialogueSegment[]) {
  // Read through old, unsplit annotations without mutating the opened project.
  const normalized: DialogueSegment[] = [];
  for (const segment of segments) {
    const body = segment.type === 'dialogue' ? annotatedSpeechStart(project, paragraph,
      segment.start, segment.end, segment.speakerId, segment.speakerName) : segment.start;
    if (body === segment.start) {
      normalized.push(segment);
      continue;
    }
    const prior = normalized.at(-1);
    if (prior?.type === 'narration' && !prior.action && !prior.emotion && !prior.reason) {
      normalized[normalized.length - 1] = { ...prior, end: body };
    } else {
      normalized.push({ type: 'narration', start: segment.start, end: body,
        speakerId: null, speakerName: null, emotion: null });
    }
    normalized.push({ ...segment, start: body });
  }
  return normalized;
}

function compileFromModelSegments(
  project: Project,
  paragraph: Paragraph,
  stored: readonly DialogueSegment[]
): NovelPresentationSegment[] | null {
  if (segmentStructureProblem(paragraph, stored)) return null;
  const segments = normalizeStoredTurns(project, paragraph, stored);
  const output: NovelPresentationSegment[] = [];
  let cursor = 0;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (segment.type === 'narration') {
      output.push({
        id: `${paragraph.id}-s${index}`,
        paragraphId: paragraph.id,
        start: segment.start,
        end: segment.end,
        type: 'narration',
        speakerId: null,
        speakerName: null,
        emotion: normalizePresentationEmotion(segment.emotion),
        action: trimOptional(segment.action),
        ...(optionalReason(segment.reason) ? { reason: optionalReason(segment.reason) } : {})
      });
    } else {
      const resolve = segment.type === 'dialogue' ? resolveAnnotatedSpeech : resolveSourceDialogueSpeaker;
      const resolution = resolve(project, paragraph, segment.start, segment.end, segment.speakerId, segment.speakerName);
      // 说话人错误只影响当前引语。保留明确提示语，无法判定时保留未知对白。
      const speaker = resolution.problem
        ? resolveSourceDialogueSpeaker(project, paragraph, segment.start, segment.end).speaker
        : resolution.speaker;
      const corrected = segment.type === 'dialogue' && !!speaker.speakerName;
      if (resolution.problem && !corrected && !sourceQuotedRegions(paragraph.text).some(part =>
        part.start <= segment.start && segment.end <= part.end)) {
        if (segments.length === 1) return null;
        output.push({ id: `${paragraph.id}-s${index}`, paragraphId: paragraph.id, start: segment.start,
          end: segment.end, type: 'narration', speakerId: null, speakerName: null, emotion: null,
          action: null, reason: resolution.problem });
        cursor = segment.end;
        continue;
      }
      output.push({
        id: `${paragraph.id}-s${index}`,
        paragraphId: paragraph.id,
        start: segment.start,
        end: segment.end,
        type: segment.type,
        speakerId: speaker.speakerId,
        speakerName: speaker.speakerName,
        ...(resolution.problem && !speaker.speakerName ? { reason: resolution.problem } : {}),
        emotion: normalizePresentationEmotion(segment.emotion),
        action: trimOptional(segment.action),
        ...(optionalReason(segment.reason) ? { reason: optionalReason(segment.reason) } : {})
      });
    }
    cursor = segment.end;
  }
  return cursor === paragraph.text.length ? output : null;
}

function compileFromLegacyLine(
  project: Project,
  paragraph: Paragraph,
  line: DialogueLine
): NovelPresentationSegment[] {
  const text = paragraph.text;
  if (!text) return [];
  const lineSpeaker = resolveGroundedSpeaker(project, line.speakerId, line.speakerName, text);
  if (lineSpeaker.problem && line.speakerId) {
    return fallbackSegments(paragraph, 'invalid_speaker');
  }
  const lineEmotion = normalizePresentationEmotion(line.emotion);

  if (line.isNarration) {
    return [{
      id: `${paragraph.id}-s0`, paragraphId: paragraph.id, start: 0, end: text.length,
      type: 'narration', speakerId: null, speakerName: null, emotion: lineEmotion, action: null
    }];
  }
  if (line.isInternalThought) {
    return [{
      id: `${paragraph.id}-s0`, paragraphId: paragraph.id, start: 0, end: text.length,
      type: 'inner_monologue',
      speakerId: lineSpeaker.speaker.speakerId,
      speakerName: lineSpeaker.speaker.speakerName,
      emotion: lineEmotion,
      action: null
    }];
  }

  const spans = buildTypedSourceSpans(text);
  const singleDialogue = spans.filter(span => span.type !== 'narration').length === 1;
  return spans.map((span, index) => {
    if (span.type === 'narration') {
      return {
        id: `${paragraph.id}-s${index}`, paragraphId: paragraph.id,
        start: span.start, end: span.end, type: 'narration' as const,
        speakerId: null, speakerName: null, emotion: null, action: null
      };
    }
    const cue = spans[index - 1]?.type === 'narration' ? spans[index - 1] : undefined;
    const metadata = cueMetadata(cue ? text.slice(cue.start, cue.end) : '', project);
    const confirmsAnnotation = metadata.label && lineSpeaker.speaker.speakerId &&
      metadata.label === lineSpeaker.speaker.speakerName;
    const speaker = metadata.label
      ? resolveGroundedSpeaker(project, confirmsAnnotation ? lineSpeaker.speaker.speakerId : null,
        metadata.label, text.slice(0, span.start))
      : resolveGroundedSpeaker(project, singleDialogue ? line.speakerId : null,
        singleDialogue ? line.speakerName : null, text.slice(0, span.start));
    const usableSpeaker = speaker.speaker;
    return {
      id: `${paragraph.id}-s${index}`, paragraphId: paragraph.id,
      start: span.start, end: span.end, type: span.type,
      speakerId: usableSpeaker.speakerId,
      speakerName: usableSpeaker.speakerName,
      emotion: metadata.emotion ?? (singleDialogue || usableSpeaker.speakerId === lineSpeaker.speaker.speakerId
        ? lineEmotion : null),
      action: null
    };
  });
}

function trimOptional(value: string | null | undefined): string | null {
  const trimmed = asText(value);
  return trimmed ? trimmed : null;
}

function optionalReason(value: unknown): string | undefined {
  const trimmed = asText(value);
  return trimmed || undefined;
}

/**
 * 编译一个段落的演出片段。
 *
 * 优先级：
 * 1. 持久化的有效段内元数据（含 inner_monologue/action）；
 * 2. 旧版段落级标注（isNarration/isInternalThought/speaker/emotion）；
 * 3. 纯原文边界（AI 分析尚未完成时也可用）。
 *
 * 元数据无效时降级为“整段旁白”，保留段落位置和原文，不抛错、不改写、
 * 不写回 Project/DialogueLine，也不发起额外请求。
 */
function compileSourceSegments(
  project: Project,
  paragraph: Paragraph,
  line?: DialogueLine | null
): NovelPresentationSegment[] {
  const text = paragraph.text;
  if (!text) return [];
  const annotation = line === null ? undefined : line && line.paragraphId === paragraph.id
    ? line
    : project.dialogueLines.find(item => item.paragraphId === paragraph.id);

  if (annotation) {
    if (annotation.presentationIssue === 'invalid_segments' && !annotation.segments?.length) {
      return fallbackSegments(paragraph, annotation.presentationIssue);
    }
    if (annotation.segments?.length) {
      const compiled = compileFromModelSegments(project, paragraph, annotation.segments);
      if (compiled) return compiled;
      return fallbackSegments(paragraph, 'invalid_segments');
    }
    return compileFromLegacyLine(project, paragraph, annotation);
  }

  const spans = buildTypedSourceSpans(text);
  return spans.map((span, index) => {
    if (span.type === 'narration') {
      return {
        id: `${paragraph.id}-s${index}`, paragraphId: paragraph.id,
        start: span.start, end: span.end, type: 'narration' as const,
        speakerId: null, speakerName: null, emotion: null, action: null
      };
    }
    const metadata = sourceDialogueAttribution(project, paragraph, span.start, span.end);
    const speaker = resolveSourceDialogueSpeaker(project, paragraph, span.start, span.end);
    return {
      id: `${paragraph.id}-s${index}`, paragraphId: paragraph.id,
      start: span.start, end: span.end, type: metadata.type ?? span.type,
      speakerId: speaker.speaker.speakerId,
      speakerName: speaker.speaker.speakerName,
      emotion: metadata.emotion,
      action: null
    };
  });
}

export function compilePresentationSegments(project: Project, paragraph: Paragraph, line?: DialogueLine | null): NovelPresentationSegment[] {
  const result = compileSourceSegments(project, paragraph, line);
  const index = activeWorld(project);
  if (!index?.links.length) return result;
  return result.map(segment => {
    if (!segment.speakerId) return segment;
    const at = paragraph.start + segment.start;
    const concealed = segment.speakerName && index.links.some(link => link.kind === 'character' &&
      link.status === 'confirmed' && link.reveal > at &&
      [link.from, link.to].some(endpoint => endpoint.name === segment.speakerName &&
        (!endpoint.recordId || endpoint.recordId === segment.speakerId))) &&
      !worldKnownPerson(project, segment.speakerId, segment.speakerName, at) &&
      !paragraph.text.slice(0, segment.start).includes(segment.speakerName);
    if (concealed) return { ...segment, speakerId: null, speakerName: null };
    const resolved = worldRecordId(project, 'character', segment.speakerId, at);
    return resolved === segment.speakerId ? segment : { ...segment, speakerId: resolved, sourceSpeakerId: segment.speakerId };
  });
}
