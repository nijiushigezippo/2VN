import { buildDirectionIndex, directedAt, overlayDirection, type DirectionIndex } from './scene-direction';
import { exactSourceQuoteEnd } from './source-integrity';
export { exactSourceQuoteEnd } from './source-integrity';
import { arrivalIn, carryUntil, compatibleTime } from './scene-arrivals';
import { classifySetting, duplicateSettings } from './scene-admission';
import { placeCues, placeMatches, oppositePlace, type PlaceCue } from './scene-semantics';
import { deriveBackgroundIdentity } from './background-reuse';
import { idToIndex } from './novel-parser';
import { sourcePresentationTypedSpans, sourceQuotedRegions } from './novel-presentation';
import type { Paragraph, Project, Scene, SceneTimeline, SceneContinuity, SceneEvidenceRef, SceneNarrativeFrame } from './schema';

/**
 * 当前段落的演出背景范围。`startIdx/endIdx` 是段落下标，`scene` 是已经由
 * 原文确认的地点（可能是本窗口之前的延续）。所有新增字段只描述“能否沿用”
 * 以及原因，绝不包含图片内容或生成建议。
 */
export interface PresentationBackgroundScope {
  directed?: boolean;
  scene: Scene | null;
  key: string | null;
  startIdx: number;
  endIdx: number;
  continuity: SceneContinuity;
  intentionalBlank: boolean;
  undetermined: boolean;
  diagnostic: string | null;
}

interface Boundary {
  start: number;
  revealedAt?: number;
  entryRule?: 2 | 3 | 4;
  expires?: number;
  // 单次现场动作只在本条记录内有效，不能取代主场景。
  insertEnd?: number;
  trigger?: 'darkness' | 'transition';
  blankEnd?: number;
  scene: Scene | null;
  key: string | null;
  continuity: SceneContinuity;
  intentionalBlank: boolean;
  undetermined: boolean;
  diagnostic: string | null;
  /**
   * 已验证连续性在绝对段落下标上的终点（开区间）。只有同一已知地点且
   * 紧邻的分析窗口才允许把终点向后扩展；未知窗口本身不建立新的地点。
   */
  carryEnd: number;
}

interface TimelineCache {
  signature: string;
  boundaries: Boundary[];
  novel: Project['novel'];
  fullText: string;
  sceneRefs: Scene[];
  secondary: Scene[];
  direction?: DirectionIndex;
  snapshot?: SceneTimeline;
}

const timelines = new WeakMap<Project, TimelineCache>();
// Rebind scene references when only image bytes, archive or progress changed.
const latestByNovel = new WeakMap<Project['novel'], TimelineCache>();

// ---------- 仅从旁白取词的保守本地解析 ----------

const NEGATION_PREFIX = /(?:没有|没|不曾|从未|未曾|并非|不是|不|未|无|打算|准备|计划|如果|假如|要是|也许|可能|似乎|仿佛|想要|将要|正要)[^，。；,.;!?！？]{0,4}$/u;

const DARKNESS_PATTERNS: RegExp[] = [
  // A dark setting can still contain visible subjects. Only a loss of the
  // whole field of view should hide both the backdrop and the cast.
  /伸手不见五指|(?:^|[，,。！？；：\s])(?:一片漆黑|漆黑一片)(?=$|[，,。！？；\s])/u,
  /陷入(?:了)?(?:一片)?(?:黑暗|漆黑)|黑暗(?:笼罩|吞没|吞噬)(?:了)?(?:一切|四周|整个|天地)|(?:四周|眼前|周围|一切|视野)被黑暗(?:笼罩|吞没)/u,
  /(?:四周|眼前|周围|双眼|视野)(?:一片)?(?:漆黑|黑暗)(?!之?中|里|的)/u,
  /什么都看不见|什么都看不到|看不见(?:任何(?:东西|事物|光亮|光线)?|一点(?:光亮|光线|光明|亮光)?|周围|眼前)(?=$|[，,。！？；\s])/u,
  /(?:灯|灯光|灯火|烛火|蜡烛|火把|手电)(?:突然|忽然|骤然|瞬间)?(?:熄灭|灭了|熄了|全灭)(?!之?后)/u,
  /停电|断电/u,
  /\b(?:pitch[- ]black|total darkness|complete darkness|blackout)\b/i,
  /\b(?:lights?|lamps?|candles?)\s+(?:went|flickered|blew)\s+out\b/i
];

const TRANSITION_PATTERNS: RegExp[] = [
  // “走进房间 / 回到院子 / 抵达车站”等明确位移。限定 16 字以内，
  // 避免跨句把远处的普通名词误当作新的地点。相互紧邻/嵌套的地点
  // 不能单独证明切换，必须由窗口级连续性声明或明确的位移动词支撑。
  /(?:走进|走入|进入|踏入|跨进|跨入|钻进|闯入|回到|返回|来到|抵达|走到|跑到|开到|驶到|走出|离开|穿过|(?<![关锁合带扣拉推掩戴穿披挂贴写放落留按])[上下]了|登上|爬进)[^，。！？\n]{0,16}(?:室|房|厅|楼|层|街|路|巷|院|门|店|站|馆|场|洞|地下室|仓库|教堂|学校|医院|车厢|电梯|楼梯|房间|屋子)/u,
  /眼前(?:出现|是|变成)(?:一座|一间|一片|一个)/u,
  /(?:离开了|出门了)(?=[。！？；\n]|$)/u,
  /\b(?:entered|walked into|stepped into|stepped out of|arrived at|left the (?:room|house|office|building))\b/i
];
const LIGHT_RESTORED = /(?:燃起|升起|形成|腾起)(?:了)?(?:一[道团片堆])?(?:火墙|大火|火焰|篝火|火光)|(?:点亮|打开|打亮|拧亮|按亮|点燃)(?:了)?(?:手电筒?|探照灯|火把|马灯|煤油灯|蜡烛)|(?:火把|手电筒?|探照灯|阳光|天光)(?:的光柱|的光芒)?照亮|灯(?:重新|再次|又|忽然)?亮(?:了|起来)|灯光(?:重新|再次)?亮|恢复照明|重见光亮|天亮了|(?:终于|渐渐|隐约|又能|重新)(?:能)?看(?:清了|见了|到了)|(?:眼前|四周)(?:又|重新|渐渐)?亮了起来/u;
const VISUAL_CHANGE_PATTERNS = [
  LIGHT_RESTORED, /夜幕降临|天色(?:已|渐渐)?暗了下来|积雪(?:已经)?融化|雨(?:已经)?停了|雪(?:已经)?停了|雨转晴/u
];
const TIME_RESET = /(?:^|[。！？；\n])\s*(一夜过去(?:了)?|(?:翌日|次日|第二天)(?:一早|清晨|早晨|早上|上午|中午|下午|傍晚|夜里)?|数日后|几天后|案发当晚)(?=$|[，,。！？；\s])/u;
const UNCERTAIN_SETTING = /打算|准备(?:在|去)|计划|将要|将于|(?:约定|定于|预计|届时|明天|未来)|如果|假如|(?:那年|当年|曾经|记得)|(?:说|答|问)[，,：:]/u;
const NARRATIVE_CUES: readonly [Exclude<SceneNarrativeFrame, 'current'>, RegExp][] = [
  ['reported', /(?:反映|证称|声称|转述|回忆道|描述道|供述|说起)\s*[：:]|据[^，。；\n]{0,18}(?:所说|回忆|描述|叙述)|(?:证人|目击者)[^，。；\n]{0,10}(?:反映|回忆|称)|\b(?:according to|reported that|claimed that)\b/iu],
  ['flashback', /回想起|回忆(?:起|着|自己|当时|那天|往事|了|[中里])|记忆中|往事浮现|\brecalled\b/iu],
  ['flashback', /(?:^|(?<=[。！？；：:.!?;\n]))\s*(?:(?:[0-9０-９一二三四五六七八九十百千两几多]+|[数几]十)\s*年前|当年|那(?:一)?年|那时候|那时|彼时|从前|很久以前|早年|(?:\d+\s+)?years?\s+(?:earlier|before|ago))(?=\s*(?:[，,。.!！：:]|$))/iu],
  ['dream', /梦里|梦中|梦见|梦到|做了(?:一个)?[噩恶]梦|\b(?:dreamed|dreamt)\b/iu],
  ['mentioned', /提到|提及|谈起|谈到|(?<!回)想起了?|设想|想象|假设|\bmentioned\b/iu]
];
const RETURN_TO_PRESENT = /(?:回到|拉回|带回)(?:了)?(?:现在|现实|当下)|(?:从梦中)?(?:惊醒|醒了过来|醒过来|醒来了|醒了)|(?:从回忆中|从思绪中)回过神来|(?:^|(?<=[。！？；.?!;\n]))\s*(?:如今|而今|现实中|此时的现实中)(?=\s*[，,：:])/u;
const UNQUOTED_SPEECH_CUE = /(?:告诉[^，。；：:\n]{0,16}|说道?|回答|问道)\s*[：:]/u;
const sourceBoundaries = new WeakMap<Project['novel'], { text: string; moves: number[]; dark: number[]; time: Map<number, number>; lastLight: Int32Array }>();

interface NarrativeCue {
  index: number;
  end: number;
  frame: SceneNarrativeFrame;
}

// New recognition rules must not change the original reading unit labels.
// Source segmentation uses the original cue set; extra cues affect staging only.
function narrativeCues(text: string, staging = true): NarrativeCue[] {
  const patterns: [SceneNarrativeFrame, RegExp][] = [...NARRATIVE_CUES, ['current', RETURN_TO_PRESENT]];
  if (staging) patterns.push(
    ['reported', /(?:开始|继续)?讲述\s*[：:]/u],
    ['dream', /做了(?:一个|一场)梦/u],
    ['flashback', /(?:思绪|记忆)(?:又|仿佛)?回到(?:了)?(?:[零一二三四五六七八九十百千万两几数\d]+年前|过去|童年|那年)/u],
    ['current', /(?:回忆|讲述|转述|证词)(?:到此)?结束(?:了)?|讲述完毕|说完了(?=[。！？])/u]
  );
  const cues = patterns.flatMap(([frame, pattern]) => Array.from(text.matchAll(new RegExp(pattern.source, pattern.flags + 'g')))
    .filter(match => !NEGATION_PREFIX.test(text.slice(Math.max(0, match.index - 8), match.index)))
    .map(match => ({ index: match.index, end: match.index + match[0].length, frame })));
  const returns = cues.filter(cue => cue.frame === 'current');
  return cues.filter(cue => cue.frame === 'current' || !returns.some(exit => exit.index <= cue.index && cue.end <= exit.end))
    .sort((a, b) => a.end - b.end || a.index - b.index);
}

function nonCurrentCue(text: string) {
  return narrativeCues(text).find((cue): cue is NarrativeCue & { frame: Exclude<SceneNarrativeFrame, 'current'> } =>
    cue.frame !== 'current') ?? null;
}

export function sourceNarrativeCue(text: string) {
  return nonCurrentCue(text);
}

const frameRegionCache = new WeakMap<Project['novel'], { initial: SceneNarrativeFrame; changes: NarrativeCue[] }[]>();

/**
 * Source-backed narrative changes, indexed by paragraph and UTF-16 offset.
 * A new chapter starts in the current frame. A passing mention is local.
 */
