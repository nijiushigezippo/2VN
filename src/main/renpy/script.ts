import { CameraSchema } from '../../shared/schema';
import type {
  RenpyAssetRecord,
  RenpyChapterRecord,
  RenpyCharacterPosition,
  RenpyEvent,
  RenpyManifestEvent,
  RenpyPortraitExpression,
  RenpySourceManifest,
  RenpyStory
} from './story';
import {
  RENPY_DEFAULT_TEXT_SIZE,
  RENPY_SCREEN_HEIGHT,
  RENPY_SCREEN_WIDTH,
  decodeRenpyImage,
  renpySha256
} from './story';
import { CHARACTER_PORTRAIT_EXPRESSIONS } from '../../shared/constants';
import { atmosphereImages, weatherOverlays } from '../../atmosphere/media';

/**
 * Ren'Py file renderer.
 *
 * Only the validated story projection is consumed. Every text byte comes from
 * the original source slice; every identifier and asset path is a stable
 * hashed ASCII value. Unknown or malformed events are rejected before any
 * output Map is produced.
 *
 * Text escaping follows the documented Ren'Py text rules
 * (https://www.renpy.org/doc/html/text.html): backslash, double quote,
 * `{`→`{{`, `[`→`[[`, ruby brackets `〖`/`〗`, `%`→`%%`, `\n`, and escaping
 * leading/repeated spaces with `\ `.
 */

const EXPRESSION_SET = new Set<string>(['normal', ...CHARACTER_PORTRAIT_EXPRESSIONS]);
const CG_PRESENTATIONS = new Set(['full', 'overlay', 'closeup']);
const NARRATION_KINDS = new Set(['narration', 'inner_monologue']);
const UNSAFE_IDENTIFIER = /^[a-z][a-z0-9_]*$/;
const PARAGRAPH_ID = /^p-\d+$/;
const STABLE_ID = /^(?:a|c|ev|ch)_[0-9a-f]{16}$/;
const AUDIO_RESOURCE = /^audio\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:ogg|opus|mp3|wav)$/i;

interface Segment {
  label: string;
  events: RenpyEvent[];
}

interface RenderChapter extends RenpyChapterRecord {
  label: string;
  segments: Segment[];
  nextLabel: string;
}

interface RenderContext {
  chapters: RenderChapter[];
  labelByEvent: Map<string, string>;
  portraitBindings: Map<string, { characterId: string; expression: RenpyPortraitExpression; asset: RenpyAssetRecord }>;
}

function pythonStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Quote a native Ren'Py say string. Its lexer interprets the escapes directly. */
export function renpyTextLiteral(value: string): string {
  let escaped = '';
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === '\\') { escaped += '\\\\'; continue; }
    if (char === '"') { escaped += '\\"'; continue; }
    if (char === '{') { escaped += '{{'; continue; }
    if (char === '[') { escaped += '[['; continue; }
    if (char === '%') { escaped += '%%'; continue; }
    if (char === '〖') { escaped += '〖〖'; continue; }
    if (char === '\r') { if (value[index + 1] !== '\n') escaped += '\\n'; continue; }
    if (char === '\n') { escaped += '\\n'; continue; }
    if (char === '\t') { escaped += '\\u0009'; continue; }
    if (char === '\u2028' || char === '\u2029') { escaped += `\\u${char.charCodeAt(0).toString(16)}`; continue; }
    if (char === ' ') {
      const previous = index > 0 ? value[index - 1] : '';
      const next = index + 1 < value.length ? value[index + 1] : '';
      const leading = index === 0 || previous === '\n' || previous === '\r' || previous === '\t';
      const repeated = previous === ' ' || next === ' ';
      escaped += leading || repeated ? '\\ ' : ' ';
      continue;
    }
    escaped += char;
  }
  return `"${escaped}"`;
}

function requireSafeIdentifier(value: string, label: string): void {
  if (!UNSAFE_IDENTIFIER.test(value)) throw new Error(`${label}不是安全的 ASCII 标识符。`);
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
}

function seconds(milliseconds: number): string {
  return clampNumber(milliseconds, 0, 5000) / 1000 === 0
    ? '0.0'
    : (clampNumber(milliseconds, 0, 5000) / 1000).toFixed(2).replace(/0$/, '');
}

function presentationManifestFields(event: RenpyEvent): Partial<RenpyManifestEvent> {
  switch (event.type) {
    case 'narration':
      return {
        segmentKind: event.kind === 'inner_monologue' ? 'inner_monologue' : 'narration',
        ...(event.speakerName ? { speakerName: event.speakerName } : {})
      };
    case 'dialogue':
      return {
        segmentKind: 'dialogue',
        speakerName: event.speakerName ?? null,
        expression: event.expression
      };
    case 'scene_change':
      return { backgroundKey: event.backgroundKey ?? null, placeholder: event.placeholder === true,
        atmosphere: event.atmosphere, weatherOverlay: event.weatherOverlay };
    case 'cg_show':
      return event.presentation ? { cgPresentation: event.presentation } : {};
    default:
      return {};
  }
}

