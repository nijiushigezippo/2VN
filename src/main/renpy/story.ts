import { portraitActor, portraitRevealed } from '../../shared/portrait-demand';
import { cameraFor, performanceBeat } from '../../shared/cinematic';
import { mediaRecord } from '../media-store';
import { castForBeat } from './stage';
import { createHash } from 'node:crypto';
import type {
  Character,
  DialogueLine,
  Project,
  Scene,
  VisualAsset,
  VisualAssetMeta
} from '../../shared/schema';
import { validateProject } from '../../shared/project-utils';
import { idToIndex } from '../../shared/novel-parser';
import { CHARACTER_PORTRAIT_EXPRESSIONS, IMAGE_MAX_FILE_SIZE_BYTES, type ExpressionType } from '../../shared/constants';
import { normalizePortraitEmotion, resolveApprovedBase, getApprovedSceneImages } from '../../shared/visual-workflow';
import { hasUsableCutout } from '../../shared/portrait-cutout';
import { isValidDataImageUrl } from '../../shared/url-utils';
import {
  compilePresentationSegments, presentationEmotionAssetKey,
  type NovelPresentationSegment
} from '../../shared/novel-presentation';
import {
  resolvePresentationBackground,
  sceneEvidenceRevealed
} from '../../shared/presentation-scene';
import type { AtmospherePresentation } from '../../shared/background-presentation';
import { resolveVisualPresentation } from '../../shared/visual-shot-resolver';
import { atmosphereImages } from '../../atmosphere/media';

/**
 * Source-to-Ren'Py story projection.
 *
 * This module is intentionally side-effect free: it validates an existing
 * project snapshot and derives a lossless, source-referenced event stream. It
 * never downloads, generates or executes anything, and it never invents audio,
 * art or animation that the project does not contain. UI/SDK work is handled
 * by the service layer.
 */

export type RenpyStoryMode = 'visual' | 'text';

export const RENPY_ISSUE_REPORT_LIMIT = 100;
/** Long say statements are only split at a safe boundary; text itself is never rewritten. */
import { RENPY_SAY_MAX_CHARS, safeSplitOffsets, renpySourceReadingEnds } from '../../shared/reading-pages';
export { RENPY_SAY_MAX_CHARS, renpySourceReadingEnds };
export const RENPY_SCREEN_WIDTH = 1280;
export const RENPY_SCREEN_HEIGHT = 720;
export const RENPY_DEFAULT_TEXT_SIZE = 28;

export interface RenpyStoryIssue {
  code: string;
  resourceId: string;
  paragraphId: string;
  message: string;
}

export interface RenpyParagraphRecord {
  id: string;
  chapterId: string;
  /** Exact slice of `fullText`; never normalized or rewritten. */
  text: string;
  start: number;
  end: number;
}

export interface RenpyChapterRecord {
  /** Source chapter id (schema-constrained, e.g. ch-1). */
  id: string;
  /** Stable ASCII label/file key derived from project + source chapter. */
  key: string;
  title: string;
  paragraphStartIdx: number;
  paragraphEndIdx: number;
}

export interface RenpySceneRecord {
  id: string;
  type: 'background' | 'illustration';
  paragraphStartIdx: number;
  paragraphEndIdx: number;
}

export interface RenpyCharacterRecord {
  /** Stable hashed ASCII identifier; duplicate display names never collide. */
  id: string;
  /** Original project id, recorded only for provenance (never executable). */
  sourceId: string;
  name: string;
  aliases: string[];
  /** True when this is an unregistered source speaker label (e.g. 女生 / ？). */
  unknown?: boolean;
}

export type RenpyImageMime = 'image/png' | 'image/jpeg' | 'image/webp';
export type RenpyPortraitExpression = 'normal' | ExpressionType;
export type RenpyNarrationKind = 'narration' | 'inner_monologue';
export type RenpyCgPresentation = 'full' | 'overlay' | 'closeup';

export type RenpyEventType =
  | 'narration'
  | 'dialogue'
  | 'scene_change'
  | 'character_show'
  | 'character_hide'
  | 'expression_change'
  | 'cg_show'
  | 'cg_hide'
  | 'bgm_play'
  | 'bgm_stop'
  | 'sfx_play'
  | 'transition';

export type RenpyCharacterPosition = 'left' | 'center' | 'right';

export interface RenpyEventBase {
  id: string;
  type: RenpyEventType;
  chapterId: string;
  paragraphId: string;
  sceneId: string | null;
  sourceStart: number;
  sourceEnd: number;
  /** Technical events do not carry player-visible narrative text. */
  technical: boolean;
}

export interface RenpyNarrationEvent extends RenpyEventBase {
  type: 'narration';
  text: string;
  /** Source text stays unchanged; this only selects the presentation treatment. */
  kind?: RenpyNarrationKind;
  speakerName?: string | null;
}

export interface RenpyDialogueEvent extends RenpyEventBase {
  type: 'dialogue';
  text: string;
  characterId: string;
  expression: RenpyPortraitExpression;
  /** Source-provided label for native history/name box (never a guessed name). */
  speakerName?: string | null;
  unknown?: boolean;
}

export interface RenpySceneChangeEvent extends RenpyEventBase {
  type: 'scene_change';
  /** Always a real background-layer image; a bare `scene` is never emitted. */
  assetId: string;
  /** Stable location/variant key used to avoid redundant background resets. */
  backgroundKey?: string | null;
  /** Neutral runtime placeholder, never a claimed source environment. */
  placeholder?: boolean;
  fallbackLabel?: string;
  atmosphere?: AtmospherePresentation;
  weatherOverlay?: 'snow' | 'rain' | null;
  shotFrame?: 'reported' | 'flashback' | 'dream' | null;
  keepBackdropFile?: boolean;
}

export interface RenpyCharacterShowEvent extends RenpyEventBase {
  type: 'character_show';
  characterId: string;
  assetId: string;
  expression: RenpyPortraitExpression;
  position: RenpyCharacterPosition;
  listening?: boolean;
  trio?: boolean;
}