function narrativeFrameTimeline(project: Project) {
  let table = frameRegionCache.get(project.novel);
  if (!table) {
    const chapterStarts = new Set(project.novel.chapters.map(chapter => chapter.paragraphStartIdx));
    let active: SceneNarrativeFrame = 'current';
    const parents: SceneNarrativeFrame[] = [];
    table = project.novel.paragraphs.map((paragraph, index) => {
      if (chapterStarts.has(index)) { active = 'current'; parents.length = 0; }
      const initial = active;
      const changes = narrationParts(paragraph.text, paragraph.text.length).flatMap(part =>
        narrativeCues(paragraph.text.slice(part.start, part.end)).map(cue =>
          ({ ...cue, index: cue.index + paragraph.start + part.start, end: cue.end + paragraph.start + part.start })));
      for (const cue of changes) {
        if (cue.frame === 'mentioned') continue;
        if (cue.frame === 'current') {
          const phrase = project.novel.fullText.slice(cue.index, cue.end);
          if (active === 'dream' && /醒/u.test(phrase)) cue.frame = parents.pop() ?? 'current';
          else parents.length = 0;
        } else if (cue.frame !== active) {
          if (cue.frame === 'dream') parents.push(active);
          else parents.length = 0;
        }
        active = cue.frame;
      }
      return { initial, changes };
    });
    frameRegionCache.set(project.novel, table);
  }
  return table;
}

export function narrativeFrameRegion(
  project: Project,
  paragraphIndex: number,
  sourceEnd = project.novel.paragraphs[paragraphIndex]?.end ?? 0
): Exclude<SceneNarrativeFrame, 'current'> | null {
  const entry = narrativeFrameTimeline(project)[paragraphIndex];
  let frame = entry?.initial;
  for (const cue of entry?.changes ?? []) if (cue.end <= sourceEnd) frame = cue.frame;
  return frame && frame !== 'current' ? frame : null;
}

export function sourceNarrativeFrameContext(project: Project, part: Pick<Paragraph, 'id' | 'start' | 'end'>) {
  const index = idToIndex(part.id);
  const changes = narrativeFrameTimeline(project)[index]?.changes
    .filter(cue => part.start < cue.end && cue.end <= part.end) ?? [];
  return {
    initial: narrativeFrameRegion(project, index, part.start) ?? 'current',
    changes: changes.map(cue => ({
      frame: cue.frame,
      cue: project.novel.fullText.slice(Math.max(part.start, cue.index), cue.end).trim().slice(0, 80),
      after: cue.end - part.start
    }))
  };
}

export function narrativeFrameExit(project: Project, first: number, last: number, entryOffset: number): number | null {
  const timeline = narrativeFrameTimeline(project);
  for (let index = first; index <= last; index++) {
    const exit = timeline[index]?.changes.find(cue => cue.frame === 'current' && cue.end > entryOffset);
    if (exit) return exit.end;
  }
  return null;
}

export function secondaryBackgroundEnd(project: Project, first: number, last: number, entryOffset: number,
  frame: Exclude<SceneNarrativeFrame, 'current' | 'mentioned'>): number {
  const timeline = narrativeFrameTimeline(project);
  let nestedDream: number | undefined;
  for (let index = first; index <= last; index++) {
    const entry = timeline[index];
    if (index > first && entry.initial !== (nestedDream === undefined ? frame : 'dream')) {
      return nestedDream === undefined ? index : nestedDream + 1;
    }
    for (const cue of entry.changes) {
      if (cue.end <= entryOffset || cue.frame === 'mentioned') continue;
      if (cue.frame === frame) { nestedDream = undefined; continue; }
      if (cue.frame === 'dream') { nestedDream ??= index; continue; }
      // A cut within a paragraph is applied at its exact offset by the resolver.
      return (nestedDream ?? index) + 1;
    }
  }
  return (nestedDream ?? last) + 1;
}

function lastGroundedCue(text: string, patterns: readonly RegExp[]): number {
  let last = -1;
  for (const pattern of patterns) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = global.exec(text)) !== null) {
      const prefix = text.slice(Math.max(0, match.index - 8), match.index);
      if (!NEGATION_PREFIX.test(prefix)) last = Math.max(last, match.index);
      if (match[0].length === 0) global.lastIndex++;
    }
  }
  return last;
}

function matchOutsideNegation(text: string, patterns: readonly RegExp[]): boolean {
  return lastGroundedCue(text, patterns) >= 0;
}

function lightingAt(text: string, localEnd: number) {
  const narration = groundedNarrativeText(text, localEnd);
  const dark = lastGroundedCue(narration, DARKNESS_PATTERNS);
  const light = lastGroundedCue(narration, [LIGHT_RESTORED]);
  return dark > light ? 'dark' : light >= 0 ? 'lit' : null;
}

export function narrationParts(text: string, localEnd: number): { start: number; end: number }[] {
  const quoted = sourceQuotedRegions(text);
  const parts: { start: number; end: number }[] = [];
  for (const span of sourcePresentationTypedSpans(text)) {
    if (span.type !== 'narration') continue;
    const end = Math.min(span.end, localEnd);
    if (end <= span.start) continue;
    // 分段器在没有说话人提示时会把引号保守地留在 narration 中；这里仍按
    // 原文引号区域扣除，确保对白里的环境词不会成为连续性/黑暗证据。
    let pieces: Array<{ start: number; end: number }> = [{ start: span.start, end }];
    for (const quote of quoted) {
      pieces = pieces.flatMap(piece => {
        if (quote.end <= piece.start || quote.start >= piece.end) return [piece];
        const output: Array<{ start: number; end: number }> = [];
        if (piece.start < quote.start) output.push({ start: piece.start, end: Math.min(quote.start, piece.end) });
        if (quote.end < piece.end) output.push({ start: Math.max(quote.end, piece.start), end: piece.end });
        return output;
      });
    }
    for (const piece of pieces) {
      if (piece.end > piece.start) parts.push(piece);
    }
  }
  return parts;
}

function narrationSlice(text: string, localEnd: number): string {
  return narrationParts(text, localEnd).map(({ start, end }) => text.slice(start, end)).join('\n');
}

/**
 * 同一段内可能先转述、再入梦。只在原文的叙述分句间增加选图位置，
 * 不依赖模型提案或图片是否已到达，保证续读、回滚及存档使用相同的原文偏移。
 */
export function sourceFrameReadingCuts(text: string): number[] {
  if (!narrativeCues(text, false).some(cue => cue.frame !== 'current')) return [];
  const cuts: number[] = [];
  for (const part of narrationParts(text, text.length)) {
    const body = text.slice(part.start, part.end);
    const cues = narrativeCues(body, false).filter(cue => cue.frame !== 'mentioned');
    const visibleEnd = body.trimEnd().length;
    for (const [index, cue] of cues.entries()) {
      if (cue.frame === 'current') continue;
      const until = cues[index + 1]?.index ?? body.length;
      let previous = cue.end;
      let shortPause: number | undefined;
      const breaks = body.slice(cue.end, until).matchAll(/[，,。！？!?；;…]+/gu);
      for (const match of breaks) {
        const at = cue.end + match.index;
        const end = at + match[0].length;
        if (end >= visibleEnd || at === cue.end || /^(?:\p{Mark}|\u200d)/u.test(body.slice(end, end + 2))) continue;
        // 合并短状语，避免把“当时，”一类片段单独放在一页。
        if (/^[，,]+$/u.test(match[0]) && at - previous < 12) {
          shortPause = end;
          continue;
        }
        cuts.push(part.start + end);
        previous = end;
      }
      // 短证词、短梦境也要保留至少一个可用的分句边界。
      if (previous === cue.end && shortPause !== undefined) cuts.push(part.start + shortPause);
    }
  }
  return cuts;
}

/**
 * 只保留原文中“旁白”部分的已揭露文本，供体验层或分析层做保守关键词判断。
 * 引号对白、内心独白以及 localEnd 之后的原文都不会进入结果。
 */
export function groundedNarrativeText(text: string, localEnd: number = text.length): string {
  const narration = narrationSlice(text, Math.max(0, Math.min(text.length, localEnd)));
  const speech = UNQUOTED_SPEECH_CUE.exec(narration);
  const limit = speech?.index ?? narration.length;
  const parts: string[] = [];
  let start: number | null = 0;
  for (const cue of narrativeCues(narration.slice(0, limit))) {
    if (cue.frame === 'current') {
      start ??= cue.end;
    } else if (start !== null) {
      parts.push(narration.slice(start, Math.max(start, cue.index)));
      start = null;
    }
  }
  if (start !== null) parts.push(narration.slice(start, limit));
  return parts.join('\n');
}

export function sourceNarrationContains(text: string, quote: string, localEnd: number): boolean {
  const narration = narrationSlice(text, localEnd);
  const speech = UNQUOTED_SPEECH_CUE.exec(narration);
  return narration.slice(0, speech?.index ?? narration.length).includes(quote);
}

/** 原文旁白是否明确描述了“看不见”的黑暗状态。引号内对白不参与判断。 */
export function detectedGroundedDarkness(text: string, localEnd: number = text.length): boolean {
  return DARKNESS_PATTERNS.some(pattern => pattern.test(text)) && lightingAt(text, localEnd) === 'dark';
}

// 没有引号的转述、监控记录和待查事项中也会出现移动动词。
// 保留转述前已经发生的动作；不改变阅读切片、梦境和回忆的原文偏移。
export function currentSettingText(text: string, localEnd = text.length): string {
  const narration = groundedNarrativeText(text, localEnd);
  const report = /(?:说道?|回答|问道|回忆道|讲述道|反映|表示|声称|证实)\s*[，,]|(?:监控(?:录像)?|录像|视频|记录|画面)显示[，,：:]|(?:^|\n)\s*(?!此刻|地点|场景|镜头)[\p{Script=Han}A-Za-z0-9·]{1,12}[：:]/u;
  // “说完”之后可以有真正的转场。换行保留分句边界，防止前后词语拼出位移。
  return narration.split(/(?=说完[，,]|说罢[，,]|回到现实[，,])/u)
    .map(part => part.slice(0, report.exec(part)?.index ?? part.length))
    .join('\n').replace(/(?:是否|有没有|曾经)[^。！？；\n]*/gu, '\n');
}

/** 原文旁白是否出现明确的位置移动；用于旧数据的保守 fallback。 */
export function detectedGroundedTransition(text: string, localEnd: number = text.length): boolean {
  return matchOutsideNegation(currentSettingText(text, localEnd), TRANSITION_PATTERNS);
}

/**
 * 该段落是否构成一次“演出设置中断”：位移、明确黑暗、时间跳转或可见状态变化。
 * 相邻场景只有在没有此类中断时才可视为同一地点延续并合并，避免把昼夜/换场折叠。
 */
export function presentationBreakAt(project: Pick<Project, 'novel'>, index: number): boolean {
  const paragraph = project.novel.paragraphs[index];
  if (!paragraph) return false;
  if (TIME_RESET.test(paragraph.text)) return true;
  const narration = narrationSlice(paragraph.text, paragraph.text.length);
  return narrativeCues(narration).some(cue => cue.frame !== 'mentioned') ||
    matchOutsideNegation(narration, TRANSITION_PATTERNS) ||
    matchOutsideNegation(narration, DARKNESS_PATTERNS) ||
    matchOutsideNegation(narration, VISUAL_CHANGE_PATTERNS);
}