function eventAssetIds(event: RenpyEvent): string[] {
  switch (event.type) {
    case 'scene_change':
      return [event.assetId];
    case 'character_show':
    case 'expression_change':
    case 'cg_show':
    case 'cg_hide':
      return [event.assetId];
    case 'bgm_play':
    case 'sfx_play':
      return [event.resourceId];
    default:
      return [];
  }
}

function validateAudioResource(story: RenpyStory, resourceId: string): void {
  if (typeof resourceId !== 'string' || resourceId.length > 128 || !AUDIO_RESOURCE.test(resourceId)) {
    throw new Error('音频资源路径必须是安全的相对文件名（ogg/opus/mp3/wav）。');
  }
  const asset = story.audioFiles?.get(resourceId);
  if (!Buffer.isBuffer(asset) || asset.length < 12 || asset.length > 32 * 1024 * 1024) {
    throw new Error(`音频资源 ${resourceId} 缺失或超出大小限制。`);
  }
  const extension = resourceId.split('.').at(-1)?.toLowerCase();
  const header = asset.toString('ascii', 0, 4);
  const valid = extension === 'wav' ? header === 'RIFF' && asset.toString('ascii', 8, 12) === 'WAVE'
    : extension === 'mp3' ? header.startsWith('ID3') || (asset[0] === 0xff && (asset[1] & 0xe0) === 0xe0)
    : header === 'OggS';
  if (!valid) throw new Error(`音频资源 ${resourceId} 的文件头与扩展名不一致。`);
}