export interface RenpyCharacterHideEvent extends RenpyEventBase {
  type: 'character_hide';
  characterId: string;
}

export interface RenpyExpressionChangeEvent extends RenpyEventBase {
  type: 'expression_change';
  characterId: string;
  assetId: string;
  expression: RenpyPortraitExpression;
}

export interface RenpyCgShowEvent extends RenpyEventBase {
  type: 'cg_show';
  assetId: string;
  camera?: import('../../shared/schema').Camera;
  beat?: ReturnType<typeof performanceBeat>;
  presentation?: RenpyCgPresentation;
}

export interface RenpyCgHideEvent extends RenpyEventBase {
  type: 'cg_hide';
  assetId: string;
}

/** Audio events are supported for script dispatch only; story creation never emits them. */
export interface RenpyBgmPlayEvent extends RenpyEventBase {
  type: 'bgm_play';
  resourceId: string;
  fadeInMs?: number;
}

export interface RenpyBgmStopEvent extends RenpyEventBase {
  type: 'bgm_stop';
  fadeOutMs?: number;
}

export interface RenpySfxPlayEvent extends RenpyEventBase {
  type: 'sfx_play';
  resourceId: string;
  volume?: number;
}

export interface RenpyTransitionEvent extends RenpyEventBase {
  type: 'transition';
  kind: 'fade' | 'dissolve';
  durationMs: number;
}

export type RenpyEvent =
  | RenpyNarrationEvent
  | RenpyDialogueEvent
  | RenpySceneChangeEvent
  | RenpyCharacterShowEvent
  | RenpyCharacterHideEvent
  | RenpyExpressionChangeEvent
  | RenpyCgShowEvent
  | RenpyCgHideEvent
  | RenpyBgmPlayEvent
  | RenpyBgmStopEvent
  | RenpySfxPlayEvent
  | RenpyTransitionEvent;

export interface RenpyAssetSourceRef {
  role: 'background' | 'cg' | 'portrait';
  sourceId: string;
  chapterId: string;
  paragraphId: string;
  characterId?: string;
  expression?: RenpyPortraitExpression;
  /** The display-only transparent derivative supplied the exported bytes. */
  cutout: boolean;
}

export interface RenpyAssetRecord {
  id: string;
  kind: 'background' | 'cg' | 'portrait';
  fileName: string;
  /** data URL of the exact bytes exported to `fileName`. */
  dataUrl: string;
  mime: RenpyImageMime;
  byteLength: number;
  sha256: string;
  sourceRefs: RenpyAssetSourceRef[];
}

export interface RenpyManifestParagraph {
  id: string;
  chapterId: string;
  start: number;
  end: number;
  sha256: string;
}

export interface RenpyManifestChapter extends RenpyChapterRecord {
  label: string;
}

export type RenpyManifestAsset = Omit<RenpyAssetRecord, 'dataUrl'>;

export interface RenpyManifestEvent {
  sequence: number;
  id: string;
  type: RenpyEventType;
  chapterId: string;
  paragraphId: string;
  sceneId: string | null;
  sourceStart: number;
  sourceEnd: number;
  technical: boolean;
  /** Segment label in the generated .rpy file; null for no-op events. */
  label: string | null;
  assetIds: string[];
  /** Source-side presentation metadata, never modifying the text. */
  segmentKind?: 'narration' | 'dialogue' | 'inner_monologue';
  speakerName?: string | null;
  expression?: RenpyPortraitExpression;
  backgroundKey?: string | null;
  placeholder?: boolean;
  atmosphere?: AtmospherePresentation;
  weatherOverlay?: 'snow' | 'rain' | null;
  cgPresentation?: RenpyCgPresentation;
}

export interface RenpySourceManifest {
  schemaVersion: 1;
  generator: '2VN';
  projectId: string;
  title: string;
  mode: RenpyStoryMode;
  sourceSha256: string;
  originalSource: {
    encoding: Project['novel']['encoding'];
    path: 'source.txt';
    byteLength: number;
    paragraphCount: number;
    fullTextSha256: string;
  };
  paragraphs: RenpyManifestParagraph[];
  chapters: RenpyManifestChapter[];
  characters: RenpyCharacterRecord[];
  scenes: RenpySceneRecord[];
  assets: RenpyManifestAsset[];
  audioResources?: Array<{ id: string; sha256: string }>;
  events: RenpyManifestEvent[];
  issues: RenpyStoryIssue[];
}

export interface RenpyStory {
  mode: RenpyStoryMode;
  projectId: string;
  title: string;
  sourceSha256: string;
  sourceEncoding: Project['novel']['encoding'];
  /** Byte-for-byte decoded source, written verbatim as UTF-8 `source.txt`. */
  fullText: string;
  paragraphCount: number;
  paragraphs: RenpyParagraphRecord[];
  chapters: RenpyChapterRecord[];
  scenes: RenpySceneRecord[];
  characters: RenpyCharacterRecord[];
  assets: RenpyAssetRecord[];
  /** Optional local audio supplied by an upstream event adapter, keyed by game-relative path. */
  audioFiles?: ReadonlyMap<string, Buffer>;
  events: RenpyEvent[];
  issues: RenpyStoryIssue[];
  manifest: RenpySourceManifest;
}

export interface DecodedRenpyImage {
  bytes: Buffer;
  mime: RenpyImageMime;
  sha256: string;
  byteLength: number;
}