/** Unique, verbatim UTF-16 anchor. Repeated quotes must be expanded by the reviewer. */
export function sceneNarrativeFrame(project: Project, scene: Scene): SceneNarrativeFrame {
  if (scene.narrativeFrame) return scene.narrativeFrame;
  const paragraph = project.novel.paragraphs[scene.paragraphStartIdx];
  if (!paragraph) return scene.narrativeFrame ?? 'current';
  const narration = narrationSlice(paragraph.text, paragraph.text.length);
  const cue = narrativeCues(narration).at(-1);
  // A current movement before a quotation/report still counts as current.
  if (cue && !matchOutsideNegation(narration.slice(0, cue.index), TRANSITION_PATTERNS)) return cue.frame;
  return 'current';
}

export function secondarySceneCovers(project: Project, index: number): boolean {
  return project.scenes.some(scene => scene.type === 'background' && scene.paragraphStartIdx <= index &&
    index < scene.paragraphEndIdx && sceneNarrativeFrame(project, scene) !== 'current');
}

export function hasFrameBackgroundEvidence(project: Project, scene: Scene, throughOffset = Infinity): boolean {
  if (directionIndex(project)?.ids.has(scene.id)) {
    return scene.evidenceRefs.some(ref=>{ const at=exactSourceQuoteEnd(project,ref); return at!==null && at<=throughOffset; });
  }
  return legacyFrameEvidence(project,scene,throughOffset);
}

function legacyFrameEvidence(project: Project, scene: Scene, throughOffset = Infinity): boolean {
  return scene.evidenceRefs.some(ref => {
    const index = idToIndex(ref.paragraphId);
    const end = exactSourceQuoteEnd(project, ref);
    return end !== null && end <= throughOffset && scene.paragraphStartIdx <= index && index < scene.paragraphEndIdx &&
      narrativeFrameRegion(project, index, end) === scene.narrativeFrame;
  });
}

const UNKNOWN_LOCATION = /^(?:未明确地点|地点不明|地点未明确|未说明|未知(?:地点)?|未确定|不详|unknown|unspecified)$/iu;

function scenePlaceNames(scene: Scene): string[] {
  return [scene.locationCanonicalName, scene.location, ...(scene.locationAliases ?? [])]
    .flatMap(name => name?.trim() && !UNKNOWN_LOCATION.test(name.trim()) ? [name.trim()] : []);
}

interface SettingEntry { index: number; offset: number; kind?: 'location' | 'insert' | 'arrival' }

/** 无移动动词的定场。引文应独立交代地点，不能把相邻房间当作目的地。 */
function locativeSetting(scene: Scene, setting: string, rest: string): SettingEntry['kind'] {
  if (/听说|据说|打听|看见|望向|隔壁|旁边|对面|附近是|考虑|挑选|选定|约在|曾在|原来在/u.test(setting)) return;
  const lead = setting.split(/[，,]/u)[0].trim();
  for (const name of scenePlaceNames(scene)) {
    const at = setting.indexOf(name);
    if (at < 0) continue;
    const prefix = setting.slice(0, at);
    if (/(?:^|[，,])\s*(?:我们|他们|她们|大家|众人|他|她|我)?进了$/u.test(prefix) &&
        /^(?:[，,。！？；\s]|$)/u.test(setting.slice(at + name.length) || rest)) return 'arrival';
    // “教学楼会议室内，……”既可匹配“会议室”，也可匹配“会议室内”。
    if (lead.includes(name) && (!prefix || /^[\p{Script=Han}A-Za-z0-9]{1,8}(?:楼|栋|层|馆|区|院|校)$/u.test(prefix)) &&
        /(?:里面|里|内|中)$/u.test(lead) && /^(?:里面|里|内|中)?$/u.test(lead.slice(at + name.length)) &&
        (lead.length < setting.length || /^[，,]/u.test(rest))) return 'location';
    if (scene.paragraphEndIdx > scene.paragraphStartIdx + 1 && at === 0 &&
        /^(?:位于|坐落在).+/u.test(setting.slice(name.length))) return 'location';
    // 单次发现物品不能证明后续情节一直发生在此处。
    if (/在[^，,。！？；]{0,12}$/u.test(prefix) && !/没有|并未|未能|没能|可能|或许/u.test(setting) &&
        /^(?:里|内|中)?(?:找到了|发现了|搜到了|抓获了)/u.test(setting.slice(at + name.length))) return 'insert';
  }
}

function staticSettingEntry(project: Project, scene: Scene): SettingEntry | null {
  if (scene.narrativeFrame && scene.narrativeFrame !== 'current') return null;
  const names = scenePlaceNames(scene);
  let earliest: SettingEntry | null = null;
  for (const ref of scene.evidenceRefs) {
    const index = idToIndex(ref.paragraphId);
    if (index < scene.paragraphStartIdx || index >= scene.paragraphEndIdx || !names.some(name => ref.quote.includes(name))) continue;
    const offset = exactSourceQuoteEnd(project, ref);
    if (offset === null || (earliest && offset >= earliest.offset)) continue;
    const paragraph = project.novel.paragraphs[index];
    const end = offset - paragraph.start;
    const narration = currentSettingText(paragraph.text, end);
    if (!narration.endsWith(ref.quote)) continue;
    const clause = narration.split(/[。！？；\n]/u).filter(Boolean).at(-1) ?? '';
    if (UNCERTAIN_SETTING.test(clause) || /门外|旁边|对面|附近/u.test(paragraph.text.slice(end, end + 4))) continue;
    const established = names.some(name => {
      const place = name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
      const posture = new RegExp(`(?:站|坐|躺|蹲|等候|留|待|聚|守|身处|呆)在${place}(?:里面|里|内|中)?(?=$|[，,。！？；\\s])`, 'u');
      const action = new RegExp(`在${place}(?:里面|里|内|中)?(?:原地|正在)?(?:待命|等候|开会|集合|办公|对坐)`, 'u');
      // 地点是"人所在/被人使用"的设置，而不只是对另一个空间的描写。
      // 只接受人物占据与活动（只剩、坐满、接待等），不接受"堆放纸箱"这类
      // 物件描述，避免把旁观到的另一个房间误当当前场景。
      const occupied = new RegExp(`${place}(?:里面|里|内|中|上)?(?:只)?(?:剩[下余]|坐满|站满|挤满|聚满|聚集|集合|开会|办公|对坐|等候|等待|接待|招待)`, 'u');
      // “傍晚，店子打烊”描述正在发生的布景动作，要求独立陈述，排除“听说店子打烊了”。
      const business = new RegExp(`^(?:(?:清晨|早上|上午|中午|下午|傍晚|晚上|夜里)[，,]\\s*)?${place}(?:刚|已(?:经)?|正在)?(?:打烊|开门营业)(?:了)?(?=$|[，,])`, 'u');
      const setting = clause.trimStart();
      const businessMatch = business.exec(setting);
      const completeBusiness = !!businessMatch && (businessMatch[0].length < setting.length ||
        /^(?:$|[，,。！？；\n])/u.test(paragraph.text.slice(end)));
      return completeBusiness || matchOutsideNegation(clause, [posture, action, occupied]);
    });
    if (established) earliest = { index, offset };
    else {
      const kind = locativeSetting(scene, clause.trim(), paragraph.text.slice(end));
      if (kind) earliest = { index, offset, kind };
    }
  }
  return earliest;
}

/** Presentation can use a grounded locative clause without changing the saved generation plan. */
export function presentationSceneFrame(project: Project, scene: Scene): SceneNarrativeFrame {
  return sourceEntries(project, scene).entry ? 'current' : sceneNarrativeFrame(project, scene);
}

// Model roles are proposals. Require a unique current-narrator location and
// an action or an independent setting clause. Mentions cannot redirect the reader.
function validatedSettingEntry(project: Project, scene: Scene, sameLocation: boolean): SettingEntry | null {
  if (!scene.settingRole || scene.narrativeFrame !== 'current' ||
      (scene.settingRole === 'continue' && !sameLocation)) return null;
  const index = scene.paragraphStartIdx;
  const p = project.novel.paragraphs[index];
  for (const ref of scene.evidenceRefs) {
    if (!p || ref.paragraphId !== p.id) continue;
    const offset = exactSourceQuoteEnd(project, ref);
    if (offset === null) continue;
    const text = currentSettingText(p.text, offset - p.start);
    if (!text.endsWith(ref.quote)) continue;
    const clause = text.trim().split(/[。！？；\n]/u).at(-1) ?? '';
    if (!clause || UNCERTAIN_SETTING.test(clause) ||
        /隔壁|对面|旁边|附近|听说|看见|望向|远处|约在|选定|挑选|否认|没有|并未|想去|准备去/u.test(clause)) continue;
    for (const name of scenePlaceNames(scene)) {
      const at = clause.indexOf(name);
      if (at < 0 || !ref.quote.includes(name)) continue;
      const after = clause.slice(at + name.length);
      const before = clause.slice(0, at);
      const local = /(?:正在|仍在|还在|就在|身在|位于|围坐在|聚在|留在|在)$/u.test(before);
      const occupied = /^(?:里面|里|内|中)?[，,]?(?:众人|大家|人们|他们|她们|我们|围坐|挤着|坐着|站着|传来掌声|议论纷纷)/u.test(after);
      if ((local && (occupied || /(?:讨论|交谈|审问|调查|搜查|喝茶|吃饭|工作|等待|休息|开会)/u.test(after))) ||
          (!before && occupied && !/的(?:人|灯)/u.test(after))) {
        return { index, offset, kind: 'location' };
      }
    }
  }
  return null;
}

function movementTo(text: string, names: readonly string[]): boolean {
  const destination = /(?:走进|走入|进入|踏入|跨进|跨入|钻进|闯入|回到|返回|来到|抵达|走到|跑到|开到|驶到|爬进|眼前(?:出现|是|变成)|\b(?:entered|walked into|stepped into|arrived at)\b)[^，。！？；\n]{1,24}/giu;
  return [...text.matchAll(destination)].some(match =>
    !NEGATION_PREFIX.test(text.slice(Math.max(0, match.index - 8), match.index)) &&
    names.some(name => match[0].includes(name)));
}

export function sceneTransitionOffset(project: Project, scene: Scene, allowVisualChange = false): number | null {
  if (sceneNarrativeFrame(project, scene) !== 'current') return null;
  const names = scenePlaceNames(scene);
  const ref = scene.transitionEvidence;
  if (ref) {
    const index = idToIndex(ref.paragraphId);
    if (index < scene.paragraphStartIdx || index >= scene.paragraphEndIdx) return null;
    const end = exactSourceQuoteEnd(project, ref);
    const paragraph = project.novel.paragraphs[index];
    if (end === null || !currentSettingText(paragraph.text, end - paragraph.start).includes(ref.quote)) return null;
    const quote = ref.quote;
    const establishesPlace = /^(?:此刻|这时|与此同时|同一时间|翌日|次日|当晚|镜头转到|场景转到|地点[：:])/u.test(quote.trim()) &&
      names.some(name => quote.includes(name));
    return movementTo(quote, names) || establishesPlace ||
      (allowVisualChange && matchOutsideNegation(quote, VISUAL_CHANGE_PATTERNS)) ? end : null;
  }
  // 即使旧记录没保存 transitionEvidence，包含明确到达动作的地点引文也能作为精确锚点。
  const movementOffsets = scene.evidenceRefs.flatMap(evidence => {
    if (idToIndex(evidence.paragraphId) !== scene.paragraphStartIdx || !movementTo(evidence.quote, names)) return [];
    const end = exactSourceQuoteEnd(project, evidence);
    const paragraph = project.novel.paragraphs[scene.paragraphStartIdx];
    const narration = end === null ? '' : currentSettingText(paragraph.text, end - paragraph.start);
    return end !== null && narration.endsWith(evidence.quote) && movementTo(narration, names) ? [end] : [];
  });
  if (movementOffsets.length) return Math.min(...movementOffsets);
  // A legacy record can only cut on a real movement towards its own location.
  // Only its opening paragraph is inferred, so later plot events cannot
  // retrospectively establish the setting of the whole record.
  const paragraph = project.novel.paragraphs[scene.paragraphStartIdx];
  return paragraph && movementTo(currentSettingText(paragraph.text), names) ? paragraph.end : null;
}