function validateStory(story: RenpyStory): RenderContext {
  if (!story || typeof story !== 'object') throw new Error('Ren\'Py story 无效。');
  if (story.mode !== 'visual' && story.mode !== 'text') throw new Error('未知的 Ren\'Py 导出模式。');
  if (typeof story.fullText !== 'string') throw new Error('Ren\'Py story 缺少原始全文。');
  if (story.sourceSha256 !== renpySha256(story.fullText)) {
    throw new Error('原始全文校验失败：sourceSha256 与 fullText 不一致。');
  }
  if (!Number.isInteger(story.paragraphCount) || story.paragraphCount !== story.paragraphs.length) {
    throw new Error('段落计数与段落记录不一致。');
  }
  if (story.issues.length && story.issues.length > 100 && story.issues[100]?.code !== 'issue_report_truncated') {
    throw new Error('问题报告超出上限。');
  }

  const paragraphById = new Map<string, { start: number; end: number; chapterId: string; index: number }>();
  let previousEnd = -1;
  story.paragraphs.forEach((paragraph, index) => {
    if (!PARAGRAPH_ID.test(paragraph.id)) throw new Error(`段落标识无效：${paragraph.id}`);
    if (paragraphById.has(paragraph.id)) throw new Error(`重复段落标识：${paragraph.id}`);
    if (!Number.isInteger(paragraph.start) || !Number.isInteger(paragraph.end) ||
        paragraph.start < 0 || paragraph.end < paragraph.start || paragraph.end > story.fullText.length) {
      throw new Error(`段落 ${paragraph.id} 的原文范围无效。`);
    }
    if (paragraph.start < previousEnd) throw new Error(`段落 ${paragraph.id} 与原文章节顺序重叠。`);
    if (story.fullText.slice(paragraph.start, paragraph.end) !== paragraph.text) {
      throw new Error(`段落 ${paragraph.id} 文本与原始全文不一致。`);
    }
    previousEnd = paragraph.end;
    paragraphById.set(paragraph.id, {
      start: paragraph.start,
      end: paragraph.end,
      chapterId: paragraph.chapterId,
      index
    });
  });

  if (!story.chapters.length && story.paragraphCount > 0) throw new Error('原文有段落但缺少章节。');
  const chapterById = new Map<string, RenpyChapterRecord>();
  let expectedStart = 0;
  story.chapters.forEach((chapter, index) => {
    if (!STABLE_ID.test(chapter.key)) throw new Error(`章节 ${chapter.id} 的导出键无效。`);
    if (chapterById.has(chapter.id)) throw new Error(`重复章节标识：${chapter.id}`);
    if (!Number.isInteger(chapter.paragraphStartIdx) || !Number.isInteger(chapter.paragraphEndIdx) ||
        chapter.paragraphStartIdx !== expectedStart ||
        chapter.paragraphEndIdx <= chapter.paragraphStartIdx ||
        chapter.paragraphEndIdx > story.paragraphCount) {
      throw new Error(`章节 ${chapter.id} 的范围无效或与其他章节不连续。`);
    }
    if (chapter.paragraphEndIdx === story.paragraphCount && index !== story.chapters.length - 1) {
      throw new Error('章节在原文结束前提前结束。');
    }
    if (index === story.chapters.length - 1 && chapter.paragraphEndIdx !== story.paragraphCount) {
      throw new Error('章节未覆盖全部原文段落。');
    }
    expectedStart = chapter.paragraphEndIdx;
    chapterById.set(chapter.id, chapter);
  });
  for (const paragraph of story.paragraphs) {
    const chapter = chapterById.get(paragraph.chapterId);
    const entry = paragraphById.get(paragraph.id)!;
    if (!chapter || entry.index < chapter.paragraphStartIdx || entry.index >= chapter.paragraphEndIdx) {
      throw new Error(`段落 ${paragraph.id} 与所属章节范围不一致。`);
    }
  }

  const sceneIds = new Set<string>();
  for (const scene of story.scenes) {
    if (sceneIds.has(scene.id)) throw new Error(`重复场景标识：${scene.id}`);
    if (scene.type !== 'background' && scene.type !== 'illustration') throw new Error(`场景 ${scene.id} 类型无效。`);
    if (!Number.isInteger(scene.paragraphStartIdx) || !Number.isInteger(scene.paragraphEndIdx) ||
        scene.paragraphStartIdx < 0 || scene.paragraphEndIdx <= scene.paragraphStartIdx ||
        scene.paragraphEndIdx > story.paragraphCount) {
      throw new Error(`场景 ${scene.id} 的段落范围无效。`);
    }
    sceneIds.add(scene.id);
  }

  const characterById = new Map<string, { sourceId: string; name: string }>();
  for (const character of story.characters) {
    if (!STABLE_ID.test(character.id)) throw new Error(`角色导出标识无效：${character.id}`);
    if (characterById.has(character.id)) throw new Error(`重复角色导出标识：${character.id}`);
    if (!character.sourceId) throw new Error(`角色 ${character.id} 缺少来源标识。`);
    characterById.set(character.id, { sourceId: character.sourceId, name: character.name });
  }

  const assetById = new Map<string, RenpyAssetRecord>();
  const assetFileNames = new Set<string>();
  const dedupeKeys = new Set<string>();
  for (const asset of story.assets) {
    if (!STABLE_ID.test(asset.id)) throw new Error(`素材导出标识无效：${asset.id}`);
    if (assetById.has(asset.id)) throw new Error(`重复素材导出标识：${asset.id}`);
    if (!/^images\/(?:characters|backgrounds|cg)\/[a-z][a-z0-9_]*\.(?:png|jpg|webp)$/.test(asset.fileName)) {
      throw new Error(`素材 ${asset.id} 的文件名不安全。`);
    }
    if (assetFileNames.has(asset.fileName)) throw new Error(`重复素材文件名：${asset.fileName}`);
    const decoded = decodeRenpyImage(asset.dataUrl);
    if (!decoded) throw new Error(`素材 ${asset.id} 不是有效的 PNG/JPEG/WebP。`);
    if (decoded.sha256 !== asset.sha256 || decoded.byteLength !== asset.byteLength || decoded.mime !== asset.mime) {
      throw new Error(`素材 ${asset.id} 的图片字节与记录不一致。`);
    }
    const extension = asset.mime === 'image/png' ? 'png' : asset.mime === 'image/jpeg' ? 'jpg' : 'webp';
    if (!asset.fileName.endsWith(`.${extension}`)) throw new Error(`素材 ${asset.id} 的文件扩展名与 MIME 不一致。`);
    const dedupe = `${asset.kind}|${asset.sha256}`;
    if (dedupeKeys.has(dedupe)) throw new Error(`素材 ${asset.id} 未按内容去重。`);
    dedupeKeys.add(dedupe);
    for (const ref of asset.sourceRefs) {
      if (!chapterById.has(ref.chapterId)) throw new Error(`素材 ${asset.id} 引用未知章节。`);
      const paragraph = paragraphById.get(ref.paragraphId);
      if (!paragraph) throw new Error(`素材 ${asset.id} 引用未知段落。`);
      if (ref.role === 'portrait' && (!ref.characterId || !characterById.has(ref.characterId))) {
        throw new Error(`素材 ${asset.id} 的立绘来源无效。`);
      }
    }
    assetById.set(asset.id, asset);
    assetFileNames.add(asset.fileName);
  }

  const eventIds = new Set<string>();
  const coveredThrough = new Map<string, number>();
  let previousParagraphIndex = -1;
  if (story.mode === 'text' && story.assets.length > 0) {
    throw new Error('纯文本模式不得包含图片素材或视觉/音频事件。');
  }

  for (const event of story.events) {
    // Unknown event types must fail before any output is produced.
    if (![
      'narration', 'dialogue', 'scene_change', 'character_show', 'character_hide',
      'expression_change', 'cg_show', 'cg_hide', 'bgm_play', 'bgm_stop', 'sfx_play', 'transition'
    ].includes(event.type)) {
      throw new Error(`未知的 Ren'Py 事件类型：${String((event as { type?: unknown }).type)}`);
    }
    if (story.mode === 'text' && event.type !== 'narration' && event.type !== 'dialogue') {
      throw new Error('纯文本模式不得包含视觉或音频事件。');
    }
    if (!STABLE_ID.test(event.id)) throw new Error(`事件标识无效：${event.id}`);
    if (eventIds.has(event.id)) throw new Error(`重复事件标识：${event.id}`);
    eventIds.add(event.id);
    const paragraph = paragraphById.get(event.paragraphId);
    if (!paragraph) throw new Error(`事件 ${event.id} 引用未知段落。`);
    if (paragraph.index < previousParagraphIndex) throw new Error(`事件 ${event.id} 的原文顺序无效。`);
    previousParagraphIndex = paragraph.index;
    if (event.chapterId !== paragraph.chapterId) throw new Error(`事件 ${event.id} 的章节与段落不一致。`);
    if (!Number.isInteger(event.sourceStart) || !Number.isInteger(event.sourceEnd) ||
        event.sourceStart < paragraph.start || event.sourceEnd > paragraph.end ||
        event.sourceStart > event.sourceEnd) {
      throw new Error(`事件 ${event.id} 的原文范围无效。`);
    }
    if (event.sceneId !== null && !sceneIds.has(event.sceneId)) {
      throw new Error(`事件 ${event.id} 引用未知场景。`);
    }

    if (event.type === 'narration' || event.type === 'dialogue') {
      const expectedStart = coveredThrough.get(event.paragraphId) ?? paragraph.start;
      if (event.sourceStart !== expectedStart) throw new Error(`段落 ${event.paragraphId} 的正文存在遗漏、重复或顺序变化。`);
      coveredThrough.set(event.paragraphId, event.sourceEnd);
    }

    switch (event.type) {
      case 'narration':
        if (typeof event.text !== 'string' || event.text !== story.fullText.slice(event.sourceStart, event.sourceEnd) ||
            event.text.length === 0) {
          throw new Error(`旁白事件 ${event.id} 的文本不是原始原文切片。`);
        }
        if (event.kind !== undefined && !NARRATION_KINDS.has(event.kind)) {
          throw new Error(`旁白事件 ${event.id} 的演出类型无效。`);
        }
        if (event.speakerName !== undefined && event.speakerName !== null &&
            (typeof event.speakerName !== 'string' || event.speakerName.length > 120)) {
          throw new Error(`旁白事件 ${event.id} 的说话人标注无效。`);
        }
        break;
      case 'dialogue':
        if (typeof event.text !== 'string' || event.text !== story.fullText.slice(event.sourceStart, event.sourceEnd) ||
            event.text.length === 0) {
          throw new Error(`对白事件 ${event.id} 的文本不是原始原文切片。`);
        }
        if (!characterById.has(event.characterId)) throw new Error(`对白事件 ${event.id} 引用未知角色。`);
        if (!EXPRESSION_SET.has(event.expression)) throw new Error(`对白事件 ${event.id} 的表情无效。`);
        if (event.unknown !== undefined && typeof event.unknown !== 'boolean') {
          throw new Error(`对白事件 ${event.id} 的未知说话人标记无效。`);
        }
        if (event.speakerName !== undefined && event.speakerName !== null &&
            (typeof event.speakerName !== 'string' || event.speakerName.length > 120)) {
          throw new Error(`对白事件 ${event.id} 的说话人名称无效。`);
        }
        break;
      case 'scene_change':
        if (typeof event.assetId !== 'string' || !event.assetId ||
            assetById.get(event.assetId)?.kind !== 'background') {
          throw new Error(`场景切换事件 ${event.id} 必须引用背景素材，禁止裸 scene。`);
        }
        if (event.shotFrame != null && !['reported', 'flashback', 'dream'].includes(event.shotFrame)) {
          throw new Error(`场景切换事件 ${event.id} 的叙事层级无效。`);
        }
        if (event.backgroundKey !== undefined && event.backgroundKey !== null &&
            (typeof event.backgroundKey !== 'string' || event.backgroundKey.length > 240)) {
          throw new Error(`场景切换事件 ${event.id} 的背景键无效。`);
        }
        if (event.placeholder !== undefined && typeof event.placeholder !== 'boolean') {
          throw new Error(`场景切换事件 ${event.id} 的占位标记无效。`);
        }
        if (event.atmosphere !== undefined && !Object.hasOwn(atmosphereImages, event.atmosphere)) {
          throw new Error(`场景切换事件 ${event.id} 的氛围类型无效。`);
        }
        if (event.weatherOverlay != null && !Object.hasOwn(weatherOverlays, event.weatherOverlay)) {
          throw new Error(`场景切换事件 ${event.id} 的天气类型无效。`);
        }
        break;
      case 'character_show':
        if (!characterById.has(event.characterId)) throw new Error(`立绘出场事件 ${event.id} 引用未知角色。`);
        if (!EXPRESSION_SET.has(event.expression)) throw new Error(`立绘出场事件 ${event.id} 的表情无效。`);
        if (!['left', 'center', 'right'].includes(event.position)) throw new Error(`立绘出场事件 ${event.id} 的位置无效。`);
        requirePortraitBinding(assetById, event, event.characterId, event.expression);
        break;
      case 'character_hide':
        if (!characterById.has(event.characterId)) throw new Error(`立绘退场事件 ${event.id} 引用未知角色。`);
        break;
      case 'expression_change':
        if (!characterById.has(event.characterId)) throw new Error(`表情切换事件 ${event.id} 引用未知角色。`);
        if (!EXPRESSION_SET.has(event.expression)) throw new Error(`表情切换事件 ${event.id} 的表情无效。`);
        requirePortraitBinding(assetById, event, event.characterId, event.expression);
        break;
      case 'cg_show':
        if (assetById.get(event.assetId)?.kind !== 'cg') {
          throw new Error(`CG 事件 ${event.id} 引用非 CG 素材。`);
        }
        if (event.presentation !== undefined && !CG_PRESENTATIONS.has(event.presentation)) {
          throw new Error(`CG 事件 ${event.id} 的呈现方式无效。`);
        }
        break;
      case 'cg_hide':
        if (assetById.get(event.assetId)?.kind !== 'cg') {
          throw new Error(`CG 事件 ${event.id} 引用非 CG 素材。`);
        }
        break;
      case 'bgm_play':
        validateAudioResource(story, event.resourceId);
        if (event.fadeInMs !== undefined) clampNumber(event.fadeInMs, 0, 10000);
        break;
      case 'bgm_stop':
        if (event.fadeOutMs !== undefined) clampNumber(event.fadeOutMs, 0, 10000);
        break;
      case 'sfx_play':
        validateAudioResource(story, event.resourceId);
        if (event.volume !== undefined) clampNumber(event.volume, 0, 1);
        break;
      case 'transition':
        if (event.kind !== 'fade' && event.kind !== 'dissolve') throw new Error(`过渡事件 ${event.id} 的类型无效。`);
        if (typeof event.durationMs !== 'number' || !Number.isFinite(event.durationMs)) {
          throw new Error(`过渡事件 ${event.id} 的时长无效。`);
        }
        break;
      default: {
        const exhaustive: never = event;
        throw new Error(`未知的 Ren'Py 事件类型：${String(exhaustive)}`);
      }
    }
  }

  for (const paragraph of story.paragraphs) {
    // Whitespace-only legacy paragraphs intentionally emit no say event.
    if (paragraph.text.trim().length === 0) continue;
    if (coveredThrough.get(paragraph.id) !== paragraph.end) throw new Error(`段落 ${paragraph.id} 的正文未完整导出。`);
  }

  const chapters: RenderChapter[] = [];
  const labelByEvent = new Map<string, string>();
  story.chapters.forEach((chapter, chapterIndex) => {
    const events = story.events.filter(event => event.chapterId === chapter.id);
    const segments: Segment[] = [];
    let pending: RenpyEvent[] = [];
    for (const event of events) {
      pending.push(event);
      if (event.type === 'narration' || event.type === 'dialogue') {
        const label = `inkscene_seg_${event.id}`;
        segments.push({ label, events: pending });
        for (const item of pending) labelByEvent.set(item.id, label);
        pending = [];
      }
    }
    if (pending.length) {
      const label = `inkscene_seg_tail_${chapter.key}`;
      segments.push({ label, events: pending });
      for (const item of pending) labelByEvent.set(item.id, label);
    }
    const next = chapterIndex + 1 < story.chapters.length
      ? `inkscene_chapter_${story.chapters[chapterIndex + 1].key}`
      : 'inkscene_finish';
    chapters.push({
      ...chapter,
      label: `inkscene_chapter_${chapter.key}`,
      segments,
      nextLabel: next
    });
  });

  const portraitBindings = new Map<string, { characterId: string; expression: RenpyPortraitExpression; asset: RenpyAssetRecord }>();
  for (const event of story.events) {
    if (event.type !== 'character_show' && event.type !== 'expression_change') continue;
    const key = `${event.characterId}|${event.expression}`;
    const asset = assetById.get(event.assetId)!;
    const existing = portraitBindings.get(key);
    if (existing && existing.asset.id !== asset.id) {
      throw new Error(`同一角色的同一表情绑定了多个素材：${event.characterId}/${event.expression}`);
    }
    portraitBindings.set(key, { characterId: event.characterId, expression: event.expression, asset });
  }

  return { chapters, labelByEvent, portraitBindings };
}