export function renpySha256(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Strictly decode and verify PNG/JPEG/WebP bytes. The data URL string itself is
 * never trusted as an image; the decoded bytes must match the declared MIME
 * magic and the image size limit.
 */
export function decodeRenpyImage(dataUrl: string): DecodedRenpyImage | null {
  if (!isValidDataImageUrl(dataUrl, IMAGE_MAX_FILE_SIZE_BYTES)) return null;
  const media = mediaRecord(dataUrl);
  if (media) return { bytes: Buffer.from(media.bytes), mime: media.mime as RenpyImageMime,
    sha256: media.hash, byteLength: media.bytes.byteLength };
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] as RenpyImageMime;
  const base64 = match[2];
  let bytes: Buffer;
  try {
    bytes = Buffer.from(base64, 'base64');
  } catch {
    return null;
  }
  if (bytes.length === 0 || bytes.length > IMAGE_MAX_FILE_SIZE_BYTES) return null;
  if (mime === 'image/png') {
    if (bytes.length < 8 || bytes[0] !== 0x89 || bytes.toString('latin1', 1, 4) !== 'PNG') return null;
  } else if (mime === 'image/jpeg') {
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  } else {
    if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') {
      return null;
    }
  }
  return {
    bytes,
    mime,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byteLength: bytes.length
  };
}

type ImageKind = 'background' | 'cg' | 'portrait';

interface AssetRequest {
  kind: ImageKind;
  role: RenpyAssetSourceRef['role'];
  sourceId: string;
  chapterId: string;
  paragraphId: string;
  dataUrl: string;
  characterId?: string;
  expression?: RenpyPortraitExpression;
  cutout: boolean;
}

interface PendingEvent {
  paragraphIdx: number;
  priority: number;
  event: RenpyEvent;
}

interface PortraitPick {
  asset: VisualAsset;
  expression: RenpyPortraitExpression;
  cutout: boolean;
}

interface PreparedSegment {
  segment: NovelPresentationSegment;
  start: number;
  end: number;
  text: string;
  /** Registered, source-grounded speaker only. */
  character: Character | null;
  speakerName: string | null;
}

const VALID_EXPRESSIONS = new Set<string>(CHARACTER_PORTRAIT_EXPRESSIONS);

function assertSafeText(value: string, label: string): void {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new Error(`${label}包含孤立的高位代理字符（位置 ${index}）`);
      }
      index++;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error(`${label}包含孤立的低位代理字符（位置 ${index}）`);
    }
    const unsafe = (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    if (unsafe) {
      throw new Error(`${label}包含不安全的控制字符 U+${code.toString(16).toUpperCase().padStart(4, '0')}（位置 ${index}）`);
    }
  }
}

function hashId(prefix: 'a' | 'c' | 'ev' | 'ch', parts: Array<string | number>): string {
  return `${prefix}_${renpySha256(parts.join('|')).slice(0, 16)}`;
}

function chapterKey(projectId: string, chapterId: string): string {
  return hashId('ch', [projectId, 'chapter', chapterId]);
}

function characterKey(projectId: string, characterId: string): string {
  return hashId('c', [projectId, 'character', characterId]);
}

function eventKey(projectId: string, role: string, paragraphId: string, offset: number, extra = ''): string {
  return hashId('ev', [projectId, 'event', role, paragraphId, offset, extra]);
}

function eventPresentationFields(event: RenpyEvent): Pick<RenpyManifestEvent,
  'segmentKind' | 'speakerName' | 'expression' | 'backgroundKey' | 'placeholder' | 'cgPresentation' | 'atmosphere' | 'weatherOverlay'> {
  switch (event.type) {
    case 'narration':
      return { segmentKind: event.kind === 'inner_monologue' ? 'inner_monologue' : 'narration', ...(event.speakerName ? { speakerName: event.speakerName } : {}) };
    case 'dialogue':
      return { segmentKind: 'dialogue', speakerName: event.speakerName ?? null, expression: event.expression };
    case 'scene_change':
      return { backgroundKey: event.backgroundKey ?? null, placeholder: event.placeholder === true,
        atmosphere: event.atmosphere, weatherOverlay: event.weatherOverlay };
    case 'cg_show':
      return event.presentation ? { cgPresentation: event.presentation } : {};
    default:
      return {};
  }
}

function chapterIndex(project: Project): Map<number, string> {
  const map = new Map<number, string>();
  for (const chapter of project.novel.chapters) {
    for (let index = chapter.paragraphStartIdx; index < chapter.paragraphEndIdx; index++) {
      map.set(index, chapter.id);
    }
  }
  return map;
}

function portraitBaseFailure(project: Project, character: Character, base: VisualAsset | null): { code: string; message: string } | null {
  if (base) return null;
  const candidates: VisualAsset[] = [];
  if (character.basePortrait) candidates.push(character.basePortrait);
  for (const entry of character.assetArchive) if (!entry.mergedFromCharacterId && entry.kind === 'base') candidates.push(entry.asset);
  if (!candidates.length) {
    return { code: 'portrait_missing', message: `角色 ${character.name || character.id} 没有可用于导出的立绘。` };
  }
  if (candidates.some(asset => !asset.meta)) {
    return { code: 'portrait_legacy_unreviewed', message: `角色 ${character.name || character.id} 的立绘缺少审核记录，未用于导出。` };
  }
  if (candidates.some(asset => asset.meta && asset.meta.status !== 'approved')) {
    return { code: 'portrait_not_approved', message: `角色 ${character.name || character.id} 的立绘尚未批准。` };
  }
  return {
    code: 'portrait_version_mismatch',
    message: `角色 ${character.name || character.id} 的立绘与当前风格或角色设计版本不匹配。`
  };
}

function isCurrentMeta(meta: VisualAssetMeta, project: Project, character: Character): boolean {
  return meta.status === 'approved' &&
    meta.styleVersion === project.visualStyle.version &&
    meta.designVersion === character.visualDesign.version;
}

function pickExpressionAsset(
  project: Project,
  character: Character,
  baseId: string,
  expression: ExpressionType
): VisualAsset | null {
  const direct = character.expressionPortraits[expression] ?? null;
  const archived = character.assetArchive
    .filter(entry => !entry.mergedFromCharacterId && entry.kind === 'expression' && entry.slot === expression)
    .map(entry => entry.asset);
  for (const candidate of [direct, ...archived]) {
    if (!candidate?.meta) continue;
    if (!isCurrentMeta(candidate.meta, project, character)) continue;
    if (candidate.meta.baseId !== baseId) continue;
    return candidate;
  }
  return null;
}