function sourceBoundaryParagraphs(novel: Project['novel']) {
  const cached = sourceBoundaries.get(novel);
  if (cached?.text === novel.fullText) return cached;
  const moves: number[] = [];
  const dark: number[] = [];
  const time = new Map<number, number>();
  // lastLight[i] is the last paragraph with confirmed light strictly before i.
  // The active paragraph is always checked separately up to the revealed offset.
  const lastLight = new Int32Array(novel.paragraphs.length + 1);
  lastLight[0] = -1;
  novel.paragraphs.forEach((paragraph, index) => {
    lastLight[index + 1] = LIGHT_RESTORED.test(paragraph.text) &&
      lightingAt(paragraph.text, paragraph.text.length) === 'lit' ? index : lastLight[index];
    if (TRANSITION_PATTERNS.some(pattern => pattern.test(paragraph.text)) &&
        detectedGroundedTransition(paragraph.text)) moves.push(index);
    if (DARKNESS_PATTERNS.some(pattern => pattern.test(paragraph.text)) &&
        matchOutsideNegation(groundedNarrativeText(paragraph.text), DARKNESS_PATTERNS)) dark.push(index);
    if (TIME_RESET.test(paragraph.text)) {
      const cue = TIME_RESET.exec(groundedNarrativeText(paragraph.text))?.[1];
      const offset = cue && exactSourceQuoteEnd({ novel }, { paragraphId: paragraph.id, quote: cue });
      if (typeof offset === 'number') time.set(index, offset);
    }
  });
  const result = { text: novel.fullText, moves, dark, time, lastLight };
  sourceBoundaries.set(novel, result);
  return result;
}

// ---------- 时间线 ----------

function entryContinuity(entry: Project['analysisHistory'][number]): SceneContinuity | null {
  if (entry.sceneContinuity) return entry.sceneContinuity;
  // `scenes` indicates records were extracted. It supplies no transition evidence.
  if (entry.sceneDisposition === 'continues') return 'continue';
  if (entry.sceneDisposition === 'unknown') return 'undetermined';
  return null;
}

function boundaryDiagnostic(kind: 'undetermined' | 'change' | 'blank', source: 'model' | 'legacy'): string {
  if (kind === 'blank') {
    return source === 'model'
      ? '分析结果声明原文为明确黑暗/不可辨认的演出。'
      : '旧数据分析未标注连续性；旁白明确出现黑暗或不可辨认描写。';
  }
  if (kind === 'change') {
    return source === 'model'
      ? '分析结果声明了新的地点，但本窗口没有提供可验证的场景资料。'
      : '旧数据分析未标注连续性；旁白明确出现位置移动。';
  }
  return source === 'model'
    ? '分析结果未提供可验证的连续地点。'
    : '旧数据分析未标注连续性，且前后地点无法验证。';
}

function firstGroundedParagraph(
  project: Project,
  startIdx: number,
  endIdx: number,
  kind: 'darkness' | 'transition',
  offscreen: (index: number) => boolean
): number | null {
  const start = Math.max(0, startIdx);
  const end = Math.min(project.novel.paragraphs.length, endIdx);
  for (let index = start; index < end; index++) {
    const paragraph = project.novel.paragraphs[index];
    if (!paragraph || offscreen(index)) continue;
    if (kind === 'darkness' && detectedGroundedDarkness(paragraph.text)) return index;
    if (kind === 'transition' && detectedGroundedTransition(paragraph.text)) return index;
  }
  return null;
}

function compareBoundaries(a: Boundary, b: Boundary): number {
  return a.start - b.start || (a.revealedAt ?? -1) - (b.revealedAt ?? -1) ||
    (a.scene?.id ?? '').localeCompare(b.scene?.id ?? '');
}

function latestBoundaryAt(boundaries: readonly Boundary[], paragraphIndex: number): Boundary | null {
  let left = 0;
  let right = boundaries.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (boundaries[middle].start <= paragraphIndex) left = middle + 1;
    else right = middle;
  }
  return boundaries[left - 1] ?? null;
}

/**
 * 时间线签名覆盖所有会影响地点身份/连续性判断的持久化字段，但只取原文的
 * 结构信息（原文不可变且长度巨大）。这样即使 Project 对象被原地修改，
 * WeakMap 也不会继续返回旧边界。签名不缓存图片数据，也不触发任何 I/O。
 */
function timelineSignature(project: Project): string {
  return JSON.stringify([
    project.storyState?.facts.filter(f=>f.kind==='event').map(f=>[f.evidence,f.certainty,f.frames,f.revealOffset]),
    project.visualStyle, project.sceneDirection, project.sceneReturns, project.worldBible?.revision,
    project.scenes.filter(scene => scene.type === 'background').map(scene => [
      scene.id,
      scene.type,
      scene.narrativeFrame,
      scene.transitionEvidence, scene.settingRole, scene.settingReview, scene.recoveredLocation, scene.coverageReview,
      scene.paragraphStartIdx,
      scene.paragraphEndIdx,
      scene.location,
      scene.locationId ?? null,
      scene.locationCanonicalName ?? null,
      scene.locationAuthority ?? null,
      scene.locationAliases ?? null,
      scene.backgroundVisual ?? null,
      scene.environment ?? null,
      scene.prompt,
      scene.promptStatus,
      scene.promptVersion,
      scene.backgroundPromptOverride ?? null,
      scene.evidenceRefs
    ]),
    project.analysisHistory.map(entry => [
      entry.timestamp,
      entry.chunkStartIdx,
      entry.chunkEndIdx,
      entry.success,
      entry.sceneDisposition ?? null,
      entry.sceneContinuity ?? null
    ])
  ]);
}

type ReturnLink = NonNullable<Project['sceneReturns']>[number];

// Only a unique, already established location can supply a missing return.
// Do not substitute a similar room, a different variant, or evidence from the future.
function returnAt(project: Project, index: number, established: Boundary[]): ReturnLink | null {
  const p = project.novel.paragraphs[index];
  if (!p || established.some(b => b.start === index && b.scene) || TIME_RESET.test(p.text)) return null;
  const narration = currentSettingText(p.text);
  const destinations = [...narration.matchAll(/(?:回到|返回|重新走进)(?:了)?([^，,。！？；\n]{2,32})/gu)];
  if (destinations.length !== 1) return null;
  const [match] = destinations;
  if (NEGATION_PREFIX.test(narration.slice(0, match.index)) || UNCERTAIN_SETTING.test(narration.slice(0, match.index))) return null;
  const ref = { paragraphId: p.id, quote: match[0] };
  const at = exactSourceQuoteEnd(project, ref);
  if (!at || narrativeFrameRegion(project, index, at) || !currentSettingText(p.text, at - p.start).endsWith(ref.quote)) return null;
  const candidates = new Set<string>();
  for (const b of established) {
    if (!b.scene || b.insertEnd || b.start >= index || (b.revealedAt ?? 0) > p.start) continue;
    if (scenePlaceNames(b.scene).some(name => name.length >= 2 && match[1].startsWith(name) &&
        /^(?:里|内|中|里面)?$/u.test(match[1].slice(name.length)))) candidates.add(b.scene.id);
  }
  if (candidates.size !== 1) return null;
  return { sceneId: [...candidates][0], evidence: ref };
}

// Source analysis is incremental across windows. An image, prompt or style
// revision does not require parsing the same narration again.
type SourceEntry = { key: string; entry: SettingEntry | null; move: number | null; same: number | null };
const sourceEntriesByNovel = new WeakMap<Project['novel'], Map<string, SourceEntry>>();
function sourceEntries(project: Project, scene: Scene) {
  let entries = sourceEntriesByNovel.get(project.novel);
  if (!entries) sourceEntriesByNovel.set(project.novel, entries = new Map());
  const key = JSON.stringify([scene.paragraphStartIdx, scene.paragraphEndIdx, scenePlaceNames(scene),
    scene.narrativeFrame, scene.transitionEvidence, scene.evidenceRefs]);
  const known = entries.get(scene.id);
  if (known?.key === key) return known;
  const move = sceneTransitionOffset(project, scene);
  const row = { key, entry: staticSettingEntry(project, scene), move,
    same: move ?? (scene.transitionEvidence ? sceneTransitionOffset(project, scene, true) : null) };
  entries.set(scene.id, row);
  return row;
}

// A place proposal is not permission to paint. A second opinion may only
// resolve ambiguous, source-bound proposals; it cannot override a hard veto.
export function settingProposal(project:Project, scene:Scene) {
  if (scene.type!=='background' || !['current','mentioned'].includes(scene.narrativeFrame ?? '') ||
      scene.locationAuthority==='manual' || UNKNOWN_LOCATION.test(scene.location.trim())) return;
  const index=scene.paragraphStartIdx;
  const p=project.novel.paragraphs[index];
  if (!p) return;
  for (const ref of scene.evidenceRefs) {
    if (ref.paragraphId!==p.id || !ref.quote.includes(scene.location)) continue;
    const offset=exactSourceQuoteEnd(project,ref);
    if (offset===null) continue;
    const layer=narrativeFrameRegion(project,index,offset);
    const end=offset-p.start;
    // A single mental aside can be followed by real action in the very same
    // paragraph. Require independent review before changing its saved layer.
    const resumed = layer==='mentioned' && !narrativeFrameRegion(project,index,p.start) &&
      /想起[^。！？；\n]*[，,。](?:只好|于是|随后|接着|他便|她便|他们便|说完|转身)[^。！？；\n]*$/u.test(p.text.slice(0,end)) &&
      sourceNarrationContains(p.text,ref.quote,end);
    if ((layer || scene.narrativeFrame==='mentioned') && !resumed) continue;
    const text=currentSettingText(p.text,end);
    if (!resumed && !text.endsWith(ref.quote)) {
      // A past-tense aside may end before the actual action in a long sentence.
      const narration=groundedNarrativeText(p.text,offset-p.start);
      const last=narration.split(/[。！？；\n]/u).at(-1)!;
      const preceding = last.slice(0,-ref.quote.length);
      if (!last.endsWith(ref.quote) || !/曾经[^，,]*[，,]/u.test(preceding) ||
          !currentSettingText(last.replace(/曾经[^，,]*[，,]/u,'，')).endsWith(ref.quote)) continue;
    }
    const at=ref.quote.indexOf(scene.location);
    if (at!==ref.quote.lastIndexOf(scene.location)) continue;
    const pos=offset-p.start-ref.quote.length+at;
    const verdict=classifySetting(p.text.slice(0,pos),p.text.slice(pos+scene.location.length),scene.location);
    if (verdict==='ignore' || (resumed && verdict!=='place')) continue;
    const saved=scene.settingReview;
    const reviewed=saved?.location===scene.location && saved.evidence.quote===ref.quote &&
      saved.evidence.paragraphId===ref.paragraphId ? saved.verdict : undefined;
    return {index,offset,evidence:ref,verdict:resumed ? 'review' as const : verdict,reviewed};
  }
}

