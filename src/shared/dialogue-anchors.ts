/**
 * V0.2.5 对话原文锚点、局部修复与语义落地。
 *
 * 模型只从应用提供的锚点目录中选择候选片段（fragmentId），并可选择用
 * “候选内部唯一逐字原文”或目录内候选 ID 收窄边界。模型永远不需要输出
 * 数字偏移。所有持久化片段都由原文切片生成；模型的 quote 只用于定位，
 * 绝不成为展示文本。无法落地或存在歧义的标注在本地修复/降级，不追加
 * 任何模型请求。
 */
import type {
  DialogueAnchor,
  DialogueLine,
  DialogueSegment,
  Paragraph,
  PresentationDiagnostic,
  PresentationDiagnosticStatus,
  Project
} from './schema';
import { splitAnalysisParagraph } from './analysis-fragments';
import {
  annotatedSpeechStart,
  compilePresentationSegments,
  resolveAnnotatedSpeech,
  normalizePresentationEmotion,
  PRESENTATION_EMOTIONS,
  resolveGroundedSpeaker,
  resolveSourceDialogueSpeaker,
  sourceDialogueAttribution,
  sourcePresentationTypedSpans,
  type PresentationSegmentType,
  type SpeakerResolution
} from './novel-presentation';

export const DIALOGUE_ANCHOR_ID_VERSION = 1;
export const DIALOGUE_ANCHOR_QUOTE_MAX = 400;
export const DIALOGUE_ANCHOR_PREVIEW_MAX = 120;
export const DIALOGUE_SEGMENT_MAX = 1000;

/** 目录中的候选：ID 同时包含段落 ID 与绝对 UTF-16 原文单元边界。 */
export interface DialogueAnchorCandidate {
  /** 稳定、版本化的应用 ID；模型中使用的 `fragmentId`。 */
  fragmentId: string;
  /** 所属的拆分片段（长段落跨请求时保持稳定）。 */
  splitFragmentId: string;
  paragraphId: string;
  type: PresentationSegmentType;
  /** 绝对原文 UTF-16 偏移，左闭右开。 */
  start: number;
  end: number;
  text: string;
  /** 仅用于模型定位的短预览；永远不是展示文本。 */
  preview?: string;
}

export interface DialogueAnchorCatalogFragment {
  fragmentId: string;
  anchors: Array<Pick<DialogueAnchorCandidate, 'fragmentId' | 'type' | 'preview'>>;
}

export interface DialogueAnchorCatalogParagraph {
  paragraphId: string;
  fragments: DialogueAnchorCatalogFragment[];
}

export interface DialogueAnchorCatalog {
  version: number;
  paragraphs: DialogueAnchorCatalogParagraph[];
}

const STATUS_RANK: Record<PresentationDiagnosticStatus, number> = {
  repaired: 1,
  needs_review: 2,
  degraded: 3
};

const REASON_MAX = 360;

function boundedReason(text: string, max = REASON_MAX): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/** 合并两个诊断：严重程度优先，原因合并并去重。 */
export function mergePresentationDiagnostics(
  left: PresentationDiagnostic | undefined,
  right: PresentationDiagnostic | undefined
): PresentationDiagnostic | undefined {
  if (!left) return right;
  if (!right) return left;
  const status = STATUS_RANK[right.status] > STATUS_RANK[left.status] ? right.status : left.status;
  const reasons = left.reason === right.reason ? left.reason : `${left.reason}；${right.reason}`;
  return { status, reason: boundedReason(reasons) };
}

interface AnchorIssue {
  status: PresentationDiagnosticStatus;
  reason: string;
}

function diagnosticFromIssues(issues: readonly AnchorIssue[]): PresentationDiagnostic | undefined {
  if (!issues.length) return undefined;
  const status = issues.reduce<PresentationDiagnosticStatus>(
    (current, issue) => STATUS_RANK[issue.status] > STATUS_RANK[current] ? issue.status : current,
    'repaired'
  );
  const unique = [...new Set(issues.map(issue => issue.reason).filter(Boolean))];
  return { status, reason: boundedReason(unique.join('；')) };
}

/** 稳定、版本化的锚点 ID：包含段落 ID 与绝对原文单元边界。 */
export function dialogueAnchorId(paragraph: Paragraph, absoluteStart: number, absoluteEnd: number): string {
  return `a${DIALOGUE_ANCHOR_ID_VERSION}-${paragraph.id}-${absoluteStart}-${absoluteEnd}`;
}