function requirePortraitBinding(
  assetById: Map<string, RenpyAssetRecord>,
  event: { assetId: string; characterId: string; expression: RenpyPortraitExpression; id: string },
  characterId: string,
  expression: RenpyPortraitExpression
): void {
  const asset = assetById.get(event.assetId);
  if (!asset || asset.kind !== 'portrait') throw new Error(`事件 ${event.id} 引用非立绘素材。`);
  const owned = asset.sourceRefs.some(ref =>
    ref.role === 'portrait' && ref.characterId === characterId && ref.expression === expression
  );
  if (!owned) {
    throw new Error(`事件 ${event.id} 的立绘素材不属于该角色/表情。`);
  }
}

function characterVariable(characterId: string): string {
  requireSafeIdentifier(characterId, '角色变量');
  return characterId;
}

function imageName(kind: 'bg' | 'cg' | 'char', id: string, expression?: RenpyPortraitExpression): string {
  if (kind === 'char') {
    requireSafeIdentifier(id, '角色图像');
    if (!expression || !EXPRESSION_SET.has(expression)) throw new Error('角色表情标识无效。');
    return `inkscene_char_${id} ${expression}`;
  }
  requireSafeIdentifier(id, '素材图像');
  return `inkscene_${kind}_${id}`;
}

function renderEvent(event: RenpyEvent, files: Map<string,string>): string {
  switch (event.type) {
    case 'narration':
      return `${event.kind === 'inner_monologue' ? 'inkscene_thought' : 'inkscene_narrator'} ${renpyTextLiteral(event.text)}`;
    case 'dialogue':
      return `${characterVariable(event.characterId)} ${renpyTextLiteral(event.text)}` +
        (event.speakerName ? ` (show_inkscene_name=${pythonStringLiteral(event.speakerName.replace(/[\[{〖]/gu, '$&$&'))})` : '');
    case 'scene_change':
      // Reuse one tag on the dedicated layer so replacing the background does
      // not clear the independent portrait, CG or weather layers.
      return `$ inkscene_background_pending = ${event.placeholder ? 'True' : 'False'}\n` +
        `    $ inkscene_background_label = ${event.fallbackLabel ? pythonStringLiteral(event.fallbackLabel) : 'None'}\n` +
        `    $ inkscene_visual_frame = ${event.shotFrame ? pythonStringLiteral(event.shotFrame) : 'None'}\n` +
        (event.keepBackdropFile ? '' :
          `    $ inkscene_export_art = ${pythonStringLiteral(files.get(event.assetId)!)}\n` +
          `    show ${imageName('bg', event.assetId)} as inkscene_backdrop at inkscene_bg${event.atmosphere === 'neutral' ? ', inkscene_neutral_placeholder' : ''} onlayer inkscene_background\n`) +
        `    if inkscene_weather_active != ${event.weatherOverlay ? pythonStringLiteral(event.weatherOverlay) : 'None'}:\n` +
        (event.weatherOverlay
          ? `        show expression "inkscene_weather_${event.weatherOverlay}.png" as inkscene_weather at inkscene_weather_drift onlayer inkscene_effects\n`
          : `        hide inkscene_weather onlayer inkscene_effects\n`) +
        `        $ inkscene_weather_active = ${event.weatherOverlay ? pythonStringLiteral(event.weatherOverlay) : 'None'}`;
    case 'character_show':
      return `show ${imageName('char', event.characterId, event.expression)} at inkscene_char_${event.position}${event.trio ? '_trio' : ''}${event.listening ? ', inkscene_listener' : ', inkscene_speaking'} onlayer inkscene_characters zorder 1`;
    case 'character_hide':
      return `hide ${imageName('char', event.characterId, 'normal').split(' ')[0]} onlayer inkscene_characters`;
    case 'expression_change':
      return `show ${imageName('char', event.characterId, event.expression)} onlayer inkscene_characters zorder 1`;
    case 'cg_show': {
      const camera = JSON.stringify(CameraSchema.parse(event.camera ?? { focusX: .5, focusY: .5, text: 'bottom' }));
      const path = pythonStringLiteral(files.get(event.assetId)!);
      const beat = pythonStringLiteral(event.beat ?? '');
      return `$ inkscene_stage = (${path}, inkscene_side(${camera}))\n    $ inkscene_tools = False\n` +
        `    show expression inkscene_cinematic_image(${path}, ${camera}, ${beat}) as ${imageName('cg', event.assetId)} onlayer inkscene_cg zorder 10`;
    }
    case 'cg_hide':
      return `$ inkscene_stage = None\n    $ inkscene_tools = False\n    hide ${imageName('cg', event.assetId)} onlayer inkscene_cg`;
    case 'bgm_play': {
      const fade = event.fadeInMs !== undefined && event.fadeInMs > 0
        ? ` fadein ${seconds(event.fadeInMs)}`
        : '';
      return `play music ${pythonStringLiteral(event.resourceId)}${fade}`;
    }
    case 'bgm_stop': {
      const fade = event.fadeOutMs !== undefined && event.fadeOutMs > 0
        ? ` fadeout ${seconds(event.fadeOutMs)}`
        : '';
      return `stop music${fade}`;
    }
    case 'sfx_play': {
      const volume = event.volume !== undefined
        ? ` volume ${clampNumber(event.volume, 0, 1).toFixed(2)}`
        : '';
      return `play sound ${pythonStringLiteral(event.resourceId)}${volume}`;
    }
    case 'transition': {
      const duration = seconds(event.durationMs);
      return event.kind === 'dissolve'
        ? `$ inkscene_layer_mix("inkscene_background", ${duration})`
        : `with Fade(${duration}, 0.0, ${duration})`;
    }
    default: {
      const exhaustive: never = event;
      throw new Error(`未知的 Ren'Py 事件类型：${String(exhaustive)}`);
    }
  }
}