// Facts are proposals. Revalidate their exact source, frame, movement and reveal offset.
export function groundedArrivals(project:Project) {
  type Arrival={index:number; offset:number; place:string; returning:boolean; evidence:SceneEvidenceRef};
  const rows=new Map<number,Arrival>();
  const conflicts=new Set<number>();
  for(const fact of project.storyState?.facts ?? []) {
    if(fact.kind!=='event' || fact.certainty!=='explicit' || fact.frames.length!==1 || fact.frames[0]!=='current') continue;
    const ref=fact.evidence;
    const index=idToIndex(ref.paragraphId);
    const offset=exactSourceQuoteEnd(project,ref);
    if(offset===null || offset!==fact.revealOffset || narrativeFrameRegion(project,index,offset)) continue;
    const p=project.novel.paragraphs[index];
    const result=arrivalIn(p.text,ref.quote);
    if(!result || !currentSettingText(p.text,offset-p.start).endsWith(ref.quote) ||
        secondarySceneCovers(project,index) || detectedGroundedDarkness(p.text,offset-p.start)) continue;
    const old=rows.get(index);
    if(old && old.place!==result.place) conflicts.add(index);
    if(!old || old.offset>offset) rows.set(index,{index,offset,...result,evidence:ref});
  }
  // Older analyses sometimes contain no events. Only an explicit first-person
  // arrival in narration can stand on its own. Never use a quoted destination.
  for(const [i,p] of project.novel.paragraphs.entries()) {
    if(rows.has(i) || !/^\s*(?:我们|我|众人|一行人|大家)(?:终于|随后|已经|一起|又|便|就|连夜)?(?:回到|返回|走进|进入|抵达|来到|到达|钻进|冲进|赶到|进了)/u.test(p.text)) continue;
    const quote=p.text.trimStart().split(/[，,。！？；\n]/u)[0];
    const ref={paragraphId:p.id,quote};
    const offset=exactSourceQuoteEnd(project,ref);
    const result=arrivalIn(p.text,quote);
    if(!result || offset===null || quote.length>60 || !currentSettingText(p.text).includes(quote) ||
        narrativeFrameRegion(project,i,offset) || secondarySceneCovers(project,i)) continue;
    rows.set(i,{index:i,offset,...result,evidence:ref});
  }
  for(const i of conflicts) rows.delete(i);
  // A broad arrival (e.g. entering mountains) can be localized by the
  // immediate description. A subsequent dawn is a separate lighting state.
  for(const row of [...rows.values()]) {
    const i=row.index,p=project.novel.paragraphs[i];
    if(row.place!=='山') continue;
    const landscape=/^[。！]\s*(深山老林|山林|原始森林|密林|大森林)(?:里|中)/u.exec(p.text.slice(row.offset-p.start));
    if(landscape) {
      const ref={paragraphId:p.id,quote:row.evidence.quote+landscape[0]};
      const at=exactSourceQuoteEnd(project,ref);
      if(at && !narrativeFrameRegion(project,i,at) && currentSettingText(p.text,at-p.start).endsWith(ref.quote))
        rows.set(i,{...row,place:landscape[1],offset:at,evidence:ref});
    }
    const next=project.novel.paragraphs[i+1];
    if(!next || rows.has(i+1) || !/夜|火把|天黑/u.test(row.evidence.quote) ||
        project.novel.chapters.some(c=>c.paragraphStartIdx===i+1) || secondarySceneCovers(project,i+1)) continue;
    const dawn=/(?:东方出现了曙光|天亮了|天色渐明|太阳升起)[，,](大森林|山林|原始森林|密林|树林|山谷)(?:里|中)/u.exec(currentSettingText(next.text));
    if(!dawn) continue;
    const ref={paragraphId:next.id,quote:dawn[0]};
    const at=exactSourceQuoteEnd(project,ref);
    if(at && !narrativeFrameRegion(project,i+1,at))
      rows.set(i+1,{index:i+1,offset:at,place:dawn[1],returning:false,evidence:ref});
  }
  return [...rows.values()].sort((a,b)=>a.index-b.index);
}

// Re-enter a known residence only after an indoor cue within its original range.
function residenceReturn(project:Project, index:number, established:Boundary[]) {
  const homes=established.filter(b=>b.scene && !b.insertEnd && b.start<index &&
    b.scene.paragraphEndIdx>index && /家中|知青点|住处|住所|家里|住宅/u.test(b.scene.location) &&
    b.scene.evidenceRefs.some(r=>/住在|住进|住宿|借宿/u.test(r.quote)));
  if(homes.length!==1) return;
  const origin=homes[0];
  for(let i=index+1;i<Math.min(index+14,origin.scene!.paragraphEndIdx);i++) {
    const p=project.novel.paragraphs[i];
    if(!p || project.novel.chapters.some(c=>c.paragraphStartIdx===i) ||
      established.some(b=>b.start===i) || presentationBreakAt(project,i) || secondarySceneCovers(project,i)) break;
    const cue=/(?:从床(?:底|下)|在炕上|坐在床边|屋内的|灶台上|从衣柜里)/u.exec(currentSettingText(p.text));
    if(!cue || !compatibleTime(origin.scene!,p.text)) continue;
    const at=exactSourceQuoteEnd(project,{paragraphId:p.id,quote:cue[0]});
    if(at && !narrativeFrameRegion(project,i,at) && !UNCERTAIN_SETTING.test(p.text.slice(0,at-p.start)))
      return {...origin,start:i,revealedAt:at,continuity:'change' as const};
  }
}