function originalParagraphFor(project: Project, paragraph: Paragraph): Paragraph {
  return project.novel.paragraphs.find(item => item.id === paragraph.id) ?? paragraph;
}

function requestedRange(paragraph: Paragraph, original: Paragraph): { start: number; end: number } | null {
  if (paragraph.start === original.start && paragraph.end === original.end && paragraph.text === original.text) {
    return null;
  }
  return { start: paragraph.start, end: paragraph.end };
}

/**
 * 为一个原文段落生成稳定候选目录。长段落始终按原始段落的确定性拆分
 * 计算 fragmentId 与绝对单元 ID，因此拆成多次请求后同一原文单元仍得到
 * 相同 ID。
 */
export function buildParagraphAnchorCandidates(
  original: Paragraph,
  within?: { start: number; end: number } | null
): DialogueAnchorCandidate[] {
  const candidates: DialogueAnchorCandidate[] = [];
  const fragments = splitAnalysisParagraph(original);
  const spans = sourcePresentationTypedSpans(original.text);
  for (const fragment of fragments) {
    for (const span of spans) {
      const absoluteStart = Math.max(fragment.start, original.start + span.start);
      const absoluteEnd = Math.min(fragment.end, original.start + span.end);
      if (absoluteEnd <= absoluteStart) continue;
      if (within && (absoluteStart < within.start || absoluteEnd > within.end)) continue;
      const localStart = absoluteStart - original.start;
      const localEnd = absoluteEnd - original.start;
      const text = original.text.slice(localStart, localEnd);
      if (!text) continue;
      const candidate: DialogueAnchorCandidate = {
        fragmentId: dialogueAnchorId(original, absoluteStart, absoluteEnd),
        splitFragmentId: fragment.id,
        paragraphId: original.id,
        type: span.type,
        start: absoluteStart,
        end: absoluteEnd,
        text
      };
      if (span.type !== 'narration') {
        candidate.preview = text.length > DIALOGUE_ANCHOR_PREVIEW_MAX
          ? `${text.slice(0, DIALOGUE_ANCHOR_PREVIEW_MAX)}…`
          : text;
      }
      candidates.push(candidate);
    }
  }
  return candidates;
}

/** 构造一次分析请求使用的锚点目录；只包含请求段落实际覆盖的单元。 */
export function buildDialogueAnchorCatalog(
  project: Project,
  paragraphs: readonly Paragraph[]
): DialogueAnchorCatalog {
  const result: DialogueAnchorCatalog = { version: DIALOGUE_ANCHOR_ID_VERSION, paragraphs: [] };
  for (const paragraph of paragraphs) {
    const original = originalParagraphFor(project, paragraph);
    const candidates = buildParagraphAnchorCandidates(original, requestedRange(paragraph, original));
    if (!candidates.length) continue;
    const fragments = new Map<string, DialogueAnchorCatalogFragment>();
    for (const candidate of candidates) {
      let fragment = fragments.get(candidate.splitFragmentId);
      if (!fragment) {
        fragment = { fragmentId: candidate.splitFragmentId, anchors: [] };
        fragments.set(candidate.splitFragmentId, fragment);
      }
      fragment.anchors.push({
        fragmentId: candidate.fragmentId,
        type: candidate.type,
        ...(candidate.preview ? { preview: candidate.preview } : {})
      });
    }
    result.paragraphs.push({ paragraphId: original.id, fragments: [...fragments.values()] });
  }
  return result;
}

function anchorCandidateMap(
  project: Project,
  paragraph: Paragraph
): { candidates: DialogueAnchorCandidate[]; byId: Map<string, DialogueAnchorCandidate> } {
  const original = originalParagraphFor(project, paragraph);
  const candidates = buildParagraphAnchorCandidates(original, requestedRange(paragraph, original));
  return { candidates, byId: new Map(candidates.map(candidate => [candidate.fragmentId, candidate])) };
}

function splitsSurrogate(text: string, index: number): boolean {
  return index > 0 && index < text.length
    && /[\uDC00-\uDFFF]/u.test(text[index])
    && /[\uD800-\uDBFF]/u.test(text[index - 1]);
}

interface ResolvedBoundary {
  start: number;
  end: number;
}