function pickPortrait(
  project: Project,
  character: Character,
  emotion: string | null | undefined
): { pick: PortraitPick | null; failure: { code: string; message: string } | null } {
  const base = resolveApprovedBase(project, character);
  if (!base?.meta) {
    return { pick: null, failure: portraitBaseFailure(project, character, base) };
  }
  const baseId = base.meta.id;
  const expression = normalizePortraitEmotion(emotion);
  if (expression) {
    const candidate = pickExpressionAsset(project, character, baseId, expression);
    if (candidate) {
      return {
        pick: {
          asset: candidate,
          expression,
          cutout: hasUsableCutout(candidate)
        },
        failure: null
      };
    }
  }
  return {
    pick: { asset: base, expression: 'normal', cutout: hasUsableCutout(base) },
    failure: null
  };
}

function sceneAssetFailure(scene: Scene, image: VisualAsset | undefined, codePrefix: string): { code: string; message: string } {
  if (!image) return { code: `${codePrefix}_missing`, message: `场景 ${scene.id} 没有可用于导出的画面。` };
  if (!image.meta) return { code: `${codePrefix}_legacy_unreviewed`, message: `场景 ${scene.id} 的画面缺少审核记录，未用于导出。` };
  if (image.meta.status !== 'approved') return { code: `${codePrefix}_not_approved`, message: `场景 ${scene.id} 的画面尚未批准。` };
  return { code: `${codePrefix}_version_mismatch`, message: `场景 ${scene.id} 的画面与当前场景/风格版本不匹配。` };
}

function pickSceneAsset(project: Project, scene: Scene, codePrefix: 'background' | 'cg'): {
  picks: VisualAsset[];
  failure: { code: string; message: string } | null;
} {
  const candidates: Array<VisualAsset | null> = [scene.image, ...scene.imageArchive];
  const existing = candidates.filter((asset): asset is VisualAsset => !!asset);
  if (!existing.length) {
    return { picks: [], failure: { code: `${codePrefix}_missing`, message: `场景 ${scene.id} 没有可用于导出的画面。` } };
  }
  if (project.visualStyle.status !== 'approved') {
    return {
      picks: [],
      failure: { code: `${codePrefix}_style_unapproved`, message: '全书视觉风格尚未批准，场景画面不会用于导出。' }
    };
  }
  if (scene.promptStatus !== 'approved') {
    return {
      picks: [],
      failure: { code: `${codePrefix}_scene_unapproved`, message: `场景 ${scene.id} 的提示词尚未批准。` }
    };
  }
  const picks = getApprovedSceneImages(project, scene);
  return { picks, failure: picks.length ? null : sceneAssetFailure(scene, existing[0], codePrefix) };
}

function extensionForMime(mime: RenpyImageMime): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg') return 'jpg';
  return 'webp';
}

function issueKey(issue: RenpyStoryIssue): string {
  return `${issue.code}\u0000${issue.resourceId}`;
}

function buildBaseEvent(
  projectId: string,
  role: string,
  paragraph: { id: string; start: number; end: number },
  chapterId: string,
  sceneId: string | null,
  extra = ''
): RenpyEventBase {
  return {
    id: eventKey(projectId, role, paragraph.id, paragraph.start, extra),
    type: 'narration',
    chapterId,
    paragraphId: paragraph.id,
    sceneId,
    sourceStart: paragraph.start,
    sourceEnd: paragraph.end,
    technical: false
  };
}

function fullNarrationSegment(paragraph: { id: string; text: string }): NovelPresentationSegment {
  return {
    id: `${paragraph.id}-s0`,
    paragraphId: paragraph.id,
    start: 0,
    end: paragraph.text.length,
    type: 'narration',
    speakerId: null,
    speakerName: null,
    emotion: null
  };
}

/**
 * Use the shared compiler verbatim. Text mode without any annotation retains
 * the historic whole-paragraph narration contract used by the live reader;
 * visual mode may use its source-only boundaries before AI analysis exists.
 */
function compilePreparedSegments(
  project: Project,
  paragraph: Project['novel']['paragraphs'][number],
  line: DialogueLine | undefined,
  mode: RenpyStoryMode
): PreparedSegment[] {
  const compiled = mode === 'text' && !line
    ? [fullNarrationSegment(paragraph)]
    : compilePresentationSegments(project, paragraph, line);
  const usable = compiled.length > 0 &&
    compiled.every(segment => Number.isInteger(segment.start) && Number.isInteger(segment.end) &&
      segment.start >= 0 && segment.end > segment.start && segment.end <= paragraph.text.length);
  const cursorOk = usable && compiled[0].start === 0 &&
    compiled[compiled.length - 1].end === paragraph.text.length &&
    compiled.every((segment, index) => index === 0 || segment.start === compiled[index - 1].end);
  if (!usable || !cursorOk) {
    return [{
      segment: fullNarrationSegment(paragraph),
      start: 0,
      end: paragraph.text.length,
      text: paragraph.text,
      character: null,
      speakerName: null
    }];
  }

  return compiled.map(segment => ({
    segment,
    start: segment.start,
    end: segment.end,
    text: paragraph.text.slice(segment.start, segment.end),
    character: portraitActor(project, segment, paragraph.start + segment.start) ?? null,
    speakerName: segment.speakerName
  }));
}