function buildTimeline(project: Project): Boundary[] {
  const duplicates=duplicateSettings(project.scenes,project.novel.paragraphs);
  const locations = project.scenes.filter(scene => scene.type === 'background')
    .sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx || a.id.localeCompare(b.id));
  const boundaries: Boundary[] = [];
  const sourceSignals = sourceBoundaryParagraphs(project.novel);
  // Explicit non-current regions also fence the legacy local text detectors.
  const arrivals=groundedArrivals(project);
  const staticEntries = new Map(locations.map(scene => [scene.id, sourceEntries(project, scene).entry]));
  const nonCurrent = locations.filter(scene => !staticEntries.get(scene.id) && sceneNarrativeFrame(project, scene) !== 'current');
  const offscreen = (index: number) => nonCurrent.some(scene =>
    scene.paragraphStartIdx <= index && index < scene.paragraphEndIdx);
  for (const scene of locations) {
    if (nonCurrent.includes(scene) || duplicates.has(scene.id)) continue;
    if (scene.coverageReview && settingProposal(project,scene)?.reviewed!=='place') continue;
    const identity = deriveBackgroundIdentity(project, scene);
    const prior = latestBoundaryAt(boundaries, scene.paragraphStartIdx);
    const sameLocation = !!identity && identity.locationId ===
      (prior?.scene && deriveBackgroundIdentity(project, prior.scene)?.locationId);
    const continuation = prior && identity && prior.key === identity.variantId && scene.paragraphStartIdx <= prior.carryEnd &&
      (prior.revealedAt ?? 0) <= (project.novel.paragraphs[scene.paragraphStartIdx]?.start ?? 0) &&
      !sourceSignals.moves.some(index => index > prior.start && index < scene.paragraphStartIdx &&
        !offscreen(index) && !movementTo(currentSettingText(project.novel.paragraphs[index].text), scenePlaceNames(scene)));
    const recovery=scene.recoveredLocation && arrivals.find(a=>a.index===scene.paragraphStartIdx &&
      a.place===scene.location && scene.evidenceRefs.some(ref=>ref.paragraphId===a.evidence.paragraphId && ref.quote===a.evidence.quote));
    const transition = recovery ? recovery.offset : sameLocation ? sourceEntries(project, scene).same : sourceEntries(project, scene).move;
    const original = staticEntries.get(scene.id) ?? validatedSettingEntry(project, scene, !!sameLocation);
    const proposal = !original && transition===null ? settingProposal(project,scene) : undefined;
    const admitted = proposal && (proposal.verdict==='place' || proposal.reviewed==='place');
    const entry = original ?? (admitted ? {index:proposal.index,offset:proposal.offset,kind:'location' as const} : null);
    // Keep the opening compatibility path for legacy implicit locations with
    // verbatim evidence. A placeholder name cannot establish any location.
    const opening = !boundaries.length && !UNKNOWN_LOCATION.test(scene.location.trim()) &&
      (!scene.settingRole || original || transition!==null || (proposal && proposal.reviewed!=='mention')) &&
      scene.evidenceRefs.some(ref => {
        const index = idToIndex(ref.paragraphId);
        const paragraph = project.novel.paragraphs[index];
        if (index < scene.paragraphStartIdx || index >= scene.paragraphEndIdx ||
            !ref.quote.trim() || !paragraph?.text.includes(ref.quote)) return false;
        if (!scenePlaceNames(scene).some(name => ref.quote.includes(name))) return true;
        const narration = currentSettingText(paragraph.text);
        const at = narration.indexOf(ref.quote);
        if (at < 0) return false;
        const lead = narration.slice(0, at).split(/[。！？；\n]/u).at(-1) ?? '';
        const clause = lead + ref.quote;
        return !UNCERTAIN_SETTING.test(clause) && !/挑选|选定|选作|约在/u.test(clause);
      });
    if (transition === null && !entry && !opening && !continuation) continue;
    const start = scene.transitionEvidence && transition !== null
      ? idToIndex(scene.transitionEvidence.paragraphId) : entry?.index ?? scene.paragraphStartIdx;
    boundaries.push({
      start,
      revealedAt: transition ?? entry?.offset,
      entryRule: admitted ? 4 : entry?.kind && transition === null && !opening && !continuation
        ? (entry.kind === 'arrival' || scene.settingRole ? 3 : 2) : undefined,
      insertEnd: scene.settingRole === 'insert' || (entry?.kind === 'insert' && transition === null)
        ? scene.paragraphEndIdx : undefined,
      scene,
      key: identity?.variantId ?? `occurrence:${scene.id}`,
      continuity: (transition !== null || entry) && !sameLocation ? 'change' : 'continue',
      intentionalBlank: false,
      undetermined: false,
      diagnostic: null,
      carryEnd: scene.paragraphEndIdx
    });
    boundaries.sort(compareBoundaries);
  }
  const established = boundaries.slice();
  for (const link of project.sceneReturns ?? []) {
    const index = idToIndex(link.evidence.paragraphId);
    if (offscreen(index)) continue;
    const checked = returnAt(project, index, established);
    if (checked?.sceneId !== link.sceneId || checked.evidence.quote !== link.evidence.quote) continue;
    const origin = established.find(b => b.scene?.id === link.sceneId);
    if (!origin || boundaries.some(b => b.start === index)) continue;
    boundaries.push({ ...origin, start: index, carryEnd: index + 1, continuity: 'change',
      revealedAt: exactSourceQuoteEnd(project, checked.evidence)! });
  }
  const occupied = (index: number) => established.some(boundary =>
    boundary.start <= index && index < (boundary.scene?.paragraphEndIdx ?? 0));
  const insert = (boundary: Boundary) => {
    if (occupied(boundary.start)) return false;
    boundaries.push(boundary);
    boundaries.sort(compareBoundaries);
    return true;
  };
  boundaries.sort(compareBoundaries);

  const history = project.analysisHistory
    .filter(entry => entry.success && entry.chunkStartIdx < entry.chunkEndIdx)
    .slice()
    .sort((a, b) => a.chunkStartIdx - b.chunkStartIdx || a.chunkEndIdx - b.chunkEndIdx);

  /**
   * 单一时序事实：一段原文是否被成功分析过。
   * 分析窗口的 disposition 只是模型输出，不是地点事实；只要原文区间确实
   * 被分析过，窗口内没有新的可验证地点就应视为"未发现变化"，而不是
   * 凭空在延续中间制造空档。真正未被分析的区间才保持保守的空档规则。
   */
  const paragraphCount = project.novel.paragraphs.length;
  const coverage = new Uint8Array(paragraphCount + 1);
  for (const entry of history) {
    const from = Math.max(0, Math.min(paragraphCount, entry.chunkStartIdx));
    const to = Math.max(from, Math.min(paragraphCount, entry.chunkEndIdx));
    for (let index = from; index < to; index++) coverage[index] = 1;
  }
  const coveragePrefix = new Int32Array(paragraphCount + 1);
  for (let index = 0; index < paragraphCount; index++) {
    coveragePrefix[index + 1] = coveragePrefix[index] + coverage[index];
  }
  /** 从 from 起连续被分析覆盖到的最远段落下标（不含）。 */
  const coverageReach = (from: number): number => {
    const start = Math.max(0, Math.min(paragraphCount, from));
    let low = start;
    let high = paragraphCount;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (coveragePrefix[middle] - coveragePrefix[start] === middle - start) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  for (const entry of history) {
    const start = Math.max(0, entry.chunkStartIdx);
    const end = Math.min(project.novel.paragraphs.length, entry.chunkEndIdx);
    if (start >= end) continue;
    const continuity = entryContinuity(entry);
    if (!continuity) continue;
    // A real analyzed scene owns its range. Inserting a null/blank boundary
    // inside a verified scene would incorrectly clear a valid background.
    if (occupied(start)) continue;

    let latest = latestBoundaryAt(boundaries, start);
    const isStructured = entry.sceneContinuity !== undefined;
    // A gap between the verified carry end and this window means the intervening
    // paragraphs were never verified. Stop carrying at the last verified point
    // instead of silently projecting the old location across the gap.
    // Legacy history often records "unknown" for a window that was in fact
    // analysed without finding a new location; that must not manufacture a gap.
    if (latest?.scene && start > latest.carryEnd) {
      // 空档只能插在"未分析区间"的起点；已分析覆盖的部分不能事后被清空。
      const gapStart = Math.max(latest.carryEnd, coverageReach(latest.carryEnd));
      if (isStructured || gapStart < start) {
        insert({
          start: gapStart,
          scene: null,
          key: null,
          continuity: 'undetermined',
          intentionalBlank: false,
          undetermined: true,
          diagnostic: '已验证的地点延续在未分析区间前结束，不能无条件跨越空档。',
          carryEnd: gapStart
        });
        latest = latestBoundaryAt(boundaries, start);
      }
    }

    if (continuity === 'intentional_blank') {
      if (latest?.intentionalBlank) continue;
      const groundedAt = firstGroundedParagraph(project, start, end, 'darkness', offscreen);
      if (groundedAt === null) continue;
      const at = groundedAt;
      insert({
        start: at,
        trigger: 'darkness',
        blankEnd: end,
        scene: null,
        key: null,
        continuity: 'intentional_blank',
        intentionalBlank: true,
        undetermined: false,
        diagnostic: boundaryDiagnostic('blank', isStructured ? 'model' : 'legacy'),
        carryEnd: at
      });
      continue;
    }

    if (continuity === 'change') {
      // 新地点但缺少本次可用的场景记录：停止沿用旧地点，绝不能伪造画面。
      // 若旁白能定位到实际转场句，边界放在触发句而不是窗口开头，避免提前清除。
      const groundedAt = firstGroundedParagraph(project, start, end, 'transition', offscreen);
      if (groundedAt === null) continue;
      const at = groundedAt;
      const alreadyStopped = latest?.scene === null && latest.continuity === 'change' && latest.start >= at;
      if (!alreadyStopped) {
        insert({
          start: at,
          trigger: 'transition',
          scene: null,
          key: null,
          continuity: 'change',
          intentionalBlank: false,
          undetermined: true,
          diagnostic: boundaryDiagnostic('change', isStructured ? 'model' : 'legacy'),
          carryEnd: at
        });
      }
      continue;
    }

    // continue / undetermined：已分析窗口若没有给出新的可验证地点，
    // 且延续终点到窗口起点之间的原文确实被分析过，就沿用上一地点；
    // 只有真正未分析的空档才保持中性。
    if (!latest || latest.scene === null || start > latest.carryEnd) {
      if (!isStructured && latest?.scene && start > latest.carryEnd &&
          coverageReach(latest.carryEnd) >= start) {
        latest.carryEnd = Math.max(latest.carryEnd, end);
        continue;
      }
      if (latest && latest.scene !== null) {
        insert({
          start,
          scene: null,
          key: null,
          continuity: 'undetermined',
          intentionalBlank: false,
          undetermined: true,
          diagnostic: boundaryDiagnostic('undetermined', isStructured ? 'model' : 'legacy'),
          carryEnd: start
        });
      }
      continue;
    }

    // 旧项目/旧 provider 没有 sceneContinuity：在旁白里出现明确位移或黑暗时，
    // 把边界放在实际触发句，而不是窗口开头，避免提前清除当前画面。
    if (!isStructured) {
      const darknessAt = firstGroundedParagraph(project, start, end, 'darkness', offscreen);
      const transitionAt = firstGroundedParagraph(project, start, end, 'transition', offscreen);
      if (darknessAt !== null || transitionAt !== null) {
        const at = Math.min(darknessAt ?? Number.POSITIVE_INFINITY, transitionAt ?? Number.POSITIVE_INFINITY);
        const isBlank = darknessAt !== null && (transitionAt === null || darknessAt <= transitionAt);
        if (at >= start && at < end && !occupied(at)) {
          insert({
            start: at,
            trigger: isBlank ? 'darkness' : 'transition',
            ...(isBlank ? { blankEnd: end } : {}),
            scene: null,
            key: null,
            continuity: isBlank ? 'intentional_blank' : 'change',
            intentionalBlank: isBlank,
            undetermined: !isBlank,
            diagnostic: boundaryDiagnostic(isBlank ? 'blank' : 'change', 'legacy'),
            carryEnd: at
          });
          continue;
        }
      }
    }

    // 连续且没有已揭露的切换证据：把同一已验证地点的延续终点向后扩展。
    latest.carryEnd = Math.max(latest.carryEnd, end);
  }

  // An as-yet unanalysed move can invalidate a carried backdrop without inventing
  // a replacement location. Approved occurrences still own their mapped range.
  for (const index of sourceSignals.moves) {
    const active = latestBoundaryAt(boundaries, index);
    if (!active?.scene || offscreen(index) || active.start === index) continue;
    const paragraph = project.novel.paragraphs[index];
    const source=currentSettingText(paragraph.text);
    const names=scenePlaceNames(active.scene);
    if (movementTo(source,names)) continue;
    // An established descriptive name may be shortened on entry. Match only
    // an explicit movement inside the original range, never a generic suffix.
    if(index<active.scene.paragraphEndIdx && arrivals.some(a=>a.index===index && a.place.length>=2 &&
        names.some(n=>n.replace(/^(?:一[座个间处])?(?:巨大|宽敞|狭窄|幽深|破旧|古老|高大)的/u,'')===a.place))) continue;
    // Moving to an object within the room is not leaving that room.
    if(index<active.scene.paragraphEndIdx && names.some(n=>n.length>=2 && source.includes('在'+n+'里')) &&
        /(?:来到|走到)(?:主室|室内|屋内|房间|大厅)的(?:棺椁|桌子|椅子|柜子|窗户|门口)前/u.test(source) &&
        !detectedGroundedTransition(source.replace(/(?:来到|走到)(?:主室|室内|屋内|房间|大厅)的(?:棺椁|桌子|椅子|柜子|窗户|门口)前/gu,''))) continue;
    boundaries.push({ start: index, trigger: 'transition', scene: null, key: null, carryEnd: index,
      continuity: 'change', intentionalBlank: false, undetermined: true,
      diagnostic: '原文已切换地点，新地点的画面尚未确认。' });
    boundaries.sort(compareBoundaries);
  }
  for (const event of arrivals) {
    const {index,offset,place}=event;
    const active=latestBoundaryAt(boundaries,index);
    if (offscreen(index) || active?.scene?.locationAuthority==='manual' || active?.intentionalBlank ||
        sourceSignals.dark.includes(index) || sourceSignals.time.has(index)) continue;
    if(event.returning && /^(?:村里|村子|屯子|村庄|山村)$/u.test(place)) {
      const home=residenceReturn(project,index,established);
      if(home && !boundaries.some(b=>b.start>index && b.start<=home.start) &&
          !arrivals.some(a=>a.index>index && a.index<=home.start)) boundaries.push(home);
    }
    if(active?.start!==index && (!active?.scene || index>=active.scene.paragraphEndIdx)) {
      const returns=event.returning && place.length>=2 ? established.filter(b=>b.scene && !b.insertEnd &&
        b.start<index && (b.revealedAt ?? 0)<offset && scenePlaceNames(b.scene).includes(place) &&
        compatibleTime(b.scene,event.evidence.quote)) : [];
      if(returns.length===1) boundaries.push({...returns[0],start:index,revealedAt:offset,continuity:'change'});
      else if(active?.scene && !scenePlaceNames(active.scene).includes(place))
        boundaries.push({start:index,revealedAt:offset,scene:null,key:null,carryEnd:index,
          continuity:'change',intentionalBlank:false,undetermined:true,diagnostic:'原文已到达「'+place+'」，等待补充背景。'});
    }
    boundaries.sort(compareBoundaries);
  }
  for (const index of sourceSignals.dark) {
    if (offscreen(index) || boundaries.some(boundary => boundary.start === index && boundary.trigger === 'darkness')) continue;
    boundaries.push({ start: index, trigger: 'darkness', scene: null, key: null, carryEnd: index,
      continuity: 'intentional_blank', intentionalBlank: true, undetermined: false, diagnostic: null });
  }
  for (const [index, offset] of sourceSignals.time) {
    if (offscreen(index)) continue;
    // 同一段原文里已经有可验证的新地点（例如“一夜过去，…圆桌会议室”），
    // 场景证据比时间启发式更具体，不能被时间跳转压回中性画面。
    if (boundaries.some(b => b.start === index && b.scene)) continue;
    boundaries.push({ start: index, revealedAt: offset, scene: null, key: null, carryEnd: index,
      continuity: 'change', intentionalBlank: false, undetermined: true,
      diagnostic: '原文时间已跳转，新时段的地点尚未确认。' });
  }

  // Bound carry beyond the extractor's own span. Old mapless books retain
  // the legacy continuity rule. Inserts expire independently of their parent.
  boundaries.sort(compareBoundaries);
  const chapters=project.novel.chapters.map(c=>c.paragraphStartIdx);
  for (const b of boundaries) {
    if (b.intentionalBlank && b.blankEnd===undefined)
      b.blankEnd=chapters.find(i=>i>b.start);
    if (!b.scene || b.insertEnd || b.scene.locationAuthority==='manual' ||
        (!b.scene.settingRole && b.entryRule!==4)) continue;
    const limit=Math.min(paragraphCount,Math.max(b.start+1,b.scene.paragraphEndIdx));
    const chapter=chapters.find(i=>i>=limit);
    b.expires=carryUntil(b.scene,scenePlaceNames(b.scene),limit,
      chapter ?? paragraphCount,project.novel.paragraphs,currentSettingText);
  }
  return boundaries;
}