function buildScriptFile(story: RenpyStory, context: RenderContext): string {
  const lines: string[] = [
    '# Generated by 2VN from the validated original source. Do not edit.',
    'init python:',
    '    # Background sits below portraits; CG sits above portraits but below dialogue.',
    '    # The SDK starts with a black image on master, below all 2VN artwork.',
    '    for layer in ("inkscene_background", "inkscene_effects", "inkscene_characters", "inkscene_cg"):',
    '        config.layers.insert(config.layers.index("screens"), layer)',
    '    config.overlay_screens.append("inkscene_pending_background")',
    '    def inkscene_layer_mix(layer, duration):',
    '        mode = persistent.inkscene_motion',
    '        if mode != "off" and not renpy.is_skipping() and not renpy.in_rollback():',
    '            renpy.transition(Dissolve(duration * (1.25 if mode == "full" else 1.0)), layer=layer)',
    '',
    'default inkscene_export_art = None',
    'default inkscene_background_pending = False',
    'default inkscene_background_label = None',
    'default inkscene_visual_frame = None',
    'default inkscene_weather_active = None',
    '',
    `define inkscene_narrator = Character(None, what_size=${RENPY_DEFAULT_TEXT_SIZE}, show_inkscene_kind="narration")`,
    `define inkscene_thought = Character(None, what_size=${RENPY_DEFAULT_TEXT_SIZE}, show_inkscene_kind="inner_monologue", show_inkscene_name="内心")`
  ];

  for (const character of story.characters) {
    const name = character.name.replace(/[\[{〖]/gu, '$&$&');
    const kind = character.unknown ? 'unknown' : 'dialogue';
    lines.push(`define ${characterVariable(character.id)} = Character(${pythonStringLiteral(name)}, what_size=${RENPY_DEFAULT_TEXT_SIZE}, show_inkscene_kind="${kind}")`);
  }

  if (story.mode === 'visual') {
    lines.push(
      '',
      '# Built-in transforms: 1280x720 fit/scale and bottom-aligned portraits.',
      'transform inkscene_weather_drift:',
      `    xysize (${RENPY_SCREEN_WIDTH}, ${RENPY_SCREEN_HEIGHT})`,
      '    fit "cover"',
      '    yoffset -4',
      '    linear 7.0 yoffset 4',
      '    linear 7.0 yoffset -4',
      '    repeat',
      '',
      'transform inkscene_bg:',
      `    xsize ${RENPY_SCREEN_WIDTH}`,
      `    ysize ${RENPY_SCREEN_HEIGHT}`,
      '    fit "cover"',
      '    xalign 0.5',
      '    yalign 0.5',
      '',
      'transform inkscene_neutral_placeholder:',
      '    matrixcolor BrightnessMatrix(0.13)',
      '',
      'transform inkscene_listener:',
      '    matrixcolor BrightnessMatrix(-0.20)',
      'transform inkscene_speaking:',
      '    matrixcolor BrightnessMatrix(0.0)',
      ...(['left', 'right', 'center'] as const).flatMap((slot, i) =>
        ['', '_trio'].flatMap(suffix => [
          'transform inkscene_char_' + slot + suffix + ':',
          '    xpos ' + (suffix ? [0.19, 0.81, 0.5] : [0.26, 0.74, 0.5])[i],
          '    xanchor 0.5',
          '    zoom ' + (suffix ? '0.81' : '1.0'),
          '    yalign 1.0'
        ]))
    );

    const usedAssets = new Map<string, RenpyAssetRecord>();
    for (const event of story.events) {
      if (event.type === 'scene_change' || event.type === 'cg_show' || event.type === 'cg_hide') {
        const asset = story.assets.find(item => item.id === event.assetId);
        if (asset) usedAssets.set(asset.id, asset);
      }
    }
    const assetDefinitions: string[] = [];
    for (const asset of [...usedAssets.values()].sort((left, right) => left.id.localeCompare(right.id))) {
      if (asset.kind === 'background') assetDefinitions.push(`image ${imageName('bg', asset.id)} = ${pythonStringLiteral(asset.fileName)}`);
      else if (asset.kind === 'cg') assetDefinitions.push(`image ${imageName('cg', asset.id)} = ${pythonStringLiteral(asset.fileName)}`);
    }
    for (const binding of [...context.portraitBindings.values()].sort((left, right) =>
      left.characterId.localeCompare(right.characterId) || left.expression.localeCompare(right.expression)
    )) {
      assetDefinitions.push(`image ${imageName('char', binding.characterId, binding.expression)} = DynamicDisplayable(inkscene_portrait_frame, ${pythonStringLiteral(binding.asset.fileName)})`);
    }
    if (assetDefinitions.length) lines.push('', ...assetDefinitions);
  }

  lines.push(
    '',
    'label start:',
    `    jump ${context.chapters.length ? context.chapters[0].label : 'inkscene_finish'}`,
    '',
    'label inkscene_finish:',
    '    return'
  );
  return `${lines.join('\n')}\n`;
}

function buildChapterFile(chapter: RenderChapter, files: Map<string,string>): string {
  const lines: string[] = [
    `label ${chapter.label}:`,
    `    jump ${chapter.segments.length ? chapter.segments[0].label : chapter.nextLabel}`
  ];
  chapter.segments.forEach((segment, index) => {
    const next = index + 1 < chapter.segments.length ? chapter.segments[index + 1].label : chapter.nextLabel;
    lines.push('', `label ${segment.label}:`);
    for (const event of segment.events) {
      const heading = !index && event.type === 'narration' && event.kind !== 'inner_monologue'
        && event.text.trim() === chapter.title.trim();
      lines.push(`    ${renderEvent(event, files)}${heading ? ' (show_inkscene_kind="chapter")' : ''}`);
      if (event.type === 'character_show' || event.type === 'character_hide' || event.type === 'expression_change')
        lines.push('    $ inkscene_layer_mix("inkscene_characters", 0.27)');
      if (event.type === 'cg_show')
        lines.push(`    $ inkscene_layer_mix("inkscene_cg", inkscene_cine_time(${pythonStringLiteral(event.beat ?? '')}))`);
      if (event.type === 'cg_hide') lines.push('    $ inkscene_layer_mix("inkscene_cg", 0.22)');
      if (event.type === 'scene_change' && !event.keepBackdropFile)
        lines.push('    $ inkscene_layer_mix("inkscene_background", 0.40)');
    }
    lines.push(`    jump ${next}`);
  });
  return `${lines.join('\n')}\n`;
}

function buildManifest(story: RenpyStory, context: RenderContext): RenpySourceManifest {
  const events: RenpyManifestEvent[] = story.events.map((event, sequence) => ({
    sequence,
    id: event.id,
    type: event.type,
    chapterId: event.chapterId,
    paragraphId: event.paragraphId,
    sceneId: event.sceneId,
    sourceStart: event.sourceStart,
    sourceEnd: event.sourceEnd,
    technical: event.technical,
    label: context.labelByEvent.get(event.id) ?? null,
    assetIds: eventAssetIds(event),
    ...presentationManifestFields(event)
  }));
  const audioIds = new Set(story.events.flatMap(event =>
    event.type === 'bgm_play' || event.type === 'sfx_play' ? [event.resourceId] : []
  ));

  return {
    schemaVersion: 1,
    generator: '2VN',
    projectId: story.projectId,
    title: story.title,
    mode: story.mode,
    sourceSha256: story.sourceSha256,
    originalSource: {
      encoding: story.sourceEncoding,
      path: 'source.txt',
      byteLength: Buffer.byteLength(story.fullText, 'utf8'),
      paragraphCount: story.paragraphCount,
      fullTextSha256: story.sourceSha256
    },
    paragraphs: story.paragraphs.map(paragraph => ({
      id: paragraph.id,
      chapterId: paragraph.chapterId,
      start: paragraph.start,
      end: paragraph.end,
      sha256: renpySha256(paragraph.text)
    })),
    chapters: context.chapters.map(chapter => ({
      id: chapter.id,
      key: chapter.key,
      title: chapter.title,
      paragraphStartIdx: chapter.paragraphStartIdx,
      paragraphEndIdx: chapter.paragraphEndIdx,
      label: chapter.label
    })),
    characters: story.characters,
    scenes: story.scenes,
    assets: story.assets.map(({ dataUrl: _dataUrl, ...asset }) => asset),
    audioResources: [...audioIds].map(id => ({ id, sha256: renpySha256(story.audioFiles!.get(id)!) })),
    events,
    issues: story.issues
  };
}

export function renderRenpyFiles(story: RenpyStory): Map<string, string | Buffer> {
  const context = validateStory(story);
  const files = new Map<string, string | Buffer>();

  files.set('game/script.rpy', buildScriptFile(story, context));

  const paths = new Map(story.assets.map(asset => [asset.id, asset.fileName]));
  for (const chapter of context.chapters) {
    files.set(`game/chapters/${chapter.key}.rpy`, buildChapterFile(chapter, paths));
  }

  for (const asset of story.assets) {
    const decoded = decodeRenpyImage(asset.dataUrl);
    if (!decoded) throw new Error(`素材 ${asset.id} 无法解码。`);
    files.set(`game/${asset.fileName}`, decoded.bytes);
  }

  for (const event of story.events) {
    if (event.type === 'scene_change' && event.weatherOverlay) {
      const dataUrl = weatherOverlays[event.weatherOverlay];
      files.set(`game/inkscene_weather_${event.weatherOverlay}.png`, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
    }
    if (event.type === 'bgm_play' || event.type === 'sfx_play') {
      files.set(`game/${event.resourceId}`, story.audioFiles!.get(event.resourceId)!);
    }
  }

  const manifest = buildManifest(story, context);
  files.set('source_manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  files.set('source.txt', Buffer.from(story.fullText, 'utf8'));
  return files;
}