function resolveAnchorBoundary(
  anchor: DialogueAnchor,
  candidate: DialogueAnchorCandidate,
  byId: ReadonlyMap<string, DialogueAnchorCandidate>,
  paragraph: Paragraph
): { boundary: ResolvedBoundary | null; issue: AnchorIssue | null } {
  const boundary = anchor.boundary;
  if (!boundary) return { boundary: null, issue: null };

  const candidateFrom = candidate.start - paragraph.start;
  const candidateTo = candidate.end - paragraph.start;
  const candidateLocalText = paragraph.text.slice(candidateFrom, candidateTo);

  // 目录候选 ID 可以作为显式替代边界；范围仍必须落在当前请求段落内，
  // 且不能拆开 Unicode 字符。ID 方式不要求引用候选嵌套，便于模型用目录
  // 中相邻的稳定单元表达一个更宽或更窄的替代范围。
  const toLocal = (absoluteRange: { start: number; end: number }): ResolvedBoundary | null => {
    const start = absoluteRange.start - paragraph.start;
    const end = absoluteRange.end - paragraph.start;
    if (start < 0 || end > paragraph.text.length || end <= start) return null;
    if (splitsSurrogate(paragraph.text, start) || splitsSurrogate(paragraph.text, end)) return null;
    return { start, end };
  };

  const possibleModes = Number(Boolean(boundary.spanIds?.length))
    + Number(Boolean(boundary.startAnchorId || boundary.endAnchorId))
    + Number(Boolean(boundary.quote));
  if (possibleModes > 1) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary 同时给出多种边界方式，已保留完整候选` }
    };
  }

  if (boundary.spanIds?.length) {
    const referenced = boundary.spanIds.map(id => byId.get(id));
    if (referenced.some(item => item === undefined)) {
      return {
        boundary: null,
        issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 spanIds 引用未知候选，已保留完整候选` }
      };
    }
    const units = (referenced as DialogueAnchorCandidate[]).sort((left, right) => left.start - right.start);
    for (let index = 1; index < units.length; index++) {
      if (units[index - 1].end !== units[index].start) {
        return {
          boundary: null,
          issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 spanIds 不连续，已保留完整候选` }
        };
      }
    }
    const resolved = toLocal({ start: units[0].start, end: units.at(-1)!.end });
    if (!resolved) {
      return {
        boundary: null,
        issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 spanIds 超出段落范围，已保留完整候选` }
      };
    }
    return { boundary: resolved, issue: null };
  }

  if (boundary.startAnchorId || boundary.endAnchorId) {
    if (!boundary.startAnchorId || !boundary.endAnchorId) {
      return {
        boundary: null,
        issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的起止候选 ID 必须同时给出，已保留完整候选` }
      };
    }
    const startUnit = byId.get(boundary.startAnchorId);
    const endUnit = byId.get(boundary.endAnchorId);
    if (!startUnit || !endUnit || endUnit.end <= startUnit.start) {
      return {
        boundary: null,
        issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 引用了无效起止候选，已保留完整候选` }
      };
    }
    const resolved = toLocal({ start: startUnit.start, end: endUnit.end });
    if (!resolved) {
      return {
        boundary: null,
        issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的起止候选超出段落范围，已保留完整候选` }
      };
    }
    return { boundary: resolved, issue: null };
  }

  const quote = boundary.quote ?? '';
  if (!quote) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary 为空，已保留完整候选` }
    };
  }
  if (quote.length > DIALOGUE_ANCHOR_QUOTE_MAX) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary quote 超出长度上限，已保留完整候选` }
    };
  }
  const first = candidateLocalText.indexOf(quote);
  if (first < 0) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary quote 不在候选原文中，已保留完整候选` }
    };
  }
  if (candidateLocalText.indexOf(quote, first + 1) >= 0) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary quote 在候选内重复，无法唯一定位，已保留完整候选` }
    };
  }
  const start = candidateFrom + first;
  const end = start + quote.length;
  if (splitsSurrogate(paragraph.text, start) || splitsSurrogate(paragraph.text, end)) {
    return {
      boundary: null,
      issue: { status: 'needs_review', reason: `锚点 ${anchor.fragmentId} 的 boundary quote 边界不可用，已保留完整候选` }
    };
  }
  return { boundary: { start, end }, issue: null };
}

function sanitizeAnchorEmotion(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const normalized = normalizePresentationEmotion(trimmed);
  if (normalized && (PRESENTATION_EMOTIONS as readonly string[]).includes(normalized)) return normalized;
  return undefined;
}

function sanitizeAnchorAction(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  // action 只是简短的演出元数据，不能承载句子、换行或提示注入文本。
  if (!trimmed || trimmed.length > 40 || !/^[\p{L}\p{N}_-]{1,40}$/u.test(trimmed)) return null;
  return trimmed;
}

interface AcceptedAnchor {
  start: number;
  end: number;
  type: PresentationSegmentType;
  speaker: SpeakerResolution | undefined;
  emotion: string | null | undefined;
  action: string | null | undefined;
}

export interface DialogueAnchorCompileResult {
  segments: DialogueSegment[];
  diagnostic?: PresentationDiagnostic;
}

/** 应用拥有的锚点引用错误：未知角色 ID 属于严格引用错误，不是可选标注损坏。 */
export class DialogueAnchorReferenceError extends Error {
  readonly anchorReferenceError = true;

  constructor(speakerId: string) {
    super(`对话引用未知角色 ${speakerId}（锚点）`);
    this.name = 'DialogueAnchorReferenceError';
  }
}

function fallbackNarration(
  paragraph: Paragraph,
  reason: string,
  status: PresentationDiagnosticStatus,
  existing?: PresentationDiagnostic
): DialogueAnchorCompileResult {
  const segments: DialogueSegment[] = paragraph.text
    ? [{
      type: 'narration', start: 0, end: paragraph.text.length,
      speakerId: null, speakerName: null, emotion: null, action: null
    }]
    : [];
  return {
    segments,
    diagnostic: mergePresentationDiagnostics(existing, { status, reason: boundedReason(reason) })
  };
}

function sameSlice(
  left: Pick<DialogueSegment, 'type' | 'speakerId' | 'speakerName' | 'emotion' | 'action'>,
  right: Pick<DialogueSegment, 'type' | 'speakerId' | 'speakerName' | 'emotion' | 'action'>
): boolean {
  return left.type === right.type
    && left.speakerId === right.speakerId
    && left.speakerName === right.speakerName
    && left.emotion === right.emotion
    && (left.action ?? null) === (right.action ?? null);
}

type SegmentGeometry = Pick<
  DialogueSegment,
  'type' | 'start' | 'end' | 'speakerId' | 'speakerName' | 'emotion' | 'action'
>;

function textSliceProblem(segments: readonly SegmentGeometry[], text: string): string | null {
  let cursor = 0;
  for (const segment of segments) {
    if (segment.start !== cursor || segment.end <= segment.start || segment.end > text.length) {
      return '片段必须按原文 UTF-16 偏移完整连续覆盖';
    }
    if (splitsSurrogate(text, segment.start) || splitsSurrogate(text, segment.end)) {
      return '片段不能拆开 Unicode 字符';
    }
    if (segment.type === 'narration' && (segment.speakerId || (segment.speakerName ?? '').trim())) {
      return '旁白片段不能绑定说话人';
    }
    cursor = segment.end;
  }
  return cursor === text.length ? null : '片段没有覆盖段尾原文';
}

/**
 * 把模型 anchors 落地为持久化 segments。
 *
 * - 只有目录中的候选才可被采用；未知 fragmentId 不会静默通过，而是记录诊断。
 * - 候选内部边界只接受唯一逐字 quote 或目录内候选 ID；歧义/重复 quote 保留完整候选。
 * - 说话人只采用作者原文可证明的归属；已声明但无原文依据的说话人本地降级为未知。
 * - 未标注区间沿用 sourcePresentationTypedSpans() 的旁白/对白/心理分类与既有
 *   front/post cue 说话人提取。
 * - 最终必须对整段 UTF-16 原文无损覆盖；否则降级为整段旁白，绝不丢字。
 */
function anchorDisplay(anchor: DialogueAnchor): string {
  const id = anchor.fragmentId?.trim();
  return id ? `锚点 ${id}` : `剧本片段「${(anchor.quote ?? '').slice(0, 24)}」`;
}

/** 将模型给出的逐字 quote 定位到当前段落的 UTF-16 区间；歧义直接拒绝该行。 */
function resolveQuoteRange(paragraph: Paragraph, quote: string): { start: number; end: number } | string {
  if (!quote.trim()) return 'quote 为空';
  if (quote.length > DIALOGUE_ANCHOR_QUOTE_MAX) return `quote 超过 ${DIALOGUE_ANCHOR_QUOTE_MAX} 字符上限`;
  let token = quote;
  let first = paragraph.text.indexOf(token);
  if (first < 0) {
    const trimmed = quote.trim();
    if (trimmed !== quote) {
      token = trimmed;
      first = paragraph.text.indexOf(token);
    }
  }
  if (first < 0) return 'quote 不在当前段落原文中';
  if (paragraph.text.indexOf(token, first + 1) >= 0) return 'quote 在当前段落中重复，无法唯一定位';
  const start = first;
  const end = start + token.length;
  if (splitsSurrogate(paragraph.text, start) || splitsSurrogate(paragraph.text, end)) return 'quote 边界拆开 Unicode 字符';
  return { start, end };
}

function baselineDialogueSegments(baseSegments: readonly SegmentGeometry[]): DialogueSegment[] {
  return baseSegments.map(segment => ({
    type: segment.type,
    start: segment.start,
    end: segment.end,
    speakerId: segment.speakerId,
    speakerName: segment.speakerName,
    emotion: segment.emotion ?? null,
    action: segment.action ?? null
  }));
}

/**
 * 把模型剧本行落地为持久化 segments。
 *
 * - 每行可用 fragmentId（旧协议）或 quote（新脚本协议）表达原文范围；
 *   未知/无效锚点只跳过该行，绝不把整段降级为旁白。
 * - quote 必须在当前段落唯一逐字出现；模型文本永远不成为展示文本。
 * - 模型可提供已知角色 speakerId 以维持跨段说话人连续性；未知职务/称呼
 *   可作为 speakerName 显示，但不绑立绘。
 * - 未覆盖区间沿用原文基线分类，最终仍必须完整、无损覆盖整段原文。
 */
export function compileDialogueAnchors(
  project: Project,
  paragraph: Paragraph,
  line: DialogueLine
): DialogueAnchorCompileResult {
  const existing = line.presentationDiagnostic;
  const anchors = line.anchors ?? [];
  if (!anchors.length) {
    return { segments: [], ...(existing ? { diagnostic: existing } : {}) };
  }
  if (!paragraph.text) return { segments: [], ...(existing ? { diagnostic: existing } : {}) };

  const issues: AnchorIssue[] = [];
  const accepted: AcceptedAnchor[] = [];
  const { byId } = anchorCandidateMap(project, paragraph);
  const characters = new Map(project.characters.map(character => [character.id, character]));

  for (const anchor of anchors) {
    const label = anchorDisplay(anchor);
    let range: ResolvedBoundary | null = null;
    let candidate: DialogueAnchorCandidate | undefined;
    let quoteBased = false;

    if (anchor.quote !== undefined) {
      quoteBased = true;
      const resolved = resolveQuoteRange(paragraph, anchor.quote);
      if (typeof resolved === 'string') {
        issues.push({ status: 'degraded', reason: `${label} ${resolved}，已跳过该行` });
        continue;
      }
      range = resolved;
      if (anchor.boundary) {
        issues.push({ status: 'needs_review', reason: `${label} 同时给出 quote 和 boundary，已使用 quote` });
      }
    } else {
      candidate = byId.get(anchor.fragmentId ?? '');
      if (!candidate) {
        issues.push({ status: 'degraded', reason: `${label} 不在原文目录，已跳过该行` });
        continue;
      }
      range = { start: candidate.start - paragraph.start, end: candidate.end - paragraph.start };
      const boundaryResult = resolveAnchorBoundary(anchor, candidate, byId, paragraph);
      if (boundaryResult.issue) {
        issues.push(boundaryResult.issue);
        // 边界无法唯一收窄时仍使用完整候选，而不是丢掉整段。
      } else if (boundaryResult.boundary) {
        range = boundaryResult.boundary;
      }
    }

    if (!range || range.start < 0 || range.end > paragraph.text.length || range.end <= range.start) {
      issues.push({ status: 'degraded', reason: `${label} 的边界超出当前段落，已跳过该行` });
      continue;
    }
    if (splitsSurrogate(paragraph.text, range.start) || splitsSurrogate(paragraph.text, range.end)) {
      issues.push({ status: 'degraded', reason: `${label} 的边界拆开 Unicode 字符，已跳过该行` });
      continue;
    }

    if (quoteBased && anchor.type === 'dialogue') {
      range.start = annotatedSpeechStart(project, paragraph, range.start, range.end, anchor.speakerId, anchor.speakerName);
    }
    const source = sourceDialogueAttribution(project, paragraph, range.start, range.end);
    const sourceType = source.type ?? candidate?.type ?? anchor.type;
    let type: PresentationSegmentType;
    let typeChanged = false;
    if (quoteBased) {
      // 新脚本协议由模型判定演出类型；quote 已精确锚定原文，长职务/无引号对白不再被启发式否决。
      type = anchor.type;
      if (type !== 'narration' && sourceType === 'narration') {
        issues.push({ status: 'needs_review', reason: `${label} 原文提示语为旁白，已按剧本行采用 ${type}` });
      }
    } else {
      if (anchor.type !== 'narration' && sourceType === 'narration') {
        issues.push({ status: 'degraded', reason: `${label} 的原文无法支持该对白或心理活动标注，已跳过该行` });
        continue;
      }
      type = anchor.type === 'narration' ? 'narration' : sourceType;
      typeChanged = anchor.type !== sourceType;
      if (typeChanged) issues.push({ status: 'needs_review', reason: `${label} 的语义标注与原文提示不一致，已采用保守分类` });
    }

    const speakerSpecified = Boolean(anchor.speakerId?.trim() || anchor.speakerName?.trim());
    let speaker: SpeakerResolution | undefined;
    let speakerUncertain = false;
    if (type === 'narration') {
      speaker = { speakerId: null, speakerName: null };
      if (speakerSpecified) issues.push({ status: 'needs_review', reason: `${label} 是旁白，已忽略说话人标注` });
    } else {
      const modelId = anchor.speakerId?.trim() || null;
      const modelName = anchor.speakerName?.trim() || null;
      if (modelId) {
        const character = characters.get(modelId);
        if (character) {
          const knownNames = [character.name, ...character.aliases];
          const display = modelName && knownNames.includes(modelName) ? modelName : character.name;
          speaker = { speakerId: character.id, speakerName: display };
        } else {
          issues.push({ status: 'needs_review', reason: `${label} 引用了未知角色 ${modelId}，已按显示名保留` });
          if (modelName) {
            const resolved = resolveGroundedSpeaker(project, null, modelName, paragraph.text);
            if (resolved.problem) {
              speakerUncertain = true;
              issues.push({ status: 'needs_review', reason: `${label} 的显示名缺少原文依据（${resolved.problem}），已保留未知` });
              speaker = { speakerId: null, speakerName: null };
            } else {
              speaker = resolved.speaker;
            }
          } else {
            speakerUncertain = true;
            speaker = { speakerId: null, speakerName: null };
          }
        }
      } else if (modelName) {
        const resolve = type === 'dialogue' ? resolveAnnotatedSpeech : resolveSourceDialogueSpeaker;
        const resolved = resolve(project, paragraph, range.start, range.end, null, modelName);
        if (resolved.problem) {
          speakerUncertain = true;
          issues.push({ status: 'needs_review', reason: `${label} 的说话人缺少原文依据（${resolved.problem}），已保留未知` });
          speaker = { speakerId: null, speakerName: null };
        } else {
          speaker = resolved.speaker;
        }
      } else if (source.label || source.conflict) {
        const resolved = resolveSourceDialogueSpeaker(project, paragraph, range.start, range.end, null, null);
        if (resolved.problem) {
          speakerUncertain = true;
          issues.push({ status: 'needs_review', reason: `${label} 的说话人缺少原文依据（${resolved.problem}），已保留未知` });
          speaker = { speakerId: null, speakerName: null };
        } else {
          speaker = resolved.speaker;
        }
      } else {
        // 没有可核对说话人时保留未知；不编造姓名，也不阻断该行演出。
        speaker = { speakerId: null, speakerName: null };
      }
    }

    const emotion = sanitizeAnchorEmotion(anchor.emotion);
    if (anchor.emotion !== undefined && anchor.emotion !== null && emotion === undefined) {
      issues.push({ status: 'needs_review', reason: `${label} 的情绪标签不在受支持分类中，已回退` });
    }
    const action = sanitizeAnchorAction(anchor.action);
    if (anchor.action !== undefined && anchor.action !== null && action === null) {
      issues.push({ status: 'needs_review', reason: `${label} 的 action 不是受支持的简短动作标签，已回退` });
    }

    accepted.push({
      start: range.start,
      end: range.end,
      type,
      speaker,
      emotion: typeChanged || speakerUncertain ? null : emotion,
      action: typeChanged || speakerUncertain ? null : action
    });
  }

  // 只跳过重叠/乱序的剧本行，不因此丢弃整段。按原文顺序稳定落地。
  accepted.sort((left, right) => left.start - right.start || left.end - right.end);
  const orderedAccepted: AcceptedAnchor[] = [];
  let previousEnd = 0;
  for (const anchor of accepted) {
    if (anchor.start < previousEnd) {
      issues.push({ status: 'degraded', reason: '剧本行重叠或乱序，已跳过重叠部分' });
      continue;
    }
    orderedAccepted.push(anchor);
    previousEnd = anchor.end;
  }

  const compiled = compilePresentationSegments({ ...project, dialogueLines: [] }, paragraph);
  const baseSegments: SegmentGeometry[] = compiled.map(segment => ({
    type: segment.type,
    start: segment.start,
    end: segment.end,
    speakerId: segment.speakerId,
    speakerName: segment.speakerName,
    emotion: segment.emotion,
    action: segment.action ?? null
  }));
  if (!baseSegments.length || textSliceProblem(baseSegments, paragraph.text)) {
    return fallbackNarration(paragraph, '无法建立原文演出分段，已降级为整段旁白', 'degraded', existing);
  }

  const cuts = new Set<number>([0, paragraph.text.length]);
  for (const segment of baseSegments) {
    cuts.add(segment.start);
    cuts.add(segment.end);
  }
  for (const anchor of orderedAccepted) {
    cuts.add(anchor.start);
    cuts.add(anchor.end);
  }
  const ordered = [...cuts]
    .filter(value => Number.isInteger(value) && value >= 0 && value <= paragraph.text.length)
    .sort((left, right) => left - right);

  const output: DialogueSegment[] = [];
  let baseIndex = 0;
  for (let index = 0; index < ordered.length - 1; index++) {
    const start = ordered[index];
    const end = ordered[index + 1];
    if (end <= start) continue;
    while (baseIndex < baseSegments.length && baseSegments[baseIndex].end <= start) baseIndex++;
    const base = baseSegments[baseIndex];
    if (!base || base.start > start || base.end < end) {
      return {
        segments: baselineDialogueSegments(baseSegments),
        diagnostic: mergePresentationDiagnostics(existing, diagnosticFromIssues([
          ...issues,
          { status: 'degraded', reason: '原文分段出现空洞，已保留原文基线演出分段' }
        ]))
      };
    }

    const anchor = orderedAccepted.find(item => item.start <= start && end <= item.end);
    const type = anchor?.type ?? base.type;
    let speakerId: string | null = base.type === 'narration' ? null : base.speakerId;
    let speakerName: string | null = base.type === 'narration' ? null : base.speakerName;
    if (type !== 'narration') {
      if (anchor?.speaker) {
        speakerId = anchor.speaker.speakerId;
        speakerName = anchor.speaker.speakerName;
      } else if (!anchor && base.type === 'narration') {
        speakerId = null;
        speakerName = null;
      }
    } else {
      speakerId = null;
      speakerName = null;
    }

    const emotion = anchor?.emotion !== undefined ? anchor.emotion : base.emotion;
    const action = anchor?.action !== undefined ? anchor.action : base.action;
    const slice = { type, speakerId, speakerName, emotion, action };
    const previous = output[output.length - 1];
    if (previous && previous.end === start && sameSlice(previous, slice)) {
      previous.end = end;
      continue;
    }
    output.push({ ...slice, start, end });
  }

  if (output.length > DIALOGUE_SEGMENT_MAX) {
    return {
      segments: baselineDialogueSegments(baseSegments),
      diagnostic: mergePresentationDiagnostics(existing, diagnosticFromIssues([
        ...issues,
        { status: 'degraded', reason: '剧本行数量超出上限，已保留原文基线演出分段' }
      ]))
    };
  }
  const problem = textSliceProblem(output, paragraph.text);
  if (problem) {
    return {
      segments: baselineDialogueSegments(baseSegments),
      diagnostic: mergePresentationDiagnostics(existing, diagnosticFromIssues([
        ...issues,
        { status: 'degraded', reason: `剧本分段未通过无损覆盖检查（${problem}），已保留原文基线演出分段` }
      ]))
    };
  }

  return {
    segments: output,
    diagnostic: mergePresentationDiagnostics(existing, diagnosticFromIssues(issues))
  };
}