// Scoped to a synchronous, read-only scan. Avoid serializing all evidence per page.
const scanning=new WeakMap<Project,TimelineCache>();
export function withTimelineScan<T>(book:Project, read:()=>T):T {
  if(scanning.has(book)) return read();
  scanning.set(book,timelineIndex(book));
  try { return read(); } finally { scanning.delete(book); }
}

function timelineIndex(project: Project): TimelineCache {
  const pinned=scanning.get(project);
  if(pinned) return pinned;
  const signature = timelineSignature(project);
  const cached = timelines.get(project);
  if (cached?.novel === project.novel && cached.fullText === project.novel.fullText &&
      cached.signature === signature && cached.sceneRefs.length === project.scenes.length &&
      cached.sceneRefs.every((scene, index) => scene === project.scenes[index])) return cached;
  const last = latestByNovel.get(project.novel);
  const reuse = last && last.fullText === project.novel.fullText && last.signature === signature ? last : null;
  const scenes = new Map(project.scenes.map(scene => [scene.id, scene]));
  const direction = reuse ? reuse.direction : buildDirectionIndex(project, scenes);
  const boundaries = direction?.full ? [] : reuse ? reuse.boundaries.map(b => b.scene ? { ...b, scene: scenes.get(b.scene.id)! } : b)
    : buildTimeline(project);
  const secondary = direction?.full ? [] : reuse ? reuse.secondary.map(s => scenes.get(s.id)!) : project.scenes.filter(s =>
    s.type === 'background' && s.narrativeFrame && s.narrativeFrame !== 'current' &&
    s.narrativeFrame !== 'mentioned' && legacyFrameEvidence(project, s))
    .sort((a, b) => b.paragraphStartIdx - a.paragraphStartIdx ||
      a.paragraphEndIdx - b.paragraphEndIdx || a.id.localeCompare(b.id));
  const next = { signature, boundaries, secondary, direction, snapshot: reuse?.snapshot, novel: project.novel,
    fullText: project.novel.fullText, sceneRefs: project.scenes.slice() };
  timelines.set(project, next);
  latestByNovel.set(project.novel, next);
  return next;
}

export function directionIndex(project:Project) {
  return project.sceneDirection?.length ? timelineIndex(project).direction : undefined;
}

function timeline(project: Project) { return timelineIndex(project).boundaries; }

export function frameAt(project: Project, index: number, offset: number, activeSpan?: SceneTimeline['spans'][number] | null) {
  const directed = directedAt(timelineIndex(project).direction,index,offset);
  if (directed) return directed.frame==='current' || directed.frame==='mentioned' ? null : {
    frame:directed.frame,scene:directed.sceneId ? project.scenes.find(s=>s.id===directed.sceneId) ?? null : null
  };
  // End-of-book preview can request the position just after the final character.
  if (offset === project.novel.fullText.length) {
    const frame = narrativeFrameRegion(project, index, offset);
    if (!frame || frame === 'mentioned') return null;
    const layer = timelineIndex(project).secondary.filter(s => s.narrativeFrame === frame &&
      s.paragraphStartIdx <= index && index < s.paragraphEndIdx);
    return layer.length ? { frame, scene: layer.find(s => hasFrameBackgroundEvidence(project, s, offset)) ?? null } : null;
  }
  const span = activeSpan ?? timelineAt(compileSceneTimeline(project), offset);
  if (!span || span.frame === 'current' || span.frame === 'mentioned' || index < span.from || index >= span.to) return null;
  return { frame: span.frame, scene: span.sceneId ? project.scenes.find(s => s.id === span.sceneId) ?? null : null };
}

export function findSceneReturns(project: Project, start: number, end: number): ReturnLink[] {
  const direction=directionIndex(project);
  if(direction?.full) return [];
  const established = timeline(project).filter(b => b.scene && b.start >= b.scene.paragraphStartIdx &&
    b.start < b.scene.paragraphEndIdx);
  const result: ReturnLink[] = [];
  for (const index of sourceBoundaryParagraphs(project.novel).moves) {
    if (index < start || index >= end || directedAt(direction,index) || secondarySceneCovers(project, index)) continue;
    const link = returnAt(project, index, established);
    if (!link) continue;
    const scope = resolvePresentationBackground(project, index);
    if (!scope.scene && !scope.intentionalBlank && scope.continuity === 'change') result.push(link);
  }
  return result;
}

/** Current-story locations with a validated entrance in the same timeline used by the reader. */
export function establishedCurrentBackgrounds(project: Project, legacyVersions?: Record<string, number>): ReadonlySet<string> {
  // 旧计划未授权这些新增的定场规则。只在校验旧签名时排除未签入的新增项。
  const version = project.readingPlan?.backgroundRuleVersion ?? 1;
  return new Set(timeline(project).flatMap(({ scene, entryRule }) =>
    scene && !(legacyVersions && entryRule && version < entryRule && legacyVersions[scene.id] === undefined) ? [scene.id] : []));
}

/**
 * 兼容旧调用者的包装：只返回地点范围，不做图片内容/揭露元数据判断。
 * `sourceEnd` 可选；提供时只用于在“还没有确定地点”的段落里识别已揭露的
 * 明确黑暗演出，不改变已有场景的范围或候选。
 */
export function resolvePresentationBackground(
  project: Project,
  paragraphIndex: number,
  sourceEnd?: number
): PresentationBackgroundScope {
  const {direction,boundaries}=timelineIndex(project);
  const row=directedAt(direction,paragraphIndex,sourceEnd);
  if (row) {
    const scene = row.sceneId ? project.scenes.find(s=>s.id===row.sceneId) ?? null : null;
    return { directed:true, scene, key:scene ? 'scene:'+scene.id : null, startIdx:row.from, endIdx:row.to,
      continuity:row.kind==='blank' ? 'intentional_blank' : row.kind==='unknown' ? 'undetermined'
        : row.kind==='continue' || paragraphIndex>row.from ? 'continue' : 'change',
      intentionalBlank:row.kind==='blank', undetermined:row.kind==='unknown', diagnostic:row.reason ?? null };
  }
  return scopeAt(project, boundaries, paragraphIndex, sourceEnd);
}

function scopeAt(project: Project, boundaries: Boundary[], paragraphIndex: number, sourceEnd?: number): PresentationBackgroundScope {
  const count = project.novel.paragraphs.length;
  const index = Math.max(0, Math.min(count - 1, Math.floor(paragraphIndex)));
  let left = 0;
  let right = boundaries.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (boundaries[middle].start <= index) left = middle + 1;
    else right = middle;
  }
  const paragraph = project.novel.paragraphs[index];
  const revealedAt = sourceEnd ?? paragraph?.end ?? 0;
  const localEnd = paragraph ? Math.min(paragraph.text.length, revealedAt - paragraph.start) : 0;
  let next = boundaries[left]?.start ?? count;
  while (left > 0) {
    const boundary = boundaries[left - 1];
    const pendingAnchor = boundary.revealedAt !== undefined && boundary.revealedAt > revealedAt;
    const pendingTrigger = boundary.start === index && !!boundary.trigger && !!paragraph &&
      !(boundary.trigger === 'darkness' ? detectedGroundedDarkness(paragraph.text, localEnd)
        : detectedGroundedTransition(paragraph.text, localEnd));
    if (!pendingAnchor && !pendingTrigger) break;
    next = Math.max(index + 1, boundary.start);
    left--;
  }
  let active = boundaries[left - 1];
  while (active) {
    if (active.insertEnd !== undefined && index >= active.insertEnd) {
      active = boundaries[--left - 1];
      continue;
    }
    if (!active.intentionalBlank) break;
    if (index < (active.blankEnd ?? count) &&
        sourceBoundaryParagraphs(project.novel).lastLight[index] < active.start &&
        lightingAt(paragraph.text, localEnd) !== 'lit') break;
    active = boundaries[--left - 1];
  }
  if (active?.expires!==undefined && index>=active.expires) {
    return {scene:null,key:null,startIdx:active.expires,endIdx:next,continuity:'change',
      intentionalBlank:false,undetermined:true,diagnostic:'已超出原场景的有效范围，等待下一个明确地点。'};
  }
  const scope: PresentationBackgroundScope = {
    scene: active?.scene ?? null,
    key: active?.key ?? null,
    startIdx: active?.start ?? 0,
    // A transport cache miss can keep the image up to the next known boundary.
    endIdx: Math.min(next, active?.insertEnd ?? count, active?.expires ?? count),
    continuity: active?.scene && index > active.start ? 'continue' : active?.continuity ?? 'undetermined',
    intentionalBlank: active?.intentionalBlank ?? false,
    undetermined: active?.undetermined ?? !active?.scene,
    diagnostic: active?.diagnostic ?? '尚未分析出可验证的地点。'
  };

  if (sourceEnd !== undefined && !scope.intentionalBlank && !scope.scene && !secondarySceneCovers(project, index)) {
    const paragraph = project.novel.paragraphs[index];
    if (paragraph) {
      const localEnd = Math.max(0, Math.min(paragraph.text.length, sourceEnd - paragraph.start));
      if (detectedGroundedDarkness(paragraph.text, localEnd)) {
        return {
          ...scope,
          intentionalBlank: true,
          undetermined: false,
          continuity: 'intentional_blank',
          diagnostic: '原文旁白在当前进度明确出现黑暗/不可辨认描写。'
        };
      }
    }
  }
  return scope;
}

/** Source offsets use the same UTF-16 units as the immutable novel. */
export function sceneEvidenceRevealed(project: Project, scene: Scene, sourceEnd: number): boolean {
  return scene.evidenceRefs.length > 0 && scene.evidenceRefs.every(ref => {
    const paragraph = project.novel.paragraphs[idToIndex(ref.paragraphId)];
    const at = paragraph?.text.lastIndexOf(ref.quote) ?? -1;
    return paragraph?.id === ref.paragraphId && ref.quote.length > 0 && at >= 0 &&
      paragraph.start + at + ref.quote.length <= sourceEnd;
  });
}


// Produce stable UTF-16 intervals from the same boundaries used by the live and
// exported readers. No image bytes, prompts, or file paths are stored here.
const settingCache = new WeakMap<Project['novel'],Map<number,{index:number;cue:PlaceCue}>>();
function sourceSettings(project:Project) {
  const known=settingCache.get(project.novel);
  if (known) return known;
  const signals=new Map<number,{index:number;cue:PlaceCue}>();
  project.novel.paragraphs.forEach((p,index)=>{
    if (!/桥|场|室|屋|门|站|坡|街|路|河|湖|仓库|公园|院子|天台/u.test(p.text)) return;
    for (const part of narrationParts(p.text,p.text.length)) {
      const raw=p.text.slice(part.start,part.end);
      const text=raw.slice(0,UNQUOTED_SPEECH_CUE.exec(raw)?.index ?? raw.length);
      for(const cue of placeCues(text,p.start+part.start)) signals.set(cue.at,{index,cue});
    }
  });
  settingCache.set(project.novel,signals);
  return signals;
}