export function createRenpyStory(input: unknown, mode: RenpyStoryMode, validateImage?: (bytes: Buffer, cutout?: boolean) => boolean): RenpyStory {
  if (mode !== 'visual' && mode !== 'text') throw new Error('Ren\'Py 导出模式无效。');
  const project = validateProject(input);
  const fullText = project.novel.fullText;
  assertSafeText(fullText, '原文');
  assertSafeText(project.novel.title, '小说标题');
  assertSafeText(project.name, '项目标题');
  for (const paragraph of project.novel.paragraphs) {
    if (fullText.slice(paragraph.start, paragraph.end) !== paragraph.text) {
      throw new Error(`段落 ${paragraph.id} 与原文范围不一致。`);
    }
    assertSafeText(paragraph.text, `段落 ${paragraph.id}`);
  }
  for (const character of project.characters) {
    assertSafeText(character.name, `角色 ${character.id} 名称`);
    for (const alias of character.aliases) assertSafeText(alias, `角色 ${character.id} 别名`);
  }

  const sourceSha256 = renpySha256(fullText);
  const paragraphByIndex = project.novel.paragraphs;
  const chapterForIndex = chapterIndex(project);
  const paragraphCount = paragraphByIndex.length;
  const dialogueByParagraph = new Map<string, DialogueLine>();
  for (const line of project.dialogueLines) dialogueByParagraph.set(line.paragraphId, line);

  const paragraphRecords: RenpyParagraphRecord[] = paragraphByIndex.map(paragraph => {
    const index = idToIndex(paragraph.id);
    const chapterId = chapterForIndex.get(index);
    if (!chapterId) throw new Error(`段落 ${paragraph.id} 不属于任何章节。`);
    return {
      id: paragraph.id,
      chapterId,
      text: paragraph.text,
      start: paragraph.start,
      end: paragraph.end
    };
  });

  const chapterRecords: RenpyChapterRecord[] = project.novel.chapters.map(chapter => ({
    id: chapter.id,
    key: chapterKey(project.id, chapter.id),
    title: chapter.title,
    paragraphStartIdx: chapter.paragraphStartIdx,
    paragraphEndIdx: chapter.paragraphEndIdx
  }));

  const sceneRecords: RenpySceneRecord[] = project.scenes
    .slice()
    .sort((left, right) => left.paragraphStartIdx - right.paragraphStartIdx || left.id.localeCompare(right.id))
    .map(scene => ({
      id: scene.id,
      type: scene.type,
      paragraphStartIdx: scene.paragraphStartIdx,
      paragraphEndIdx: scene.paragraphEndIdx
    }));

  const characters = new Map<string, RenpyCharacterRecord>();
  const assets = new Map<string, RenpyAssetRecord>();
  const issues: RenpyStoryIssue[] = [];
  const issueKeys = new Set<string>();
  let suppressedIssues = 0;

  const addIssue = (code: string, resourceId: string, paragraphId: string, message: string) => {
    const issue = { code, resourceId, paragraphId, message };
    const key = issueKey(issue);
    if (issueKeys.has(key)) return;
    issueKeys.add(key);
    if (issues.length >= RENPY_ISSUE_REPORT_LIMIT) {
      suppressedIssues++;
      return;
    }
    issues.push(issue);
  };

  const addCharacter = (projectCharacter: Character, annotatedName: string | null): RenpyCharacterRecord => {
    const id = characterKey(project.id, projectCharacter.id);
    const existing = characters.get(id);
    if (existing) return existing;
    const record: RenpyCharacterRecord = {
      id,
      sourceId: projectCharacter.id,
      name: annotatedName || projectCharacter.name || projectCharacter.id,
      aliases: [...projectCharacter.aliases]
    };
    characters.set(id, record);
    return record;
  };

  const addUnknownSpeaker = (annotatedName: string | null): RenpyCharacterRecord => {
    const name = (annotatedName ?? '').trim() || '？';
    const id = characterKey(project.id, `speaker:${name.toLowerCase()}`);
    const existing = characters.get(id);
    if (existing) return existing;
    const record: RenpyCharacterRecord = {
      id,
      sourceId: `unknown:${name}`,
      name,
      aliases: [],
      unknown: true
    };
    characters.set(id, record);
    return record;
  };

  const decodedImages = new Map<string, Omit<DecodedRenpyImage, 'bytes'> | null>();
  const assetRefs = new Map<string, Set<string>>();
  const addAsset = (request: AssetRequest): RenpyAssetRecord | null => {
    const imageKey = request.cutout ? `cutout|${request.dataUrl}` : request.dataUrl;
    let decoded = decodedImages.get(imageKey);
    if (decoded === undefined) {
      const image = decodeRenpyImage(request.dataUrl);
      decoded = image && (!validateImage || validateImage(image.bytes, request.cutout))
        ? { sha256: image.sha256, byteLength: image.byteLength, mime: image.mime } : null;
      decodedImages.set(imageKey, decoded);
    }
    if (!decoded) {
      const prefix = request.kind === 'portrait' ? 'portrait' : request.kind;
      addIssue(`${prefix}_invalid_image`, request.sourceId, request.paragraphId,
        `资源 ${request.sourceId} 的图片不是有效的 PNG/JPEG/WebP，或超过大小限制。`);
      return null;
    }
    const dedupeKey = `${request.kind}|${decoded.sha256}`;
    let asset = assets.get(dedupeKey);
    if (!asset) {
      const id = hashId('a', [
        project.id, request.kind, request.role, request.sourceId,
        request.paragraphId, request.characterId ?? '', request.expression ?? '', decoded.sha256
      ]);
      asset = {
        id,
        kind: request.kind,
        fileName: `images/${request.kind === 'portrait' ? 'characters' : request.kind === 'background' ? 'backgrounds' : 'cg'}/${id}.${extensionForMime(decoded.mime)}`,
        dataUrl: request.dataUrl,
        mime: decoded.mime,
        byteLength: decoded.byteLength,
        sha256: decoded.sha256,
        sourceRefs: []
      };
      assets.set(dedupeKey, asset);
      assetRefs.set(dedupeKey, new Set());
    }
    const sourceRef: RenpyAssetSourceRef = {
      role: request.role,
      sourceId: request.sourceId,
      chapterId: request.chapterId,
      paragraphId: request.paragraphId,
      ...(request.characterId ? { characterId: request.characterId } : {}),
      ...(request.expression ? { expression: request.expression } : {}),
      cutout: request.cutout
    };
    const refKey = JSON.stringify(sourceRef);
    const recordedRefs = assetRefs.get(dedupeKey)!;
    if (!recordedRefs.has(refKey)) {
      asset.sourceRefs.push(sourceRef);
      recordedRefs.add(refKey);
    }
    return asset;
  };

  const allEvents: PendingEvent[] = [];
  const pushEvent = (paragraphIdx: number, priority: number, event: RenpyEvent) => {
    allEvents.push({ paragraphIdx, priority, event });
  };

  const chapterAt = (index: number): string => {
    const chapterId = chapterForIndex.get(index);
    if (!chapterId) throw new Error(`段落索引 ${index} 不属于任何章节。`);
    return chapterId;
  };

  const paragraphAt = (index: number) => paragraphByIndex[Math.max(0, Math.min(paragraphCount - 1, index))];

  const preparedByIndex: PreparedSegment[][] = [];
  const preparedAt = (index: number): PreparedSegment[] => {
    if (!preparedByIndex[index]) {
      const paragraph = paragraphByIndex[index];
      preparedByIndex[index] = compilePreparedSegments(
        project, paragraph, dialogueByParagraph.get(paragraph.id), mode
      );
      if (preparedByIndex[index].some(item => item.segment.reason === 'invalid_segments' ||
          item.segment.reason === 'invalid_speaker')) {
        addIssue('presentation_annotation_unusable', paragraph.id, paragraph.id,
          '段内演出标注或说话人依据无效。此段按原文旁白显示。');
      }
    }
    return preparedByIndex[index];
  };

  const canonicalEnds: number[][] = [];
  const sourceEndsAt = (index: number) => canonicalEnds[index] ??= renpySourceReadingEnds(paragraphByIndex[index].text);
  const unitsAt = (index: number) => preparedAt(index).flatMap(item =>
    safeSplitOffsets(item.text, RENPY_SAY_MAX_CHARS).flatMap(local => {
      const start = item.start + local.start;
      const end = item.start + local.end;
      if (mode === 'text') return [{ item, start, end }];
      // A visual export must have the same source-backed display checkpoints
      // as live reading, even when annotation adds extra dialogue boundaries.
      const cuts = [start, ...sourceEndsAt(index).filter(cut => start < cut && cut < end), end];
      return cuts.slice(1).map((next, part) => ({ item, start: cuts[part], end: next }));
    }));

  const pushSayEvents = (index: number) => {
    const paragraph = paragraphByIndex[index];
    // Whitespace-only paragraphs in older TXT imports must not become empty
    // native say boxes. Keep the source paragraph record and offsets intact.
    if (paragraph.text.trim().length === 0) return;
    const chapterId = chapterAt(index);
    // The source-only live script has no scene IDs. Don't build or walk
    // a background timeline for every paragraph of that projection.
    const scene = project.scenes.length ? resolvePresentationBackground(project, index).scene : null;
    for (const { item, start, end } of unitsAt(index)) {
      const text = paragraph.text.slice(start, end);
      const kind = item.segment.type;
      const role = kind === 'dialogue'
        ? (item.character ? 'dialogue' : 'dialogue_unknown')
        : kind === 'inner_monologue' ? 'inner_monologue' : 'narration';
      const base = buildBaseEvent(project.id, role,
        { id: paragraph.id, start: paragraph.start + start, end: paragraph.start + end },
        chapterId, scene?.id ?? null, `${start}|${item.segment.id}`);
      if (kind === 'dialogue' && item.character) {
        const record = addCharacter(item.character, item.speakerName);
        pushEvent(index, 5, {
          ...base,
          type: 'dialogue',
          text,
          characterId: record.id,
          expression: normalizePortraitEmotion(presentationEmotionAssetKey(item.segment.emotion)) ?? 'normal',
          speakerName: item.speakerName ?? record.name
        } satisfies RenpyDialogueEvent);
      } else if (kind === 'dialogue') {
        const record = addUnknownSpeaker(item.speakerName);
        pushEvent(index, 5, {
          ...base,
          type: 'dialogue',
          text,
          characterId: record.id,
          expression: 'normal',
          speakerName: record.name,
          unknown: true
        } satisfies RenpyDialogueEvent);
      } else {
        pushEvent(index, 5, {
          ...base,
          type: 'narration',
          text,
          kind: kind === 'inner_monologue' ? 'inner_monologue' : 'narration'
        } satisfies RenpyNarrationEvent);
      }
    }
  };


  if (mode === 'visual') {
    const backgroundScenes = project.scenes.filter(scene => scene.type === 'background');
    if (!backgroundScenes.length) {
      addIssue('background_unmapped', 'background', paragraphByIndex[0].id, '当前原文缺少已分析的场景范围。');
    }

    const eventAt = (role: string, index: number, offset: number, scene: Scene | null, extra: string) =>
      buildBaseEvent(project.id, role, { id: paragraphAt(index).id, start: offset, end: offset },
        chapterAt(index), scene?.id ?? null, extra);

    const revealFor = (scene: Scene): { index: number; offset: number } | null => {
      if (!scene.evidenceRefs.length) return null;
      const index = Math.max(scene.paragraphStartIdx, ...scene.evidenceRefs.map(ref => idToIndex(ref.paragraphId)));
      if (index >= scene.paragraphEndIdx) return null;
      const paragraph = paragraphAt(index);
      const unit = unitsAt(index).find(item => sceneEvidenceRevealed(project, scene, paragraph.start + item.end));
      return unit ? { index, offset: paragraph.start + unit.start } : null;
    };

    for (const scene of project.scenes) {
      const kind = scene.type === 'background' ? 'background' : 'cg';
      const reveal = revealFor(scene);
      const paragraph = paragraphAt(reveal?.index ?? scene.paragraphStartIdx);
      const { failure } = pickSceneAsset(project, scene, kind);
      if (failure) addIssue(failure.code, scene.id, paragraph.id, failure.message);
      if (!reveal) addIssue(kind + '_evidence_missing', scene.id, paragraph.id,
        '场景缺少可确认的原文画面依据。');
    }
    const state: {
      background: { assetId: string; placeholder: boolean; fallbackLabel: string | null; weather: 'snow' | 'rain' | null;
        frame: RenpySceneChangeEvent['shotFrame'] } | null;
      cg: { assetId: string; mode: RenpyCgPresentation; scene: Scene; camera: ReturnType<typeof cameraFor> } | null;
    } = { background: null, cg: null };
    type Foreground = { characterId: string; assetId: string; expression: RenpyPortraitExpression };
    type Standing = Foreground & { lastLine: number; position: RenpyCharacterPosition; listening: boolean; trio: boolean };
    let stage: Standing[] = [];
    let ordinal = -1;
    let lastChapter = '';
    let lastFrame: RenpySceneChangeEvent['shotFrame'];
    let location: string | null = null;
    const fallbacks = new Map<AtmospherePresentation, RenpyAssetRecord | null>();

    for (let index = 0; index < paragraphCount; index++) {
      const paragraph = paragraphByIndex[index];
      const chapterId = chapterAt(index);
      for (const { item, start, end } of unitsAt(index)) {
        const offset = paragraph.start + start;
        let safeOffset = paragraph.start;
        for (const cut of sourceEndsAt(index)) {
          if (cut > start) break;
          safeOffset = paragraph.start + cut;
        }
        const direction = resolveVisualPresentation(project, index, safeOffset,{start:offset,end:paragraph.start+end});
        const presentation = direction.background;
        const { scope, atmosphere, intentionalBlank } = presentation;
        const scene = scope.scene;
        const sameLocation = location !== null && location === direction.displayKey && !intentionalBlank;
        location = intentionalBlank ? null : direction.displayKey;
        let backdrop: RenpyAssetRecord | null = null;
        for (const candidate of presentation.candidates) {
          const originalIndex = candidate.scene.paragraphStartIdx;
          backdrop = addAsset({
            kind: 'background', role: 'background', sourceId: candidate.scene.id,
            chapterId: chapterAt(originalIndex), paragraphId: paragraphAt(originalIndex).id,
            dataUrl: candidate.asset.dataUrl, cutout: false
          });
          if (backdrop) break;
        }
        if (!backdrop && !fallbacks.has(atmosphere)) {
          fallbacks.set(atmosphere, addAsset({
            kind: 'background', role: 'background', sourceId: `atmosphere:${atmosphere}`,
            chapterId, paragraphId: paragraph.id, dataUrl: atmosphereImages[atmosphere], cutout: false
          }));
        }
        const asset = backdrop ?? fallbacks.get(atmosphere);
        const weather = backdrop ? presentation.weatherOverlay : atmosphere === 'snow' || atmosphere === 'rain' ? atmosphere : null;
        const placeholder = !backdrop && !intentionalBlank;
        const fallbackLabel = placeholder ? presentation.fallbackLabel : null;
        if (asset && (state.background?.assetId !== asset.id || state.background?.placeholder !== placeholder ||
            state.background?.weather !== weather || state.background?.frame !== direction.insertFrame ||
            state.background?.fallbackLabel !== fallbackLabel)) {
          const key = backdrop ? `scene:${direction.displayKey ?? 'unknown'}` :
            atmosphere === 'neutral' ? 'neutral:unknown' : `atmosphere:${atmosphere}`;
          pushEvent(index, 1, {
            ...eventAt('scene_change', index, offset, scene, asset.id), type: 'scene_change', technical: true,
            assetId: asset.id, backgroundKey: key, placeholder, weatherOverlay: weather,
            ...(fallbackLabel ? { fallbackLabel } : {}),
            shotFrame: direction.insertFrame, keepBackdropFile: state.background?.assetId === asset.id,
            ...(backdrop ? {} : { atmosphere })
          });
          if ((!sameLocation || state.background?.placeholder) && backdrop && state.background?.assetId !== asset.id) {
            pushEvent(index, 2, {
              ...eventAt('transition', index, offset, scene, asset.id), type: 'transition', technical: true,
              kind: 'dissolve', durationMs: 250
            });
          }
          state.background = { assetId: asset.id, placeholder, fallbackLabel, weather, frame: direction.insertFrame };
        }

        let nextCg: typeof state.cg = null;
        for (const candidate of direction.cg) {
          const cgAsset = addAsset({ kind: 'cg', role: 'cg', sourceId: candidate.scene.id,
            chapterId, paragraphId: paragraph.id, dataUrl: candidate.asset.dataUrl, cutout: false });
          if (cgAsset) {
            nextCg = { assetId: cgAsset.id, mode: candidate.scene.cgPresentation ?? 'full', scene: candidate.scene,
              camera: cameraFor(candidate.scene, candidate.asset) };
            break;
          }
        }
        if (state.cg?.assetId !== nextCg?.assetId || state.cg?.mode !== nextCg?.mode) {
          if (state.cg) pushEvent(index, 0, {
            ...eventAt('cg_hide', index, offset, state.cg.scene, state.cg.assetId), type: 'cg_hide',
            technical: true, assetId: state.cg.assetId
          });
          if (nextCg) pushEvent(index, 3, {
            ...eventAt('cg_show', index, offset, nextCg.scene, nextCg.assetId), type: 'cg_show',
            technical: true, assetId: nextCg.assetId, presentation: nextCg.mode,
            camera: nextCg.camera, beat: performanceBeat(nextCg.scene)
          });
          state.cg = nextCg;
        }

        const character = item.segment.type === 'dialogue' ? item.character : null;
        let selected: Foreground | null = null;
        if (character && !intentionalBlank) {
          const record = addCharacter(character, item.speakerName);
          if (portraitRevealed(project, character, safeOffset)) {
            const { pick, failure } = pickPortrait(project, character,
              presentationEmotionAssetKey(item.segment.emotion));
            if (pick) {
              const dataUrl = pick.cutout ? pick.asset.cutout!.dataUrl : pick.asset.dataUrl;
              const asset = addAsset({
                kind: 'portrait', role: 'portrait', sourceId: character.id, chapterId, paragraphId: paragraph.id,
                characterId: record.id, expression: pick.expression, dataUrl, cutout: pick.cutout
              });
              if (asset) selected = { characterId: record.id, assetId: asset.id, expression: pick.expression };
            } else if (failure) {
              addIssue(failure.code, character.id, paragraph.id, failure.message);
            }
          } else {
            addIssue('portrait_future_evidence', character.id, paragraph.id, '立绘所依据的外貌尚未在原文中出现。');
          }
        }
        // Retain only recently seen, revealed speakers within one continuous shot.
        const continuous = sameLocation && !!scene && chapterId === lastChapter &&
          lastFrame === direction.insertFrame && !nextCg && !intentionalBlank;
        lastChapter = chapterId;
        lastFrame = direction.insertFrame;
        ordinal++;
        const cast = castForBeat<Foreground & { lastLine: number }>(stage, {
          ordinal, continuous, narration: item.segment.type === 'dialogue' ? null : item.text
        }, selected && !nextCg ? { ...selected, lastLine: ordinal } : undefined);
        const available: RenpyCharacterPosition[] = ['left', 'right', 'center'];
        const retained = cast.map(actor => {
          const old = continuous && stage.find(a => a.characterId === actor.characterId);
          if (!old || (old.position === 'center' && cast.length < 3)) return null;
          available.splice(available.indexOf(old.position), 1);
          return old.position;
        });
        const next: Standing[] = cast.map((actor, i) => ({
          ...actor, listening: selected ? actor.characterId !== selected.characterId : true,
          position: retained[i] ?? available.shift()!, trio: cast.length === 3
        }));
        for (const actor of stage) {
          if (!next.some(a => a.characterId === actor.characterId)) pushEvent(index, 4, {
            ...eventAt('character_hide', index, offset, scene, actor.characterId), type: 'character_hide',
            characterId: actor.characterId
          });
        }
        for (const actor of next) {
          const old = stage.find(a => a.characterId === actor.characterId);
          const changed = !old || old.position !== actor.position || old.trio !== actor.trio || old.listening !== actor.listening;
          if (!changed && old.assetId === actor.assetId && old.expression === actor.expression) continue;
          const type = changed ? 'character_show' : 'expression_change';
          const base = { ...eventAt(type, index, offset, scene, actor.characterId), ...actor };
          pushEvent(index, 4.5, { ...base, type });
        }
        stage = next;
      }
      pushSayEvents(index);
    }
    if (state.cg) {
      const index = paragraphCount - 1;
      pushEvent(index, 6, {
        ...eventAt('cg_hide', index, paragraphByIndex[index].end, state.cg.scene, state.cg.assetId),
        type: 'cg_hide', technical: true, assetId: state.cg.assetId
      });
    }
  } else {
    // Text mode keeps every source paragraph and safe source attribution.
    // Visual/audio assets are deliberately skipped, so no missing-art issues
    // are produced, and the live reader's whole-paragraph contract is intact.
    for (let index = 0; index < paragraphCount; index++) {
      for (const item of preparedAt(index)) {
        if (item.character) addCharacter(item.character, item.speakerName);
      }
      pushSayEvents(index);
    }
  }

  if (suppressedIssues > 0) {
    issues.push({
      code: 'issue_report_truncated',
      resourceId: '',
      paragraphId: '',
      message: `另有 ${suppressedIssues} 个问题未显示（报告上限 ${RENPY_ISSUE_REPORT_LIMIT}）。`
    });
  }

  allEvents.sort((left, right) =>
    left.paragraphIdx - right.paragraphIdx ||
    left.event.sourceStart - right.event.sourceStart ||
    left.priority - right.priority ||
    left.event.id.localeCompare(right.event.id)
  );

  const assetList = [...assets.values()].sort((left, right) => left.id.localeCompare(right.id));
  const characterList = [...characters.values()].sort((left, right) => left.id.localeCompare(right.id));
  const eventList = allEvents.map(item => item.event);

  const manifestChapters: RenpyManifestChapter[] = chapterRecords.map(chapter => ({
    ...chapter,
    label: `inkscene_chapter_${chapter.key}`
  }));

  const manifestEvents: RenpyManifestEvent[] = eventList.map((event, sequence) => ({
    sequence,
    id: event.id,
    type: event.type,
    chapterId: event.chapterId,
    paragraphId: event.paragraphId,
    sceneId: event.sceneId,
    sourceStart: event.sourceStart,
    sourceEnd: event.sourceEnd,
    technical: event.technical,
    label: event.type === 'narration' || event.type === 'dialogue' ? `inkscene_seg_${event.id}` : null,
    assetIds: eventAssetIds(event),
    ...eventPresentationFields(event)
  }));

  const sourceManifest: RenpySourceManifest = {
    schemaVersion: 1,
    generator: '2VN',
    projectId: project.id,
    title: project.novel.title,
    mode,
    sourceSha256,
    originalSource: {
      encoding: project.novel.encoding,
      path: 'source.txt',
      byteLength: Buffer.byteLength(fullText, 'utf8'),
      paragraphCount,
      fullTextSha256: sourceSha256
    },
    paragraphs: paragraphRecords.map(paragraph => ({
      id: paragraph.id,
      chapterId: paragraph.chapterId,
      start: paragraph.start,
      end: paragraph.end,
      sha256: renpySha256(paragraph.text)
    })),
    chapters: manifestChapters,
    characters: characterList,
    scenes: sceneRecords,
    assets: assetList.map(({ dataUrl: _dataUrl, ...asset }) => asset),
    events: manifestEvents,
    issues
  };

  return {
    mode,
    projectId: project.id,
    title: project.novel.title,
    sourceSha256,
    sourceEncoding: project.novel.encoding,
    fullText,
    paragraphCount,
    paragraphs: paragraphRecords,
    chapters: chapterRecords,
    scenes: sceneRecords,
    characters: characterList,
    assets: assetList,
    events: eventList,
    issues,
    manifest: sourceManifest
  };
}

function eventAssetIds(event: RenpyEvent): string[] {
  switch (event.type) {
    case 'scene_change':
      return event.assetId ? [event.assetId] : [];
    case 'character_show':
    case 'expression_change':
    case 'cg_show':
    case 'cg_hide':
      return [event.assetId];
    default:
      return [];
  }
}