function compileLegacySpans(project:Project,index:TimelineCache) {
  const { boundaries, secondary } = index;
  const { paragraphs, fullText } = project.novel;
  const spans:SceneTimeline['spans']=[];
  const cuts = new Map<number, number>();
  const cut = (i: number, offset = paragraphs[i]?.start) => {
    if (offset !== undefined && paragraphs[i] && offset < fullText.length) cuts.set(offset, i);
  };
  cut(0);
  for (const b of boundaries) {
    const p = paragraphs[b.start];
    if (!p) continue;
    let at = b.revealedAt;
    if (b.trigger === 'darkness') {
      // Darkness and light can alternate within one paragraph. A binary
      // search assumes a single irreversible change and misses those cuts.
      for (const pattern of DARKNESS_PATTERNS) {
        for (const hit of p.text.matchAll(new RegExp(pattern.source, 'gu' + (pattern.ignoreCase ? 'i' : ''))))
          cut(b.start, p.start + hit.index + hit[0].length);
      }
      if (b.blankEnd !== undefined) cut(b.blankEnd);
      continue;
    }
    if (b.trigger === 'transition') {
      const found = detectedGroundedTransition;
      let lo = 0, hi = p.text.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (found(p.text, mid)) hi = mid;
        else lo = mid + 1;
      }
      at = p.start + lo;
    }
    cut(b.start, at);
    if (b.insertEnd !== undefined) cut(b.insertEnd);
    if (b.blankEnd !== undefined) cut(b.blankEnd);
    if (b.expires !== undefined) cut(b.expires);
  }
  // Chapter / source cues have their own boundaries. A scene asset ending is
  // not evidence that a flashback, testimony or dream has ended.
  const frames = narrativeFrameTimeline(project);
  const signals = sourceSettings(project);
  const chapters = new Set(project.novel.chapters.map(c=>c.paragraphStartIdx));
  for (const i of chapters) cut(i);
  for (const [i, row] of frames.entries()) {
    for (const change of row.changes) cut(i,change.end);
    if (i && frames[i-1].changes.length) cut(i);
  }
  for (const [at,signal] of signals) cut(signal.index,at);
  let setting:PlaceCue|undefined;
  let priorFrame:SceneNarrativeFrame='current';
  if (boundaries.some(b => b.intentionalBlank)) {
    paragraphs.forEach((p, i) => {
      if (!LIGHT_RESTORED.test(p.text)) return;
      for (const light of p.text.matchAll(new RegExp(LIGHT_RESTORED.source, 'gu')))
        cut(i, p.start + light.index + light[0].length);
    });
  }
  for (const scene of secondary) {
    cut(scene.paragraphStartIdx);
    cut(scene.paragraphEndIdx);
    for (const ref of scene.evidenceRefs) {
      const at = exactSourceQuoteEnd(project, ref);
      if (at !== null) cut(idToIndex(ref.paragraphId), at);
    }
  }
  const returnStack: { frame: SceneNarrativeFrame; sceneId: string | null }[] = [];
  const sorted = [...cuts].sort(([a], [b]) => a - b);
  for (const [n, [start, from]] of sorted.entries()) {
    const end = sorted[n + 1]?.[0] ?? fullText.length;
    const last = sorted[n + 1]?.[1] ?? paragraphs.length;
    const to = last < paragraphs.length && paragraphs[last].start < end ? last + 1 : last;
    const scope = scopeAt(project, boundaries, from, start);
    const previous = spans.at(-1);
    let frame: SceneNarrativeFrame | null = !scope.intentionalBlank ? narrativeFrameRegion(project, from, start) : null;
    const chapterStart = chapters.has(from) && paragraphs[from].start===start;
    if (chapterStart) returnStack.length=0;
    if (chapterStart || priorFrame!==(frame ?? 'current') || scope.intentionalBlank ||
      (scope.scene && scope.startIdx===from && scope.scene.paragraphStartIdx===from && !frame)) setting=undefined;
    priorFrame=frame ?? 'current';
    const fresh = signals.get(start);
    if (fresh && !scope.intentionalBlank && frame!=='mentioned') setting=fresh.cue;
    let layer = frame && frame !== 'mentioned' ? secondary.filter(scene => scene.narrativeFrame === frame &&
      scene.paragraphStartIdx <= from && from < scene.paragraphEndIdx) : [];
    // The child may end at a paragraph boundary before the wake-up cue.
    // Restore the still-valid parent instead of flashing the physical location.
    if (!layer.length && frame === 'dream' && previous?.frame === 'dream' && previous.returnTo) {
      const parent = secondary.find(s => s.id === previous.returnTo && s.paragraphStartIdx <= from &&
        from < s.paragraphEndIdx && hasFrameBackgroundEvidence(project, s, start));
      if (parent?.narrativeFrame) { frame = parent.narrativeFrame; layer = [parent]; }
    }
    const insert = layer.find(s => hasFrameBackgroundEvidence(project, s, start));
    // A leading return cue may already be on screen when the child range
    // ends. Only restore an already revealed parent, never a future location.
    const leadingExit = !layer.length && frames[from]?.changes.some(c=>c.frame==='current' &&
      c.end>start && !fullText.slice(paragraphs[from].start,c.index).trim());
    if (leadingExit) setting=undefined;
    const carried = !leadingExit && frame && frame!=='mentioned' && previous?.frame===frame && !chapterStart;
    const inLayer = !!layer.length || !!carried || (!!frame && frame!=='mentioned' && !!setting);
    const target = inLayer ? frame! : 'current';
    const candidate = inLayer ? insert : scope.scene;
    if (!fresh && setting && candidate && candidate.paragraphStartIdx > (signals.get(setting.at)?.index ?? from) &&
        candidate.paragraphStartIdx <= from) setting=undefined;
    if (setting && candidate && !placeMatches(candidate,setting.place) && !setting.near &&
      !oppositePlace(setting.place,candidate.location)) setting=undefined;
    const mismatch = !!setting && (!candidate || (!placeMatches(candidate,setting.place) &&
      (!!setting.near || oppositePlace(setting.place,candidate.location))));
    const sceneId = mismatch ? null : candidate?.id ?? null;
    const temporary = inLayer || boundaries.some(b => b.scene?.id === sceneId && b.start === scope.startIdx && b.insertEnd);
    if (previous && previous.sceneId === sceneId && previous.frame === target && previous.setting?.at===setting?.at &&
        (previous.kind === 'blank') === scope.intentionalBlank && previous.end === start) {
      previous.end = end;
      previous.to = to;
      continue;
    }
    if (previous && target !== previous.frame) {
      if (target === 'current') returnStack.length = 0;
      else if (returnStack.at(-1)?.frame === target) returnStack.pop();
      else returnStack.push({ frame: previous.frame, sceneId: previous.sceneId });
    }
    const restore = !!sceneId && (previous?.returnTo === sceneId ||
      (scope.scene && scope.scene.paragraphEndIdx <= scope.startIdx));
    const kind = scope.intentionalBlank ? 'blank' : !sceneId ? 'unknown' : restore ? 'restore' :
      temporary ? 'insert' : scope.continuity === 'continue' && previous ? 'continue' : 'establish';
    spans.push({ start, end, from, to, sceneId, frame: target, kind,
      ...(setting ? {setting} : {}),
      ...(temporary ? { returnTo: target === 'current' ? previous?.sceneId ?? null :
        returnStack.at(-1)?.sceneId ?? scope.scene?.id ?? null } : {}),
      ...(kind === 'unknown' ? { reason: mismatch ? '原文已切换至「'+setting!.place+'」，旧背景不再匹配' :
        inLayer ? (layer.length ? '等待临时场景的原文证据' : '叙事仍在继续，尚无对应地点') : scope.diagnostic ?? '地点待确认' } : {}) });
  }
  return spans;
}

export function compileSceneTimeline(project: Project): SceneTimeline {
  const index = timelineIndex(project);
  if (index.snapshot) return index.snapshot;
  const { boundaries } = index;
  const { paragraphs } = project.novel;
  let spans: SceneTimeline['spans'] = [];
  const windows: SceneTimeline['windows'] = [];
  if (!index.direction?.full) {
    spans=compileLegacySpans(project,index);
  }
  if (index.direction) spans=overlayDirection(index.direction,spans);
  for (const row of project.analysisHistory) {
    if (!row.success || row.chunkEndIdx <= row.chunkStartIdx || row.chunkEndIdx > paragraphs.length) continue;
    const getScope=(i:number) => {
      const row=directedAt(index.direction,i);
      return row ? {scene:row.sceneId ? {id:row.sceneId} : null,key:row.sceneId,
        continuity:row.kind==='blank' ? 'intentional_blank' as const : row.sceneId ? 'continue' as const : 'undetermined' as const}
        : scopeAt(project,boundaries,i);
    };
    const scope = getScope(row.chunkEndIdx-1);
    const previous = row.chunkStartIdx > 0 ? getScope(row.chunkStartIdx-1) : null;
    windows.push({ start: row.chunkStartIdx, end: row.chunkEndIdx, sceneId: scope.scene?.id ?? null,
      previousSceneId: previous?.scene?.id ?? null,
      exitFrame: directedAt(index.direction,row.chunkEndIdx-1)?.frame ?? narrativeFrameRegion(project, row.chunkEndIdx - 1) ?? 'current',
      continuity: scope.scene && scope.key !== previous?.key ? 'change' : scope.continuity });
  }
  // The persisted representation and the runtime lookup share immutable intervals.
  spans.forEach(s => Object.freeze(s));
  windows.forEach(w => Object.freeze(w));
  Object.freeze(spans);
  Object.freeze(windows);
  index.snapshot = Object.freeze({ version: 1 as const, spans, windows });
  return index.snapshot;
}

export function withSceneTimeline(project: Project): Project {
  if (!project.analysisHistory.length && !project.scenes.some(s => s.type === 'background') && !project.sceneTimeline && !project.sceneDirection?.length) return project;
  const sceneTimeline = compileSceneTimeline(project);
  if (sceneTimeline === project.sceneTimeline) return project;
  const next = { ...project, sceneTimeline };
  timelines.set(next, timelines.get(project)!);
  return next;
}

export function settingBefore(project: Project, start: number) {
  const p = project.novel.paragraphs[start - 1];
  if (!p || project.novel.chapters.some(c => c.paragraphStartIdx === start) || !project.analysisHistory.some(h => h.success && h.chunkStartIdx < start && h.chunkEndIdx >= start)) return;
  const scope = resolvePresentationBackground(project, start - 1, p.end);
  const scene = scope.scene;
  if (!scene || scope.intentionalBlank || scope.undetermined || !scene.evidenceRefs.some(ref => {
    const at = exactSourceQuoteEnd(project, ref);
    return at !== null && at <= p.end;
  })) return;
  return { through: p.id, location: scene.location.slice(0, 100), frame: (scope.directed ? scene.narrativeFrame : narrativeFrameRegion(project, start - 1, p.end)) ?? 'current',
    time: scene.timeOfDay.slice(0, 50), weather: scene.environment?.weather?.slice(0, 50) };
}

export function timelineAt(index: SceneTimeline, offset: number) {
  let left = 0, right = index.spans.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (index.spans[middle].start <= offset) left = middle + 1;
    else right = middle;
  }
  const hit = index.spans[left - 1];
  return hit && offset < hit.end ? hit : null;
}

