import { stableDigest } from './source-integrity';
import { compilePresentationSegments } from './novel-presentation';
import type {
  Character,
  ImageTarget,
  Project,
  ReadingPlan,
  Scene,
  VisualAsset,
  VisualDesign,
  VisualStyle
} from './schema';
import { ProjectSchema, ReadingPlanSchema } from './schema';
import type { CharacterPromptRetryResult } from './bridge';
import {
  ANALYSIS_MAX_TEXT_LENGTH,
  READING_PREPARATION_BATCH_LIMITS,
  type ExpressionType
} from './constants';
import { idToIndex } from './novel-parser';
import { backgroundRangesTouch, replaceContinuousBackgroundScenes } from './scene-continuity';
import {
  applyDesignProposal,
  applyGeneratedAsset,
  approveCharacterDesign,
  createGeneratedAsset,
  confirmCharacterAsset,
  confirmSceneAsset,
  getGenerationContext,
  getReadableSceneImage,
  getApprovedSceneImages,
  getScenePromptBlockReason,
  previewBasePortraitPrompt,
  basePortraitAppearanceFacts,
  IMAGE_STYLE_PROMPT_FIELDS,
  IMAGE_NEGATIVE_PROMPT_FIELDS,
  normalizeImageTarget,
  resolveApprovedBase,
  type NormalizedTarget
} from './visual-workflow';
import { referenceRoles, shotBackground } from './cg-references';
import { characterPortraitDescription, designCompletenessProblems, styleCompletenessProblems, formatFirstProblems, fillMissingStyleFields } from './reading-quality';
import {
  buildEnvironmentPrompt,
  normalizedEnvironmentContent,
  sceneBackgroundKeyDigest,
  sceneEnvironmentOf,
  scenePromptContaminationProblems
} from './scene-environment';
import { backgroundVisualContentKey, deriveBackgroundIdentity, findReusableSceneBackground } from './background-reuse';
import { directedAt } from './scene-direction';
import { compileSceneTimeline, directionIndex, withSceneTimeline, establishedCurrentBackgrounds, exactSourceQuoteEnd, hasFrameBackgroundEvidence, sceneNarrativeFrame } from './presentation-scene';
import { assetRevealDecision } from './background-presentation';
import { isValidDataImageUrl } from './url-utils';
import { reconcileNamedCharacters } from './character-identity';
import { portraitDemand, portraitPriorities } from './portrait-demand';
import { activeWorld } from './worldbible';

export const READING_WINDOW_MAX_PARAGRAPHS = 50;
export const ANALYSIS_RANGE_MAX_PARAGRAPHS = 200;
export const READING_QUEUE_DEFAULT_PARAGRAPHS = 20;
/** 在阅读位置前方尽量维持的背景图冗余数量，避免用户读得比生图更快时出现空背景。 */
export const READING_BACKGROUND_RUNWAY = 10;

const STYLE_CONTENT_KEYS = [
  'genre', 'era', 'region', 'rendering', 'palette', 'lighting',
  'texture', 'negativePrompt', 'notes', 'evidenceParagraphIds', 'sourceDescription'
] as const;

function nowIso(): string {
  return new Date().toISOString();
}

function touch(project: Project): Project {
  return { ...project, updatedAt: nowIso() };
}

function isReviewed(status: string): boolean {
  return status === 'approved' || status === 'edited';
}

function readingPlanOf(project: Project): ReadingPlan {
  const raw = (project as Project & { readingPlan?: unknown }).readingPlan;
  return ReadingPlanSchema.parse(raw ?? {});
}

/** 旧演示/旧项目运行时可能尚未带 readingPlan；所有 helper 都按默认空计划容错。 */
export function getReadingPlan(project: Project): ReadingPlan {
  return readingPlanOf(project);
}

function withReadingPlan(project: Project, plan: ReadingPlan): Project {
  return touch({ ...project, readingPlan: ReadingPlanSchema.parse(plan) });
}

function styleContentKey(style: VisualStyle): string {
  return JSON.stringify(STYLE_CONTENT_KEYS.map(field => {
    const value = style[field];
    return field === 'evidenceParagraphIds' ? [...(value as string[])] : String(value ?? '').trim();
  }));
}

function designContentKey(design: VisualDesign): string {
  return JSON.stringify([characterPortraitDescription(design), design.avoid.trim()]);
}

function assetFingerprint(asset: VisualAsset | null | undefined): unknown {
  if (!asset) return null;
  const meta = asset.meta
    ? {
        id: asset.meta.id,
        kind: asset.meta.kind,
        status: asset.meta.status,
        styleVersion: asset.meta.styleVersion,
        designVersion: asset.meta.designVersion,
        promptVersion: asset.meta.promptVersion ?? null,
        baseId: asset.meta.baseId,
        referenceId: asset.meta.referenceId,
        approvalMode: asset.meta.approvalMode ?? null
      }
    : null;
  return { data: stableDigest(asset.dataUrl), meta };
}

// ---------------------------------------------------------------------------
// Reading window
// ---------------------------------------------------------------------------

export interface ReadingWindow {
  startIdx: number;
  endIdx: number;
}

/** A saved plan can cover many individually bounded preparation requests. */
function validatePlanRange(project: Project, startIdx: number, endIdx: number): ReadingWindow {
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx) || startIdx < 0 ||
    startIdx >= endIdx || endIdx > project.novel.paragraphs.length) {
    throw new Error('阅读计划范围无效。');
  }
  return { startIdx, endIdx };
}

/**
 * 校验显式请求的范围。阅读窗口默认最多 50 段，手动选择的范围可包含多个窗口。
 */
export function validateReadingWindow(project: Project, startIdx: number, endIdx: number,
  paragraphLimit = READING_WINDOW_MAX_PARAGRAPHS): ReadingWindow {
  const total = project.novel.paragraphs.length;
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx)) {
    throw new Error('阅读范围必须是整数段落索引。');
  }
  if (startIdx < 0 || endIdx > total || startIdx >= endIdx) {
    throw new Error(`无效阅读范围：${startIdx}-${endIdx}（共 ${total} 段，结束索引不含）。`);
  }
  const paragraphs = project.novel.paragraphs.slice(startIdx, endIdx).filter(paragraph => paragraph.text.trim());
  if (paragraphs.length > paragraphLimit) {
    throw new Error(`一次最多准备 ${paragraphLimit} 段，当前 ${paragraphs.length} 段，请缩小范围。`);
  }
  let chars = 0;
  for (const paragraph of paragraphs) {
    chars += paragraph.text.length;
  }
  if (chars > ANALYSIS_MAX_TEXT_LENGTH && paragraphs.length > 1) {
    throw new Error(`阅读窗口一次最多 ${ANALYSIS_MAX_TEXT_LENGTH} 字，当前 ${chars} 字，请缩小范围。`);
  }
  return { startIdx, endIdx };
}

/**
 * 从当前阅读位置（或指定位置）开始，取一个不超过 50 段 / 24000 字的连续窗口。
 * 从不拆分或改写存储的原文段落；到达结尾时返回空的 endIdx=startIdx。
 */
export function getReadingWindow(project: Project, startIdx?: number,
  { paragraphs: maxParagraphs = READING_WINDOW_MAX_PARAGRAPHS, chars: maxChars = ANALYSIS_MAX_TEXT_LENGTH, skipWhitespace = true } = {}): ReadingWindow {
  const paragraphs = project.novel.paragraphs;
  if (paragraphs.length === 0) throw new Error('小说没有可阅读的段落。');
  const requested = startIdx === undefined ? project.readingProgress.paragraphIdx : startIdx;
  if (!Number.isFinite(requested)) throw new Error('无效的阅读起点。');
  const start = Math.min(paragraphs.length, Math.max(0, Math.trunc(requested)));
  if (start >= paragraphs.length) return { startIdx: paragraphs.length, endIdx: paragraphs.length };

  let chars = 0;
  let count = 0;
  let end = start;
  while (end < paragraphs.length) {
    const paragraph = paragraphs[end];
    if (skipWhitespace && !paragraph.text.trim()) {
      end++;
      continue;
    }
    if (count >= maxParagraphs || (count > 0 && chars + paragraph.text.length > maxChars)) break;
    count++;
    chars += paragraph.text.length;
    end++;
  }
  return { startIdx: start, endIdx: end };
}

// ---------------------------------------------------------------------------
// Preparation context
// ---------------------------------------------------------------------------

/**
 * 决定性的、有界的准备上下文令牌。刻意排除 readingProgress 与 updatedAt：
 * 阅读进度在生成期间变化不会让结果过期；但风格、设计、场景、资产或计划 consent 的任何变化都会。
 */
export function getPreparationContext(input: Project): string {
  const normalized = reconcileNamedCharacters(input);
  const project = normalized === input ? input : ProjectSchema.parse(normalized);
  const plan = readingPlanOf(project);
  const canonical = JSON.stringify({
    project: {
      id: project.id,
      name: project.name,
      schemaVersion: project.schemaVersion,
      version: project.version
    },
    source: {
      title: project.novel.title,
      encoding: project.novel.encoding,
      fullTextLength: project.novel.fullText.length,
      fullTextDigest: stableDigest(project.novel.fullText),
      paragraphs: project.novel.paragraphs.map(paragraph => [
        paragraph.id, paragraph.start, paragraph.end, stableDigest(paragraph.text)
      ]),
      chapters: project.novel.chapters.map(chapter => [chapter.id, chapter.title, chapter.paragraphStartIdx, chapter.paragraphEndIdx])
    },
    analysis: {
      storyState: project.storyState,
      sceneDirection: project.sceneDirection,
      bookDirection: project.bookDirection,
      worldRevision: activeWorld(project)?.revision,
      visualShots: project.visualShots,
      history: project.analysisHistory.map(entry => [
        entry.timestamp, entry.chunkStartIdx, entry.chunkEndIdx, entry.success, entry.errorMessage
      ]),
      dialogue: project.dialogueLines.map(line => [
        line.paragraphId, line.speakerId, line.speakerName, line.emotion, line.isNarration, line.isInternalThought, line.segments
      ])
    },
    style: project.visualStyle,
    plan: {
      status: plan.status,
      startIdx: plan.startIdx,
      endIdx: plan.endIdx,
      styleVersion: plan.styleVersion,
      designVersions: plan.designVersions,
      backgroundRuleVersion: plan.backgroundRuleVersion,
      sceneVersions: plan.sceneVersions,
      closeupVersions: plan.closeupVersions,
      deferredSceneIds: plan.deferredSceneIds,
      sceneKeys: plan.sceneKeys,
      autoContinue: plan.autoContinue,
      approvedAt: plan.approvedAt
    },
    characters: project.characters.map(character => ({
      id: character.id,
      name: character.name,
      aliases: character.aliases,
      appearanceFacts: character.appearanceFacts,
      baseAppearanceBefore: character.baseAppearanceBefore,
      visualSuggestions: character.visualSuggestions,
      unknowns: character.unknowns,
      prompt: character.prompt,
      promptStatus: character.promptStatus,
      promptVersion: character.promptVersion,
      visualDesign: character.visualDesign,
      readingPose: character.readingPose,
      basePortrait: assetFingerprint(character.basePortrait),
      expressionPortraits: Object.fromEntries(
        Object.entries(character.expressionPortraits).map(([key, asset]) => [key, assetFingerprint(asset)])
      ),
      referenceImages: Object.fromEntries(
        Object.entries(character.referenceImages).map(([key, asset]) => [key, assetFingerprint(asset)])
      ),
      posePortraits: Object.fromEntries(
        Object.entries(character.posePortraits).map(([key, asset]) => [key, assetFingerprint(asset)])
      ),
      assetArchive: character.assetArchive.map(entry => [entry.kind, entry.slot, assetFingerprint(entry.asset), entry.mergedFromCharacterId])
    })),
    scenes: project.scenes.map(scene => ({
      id: scene.id,
      paragraphStartIdx: scene.paragraphStartIdx,
      paragraphEndIdx: scene.paragraphEndIdx,
      summary: scene.summary,
      timeOfDay: scene.timeOfDay,
      location: scene.location,
      lighting: scene.lighting,
      composition: scene.composition,
      requiredObjects: scene.requiredObjects,
      presentCharacters: scene.presentCharacters,
      cgCast: scene.cgCast, cgCastManual:scene.cgCastManual, cgBackground:scene.cgBackground,
      evidenceRefs: scene.evidenceRefs,
      inferredAdditions: scene.inferredAdditions,
      environment: sceneEnvironmentOf(scene),
      sceneBackgroundKey: sceneBackgroundKeyDigest(scene),
      prompt: scene.prompt,
      promptStatus: scene.promptStatus,
      promptVersion: scene.promptVersion,
      type: scene.type,
      image: scene.image ? { data: stableDigest(scene.image.dataUrl), meta: scene.image.meta ?? null } : null,
      imageArchive: scene.imageArchive.map(assetFingerprint)
    }))
  }, (_, value) => {
    // IPC 校验会按 schema 顺序重建图片元数据。对象键顺序不属于准备输入，数组顺序仍须保留。
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return `ctx2:${stableDigest(canonical)}-${canonical.length}`;
}

// ---------------------------------------------------------------------------
// Character selection
// ---------------------------------------------------------------------------

/**
 * 找出窗口内实际会被阅读到的角色：重叠场景的 presentCharacters、对话说话人、
 * 外貌证据或身份层确认登场的角色。按原文中的首次关联顺序稳定排序。
 */
export function selectReadingCharacters(project: Project, startIdx: number, endIdx: number): Character[] {
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx) || startIdx < 0 || startIdx >= endIdx ||
      endIdx > project.novel.paragraphs.length) {
    throw new Error(`无效阅读范围：${startIdx}-${endIdx}`);
  }
  const firstRef = new Map<string, number>();
  const noteRef = (characterId: string, paragraphIdx: number) => {
    if (paragraphIdx < startIdx || paragraphIdx >= endIdx) return;
    const previous = firstRef.get(characterId);
    if (previous === undefined || paragraphIdx < previous) firstRef.set(characterId, paragraphIdx);
  };
  for (const scene of project.scenes) {
    if (scene.paragraphStartIdx >= endIdx || scene.paragraphEndIdx <= startIdx) continue;
    const overlapStart = Math.max(scene.paragraphStartIdx, startIdx);
    for (const characterId of scene.presentCharacters) noteRef(characterId, overlapStart);
    if (scene.type==='illustration' && scene.cgCast && (scene.closeupBeat?.reviewed || scene.promptStatus==='approved')) {
      for (const r of scene.cgCast) if (r.importance==='primary') noteRef(r.characterId,overlapStart);
    }
  }
  for (const line of project.dialogueLines) {
    if (line.speakerId) noteRef(line.speakerId, idToIndex(line.paragraphId));
    for (const part of line.segments ?? []) if (part.speakerId) noteRef(part.speakerId, idToIndex(line.paragraphId));
  }
  for (const character of project.characters) {
    for (const fact of character.appearanceFacts) {
      for (const paragraphId of fact.evidenceParagraphIds) {
        noteRef(character.id, idToIndex(paragraphId));
      }
    }
  }
  // “只被提及”的判断必须是全书级的。准备窗口会因空白段跳过而重新切分；
  // 如果只看窗口内的身份记录，一个在窗口外被提及的角色会被后续场景引用
  // 提升为需要立绘，但规划范围的角色列表又把该提及排除，造成“校验要求
  // 二伢子，但角色设计页没有二伢子”的窗口级/计划级不一致。
  const identities = project.storyState?.identities ?? [];
  const groundedIdentities = identities.filter(identity => exactSourceQuoteEnd(project, identity.evidence) !== null);
  const mentionedAnywhere = new Set(groundedIdentities
    .filter(identity => identity.presence !== 'present').map(identity => identity.characterId));
  const presentAnywhere = new Set(groundedIdentities
    .filter(identity => identity.presence === 'present').map(identity => identity.characterId));
  for (const identity of groundedIdentities) {
    const index = idToIndex(identity.evidence.paragraphId);
    if (index < startIdx || index >= endIdx || identity.presence !== 'present') continue;
    noteRef(identity.characterId, index);
  }
  // A past mention does not disqualify a later, source-grounded utterance.
  // Do not promote raw model IDs, thoughts or unmatched narration.
  if (mentionedAnywhere.size) for (const line of project.dialogueLines) {
    const i = idToIndex(line.paragraphId);
    if (i < startIdx || i >= endIdx || ![line.speakerId,...(line.segments ?? []).map(s=>s.speakerId)]
      .some(id=>id && mentionedAnywhere.has(id) && !presentAnywhere.has(id))) continue;
    const p = project.novel.paragraphs[i];
    if (p?.id !== line.paragraphId) continue;
    for (const s of compilePresentationSegments(project,p,line)) {
      const id = s.sourceSpeakerId ?? s.speakerId;
      if (s.type === 'dialogue' && id && s.speakerName) presentAnywhere.add(id);
    }
  }
  const order = new Map(project.characters.map((character, index) => [character.id, index]));
  return project.characters
    .filter(character => firstRef.has(character.id) &&
      (!mentionedAnywhere.has(character.id) || presentAnywhere.has(character.id)))
    .sort((a, b) => {
      const diff = (firstRef.get(a.id) ?? Infinity) - (firstRef.get(b.id) ?? Infinity);
      return diff !== 0 ? diff : (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
    });
}

// ---------------------------------------------------------------------------
// Apply preparation
// ---------------------------------------------------------------------------

function sanitizePreparedStyle(current: Project, incoming: VisualStyle): VisualStyle {
  if (isReviewed(current.visualStyle.status)) {
    if (styleCompletenessProblems(current.visualStyle).length === 0) return current.visualStyle;
    incoming = fillMissingStyleFields(current.visualStyle, incoming);
  }
  const changed = styleContentKey(current.visualStyle) !== styleContentKey(incoming);
  return {
    ...incoming,
    // 模型永远不能自带审批；版本由应用根据内容变化推导。
    status: 'unreviewed',
    version: changed ? current.visualStyle.version + 1 : current.visualStyle.version
  };
}

function sanitizePreparedDesign(current: Character | undefined, incoming: VisualDesign): VisualDesign {
  if (current && isReviewed(current.visualDesign.status) &&
      designCompletenessProblems(current.visualDesign).length === 0) return current.visualDesign;
  if (!current) {
    const hasContent = !!characterPortraitDescription(incoming);
    return { ...incoming, status: 'unreviewed', version: hasContent ? 1 : 0 };
  }
  const next = { ...incoming, avoid: current.visualDesign.avoid, designNotes: current.visualDesign.designNotes };
  const changed = designContentKey(current.visualDesign) !== designContentKey(next);
  return {
    ...next,
    status: 'unreviewed',
    version: changed ? current.visualDesign.version + 1 : current.visualDesign.version
  };
}

function mergePreparedCharacters(current: Project, incoming: Project): Character[] {
  const currentMap = new Map(current.characters.map(character => [character.id, character]));
  const merged: Character[] = incoming.characters.map(character => {
    const existing = currentMap.get(character.id);
    if (existing) {
      const promptReviewed = isReviewed(existing.promptStatus);
      return {
        ...character,
        // 已审核副提示词保持原样；新生成提示词只能作为未审核草稿。
        prompt: promptReviewed ? existing.prompt : character.prompt,
        promptStatus: promptReviewed ? existing.promptStatus : 'unreviewed',
        promptVersion: promptReviewed ? existing.promptVersion : 0,
        // 所有已存在图片/归档都从当前项目保留，晚到的完整快照不能覆盖新图片。
        readingRole:existing.readingRole,
        seriesIdentity:existing.seriesIdentity,
        seriesLocalId:existing.seriesLocalId,
        independentLook:existing.independentLook,
        basePortrait: existing.basePortrait,
        expressionPortraits: existing.expressionPortraits,
        referenceImages: existing.referenceImages,
        posePortraits: existing.posePortraits,
        readingPose: existing.readingPose,
        assetArchive: existing.assetArchive,
        baseAppearanceBefore: existing.baseAppearanceBefore ?? (existing.basePortrait?.meta?.status === 'approved'
          ? existing.appearanceFacts.reduce((end, fact) =>
            fact.evidenceParagraphIds.reduce((latest, id) => Math.max(latest, idToIndex(id) + 1), end), 1)
          : character.baseAppearanceBefore),
        visualDesign: sanitizePreparedDesign(existing, character.visualDesign)
      };
    }
    return {
      ...character,
      readingRole:undefined,
      seriesIdentity:undefined,
      seriesLocalId:undefined,
      independentLook:undefined,
      promptStatus: 'unreviewed',
      promptVersion: 0,
      basePortrait: null,
      expressionPortraits: {},
      referenceImages: { front: null, side: null, back: null, face: null },
      posePortraits: {},
      readingPose: 'base',
      visualDesign: sanitizePreparedDesign(undefined, character.visualDesign),
      assetArchive: []
    };
  });
  for (const character of current.characters) {
    if (!merged.some(item => item.id === character.id)) merged.push(character);
  }
  return merged;
}

function environmentHasContent(scene: Scene): boolean {
  const environment = sceneEnvironmentOf(scene);
  return environment.description.trim().length > 0;
}

function mergePreparedScenes(current: Project, incoming: Project): Scene[] {
  const currentMap = new Map(current.scenes.map(scene => [scene.id, scene]));
  const merged: Scene[] = incoming.scenes.map(scene => {
    const existing = currentMap.get(scene.id);
    if (!existing) {
      return {
        ...scene,
        promptStatus: 'unreviewed',
        promptVersion: 0,
        image: null,
        imageReplacementReviewRequired: undefined,
        imageArchive: []
      };
    }

    if (scene.type==='illustration' && existing.type==='illustration' && scene.paragraphStartIdx===existing.paragraphStartIdx) {
      // A background refresh cannot migrate or discard a reader's casting choices.
      if (existing.image || existing.imageArchive.length || existing.artDraft!==undefined || isReviewed(existing.promptStatus))
        return existing;
      scene = {...scene,cgBackground:existing.cgBackground,cgCastManual:existing.cgCastManual,
        cgCast:existing.cgCastManual ? existing.cgCast : scene.cgCast};
    }
    const incomingEnvironment = environmentHasContent(scene);
    const structured = backgroundVisualContentKey(existing);
    const sameVisualFacts = structured !== null && structured === backgroundVisualContentKey(scene) &&
      scene.locationId === existing.locationId && scene.locationCanonicalName === existing.locationCanonicalName;
    const environmentChanged = incomingEnvironment && !sameVisualFacts &&
      (backgroundVisualContentKey(scene) !== structured ||
        JSON.stringify(normalizedEnvironmentContent(sceneEnvironmentOf(scene))) !==
        JSON.stringify(normalizedEnvironmentContent(sceneEnvironmentOf(existing))));
    const protectedScene = isReviewed(existing.promptStatus) ||
      !!existing.image || existing.imageArchive.length > 0;

    if (!protectedScene) {
      // 已确认/已有图片的旧场景保留其现有环境数据，避免晚到的不完整快照抹掉环境计划。
      if (!incomingEnvironment && environmentHasContent(existing)) return existing;
      return {
        ...scene,
        settingReview: scene.settingReview ?? (existing.location===scene.location &&
          JSON.stringify(scene.evidenceRefs)===JSON.stringify(existing.evidenceRefs) ? existing.settingReview : undefined),
        // 没有新环境数据时沿用当前环境，避免一次旧格式重析静默丢掉已准备的环境。
        environment: incomingEnvironment ? scene.environment : existing.environment,
        prompt: incomingEnvironment
          ? (scene.prompt.trim() || buildEnvironmentPrompt(sceneEnvironmentOf(scene)))
          : (scene.prompt.trim() ? scene.prompt : existing.prompt),
        promptStatus: 'unreviewed',
        promptVersion: 0,
        image: null,
        imageArchive: []
      };
    }

    // 已审核/已有图片场景：叙事内容与提示词保持原样；只有确实到来的新环境数据，
    // 或“旧人物提示词 → 纯环境提示词”的安全修正，才构成一次背景计划变更。
    const promptEdited = existing.promptStatus === 'edited';
    const promptSafetyUpgrade = !promptEdited && scene.prompt.trim().length > 0 &&
      scenePromptContaminationProblems(existing.prompt, current).length > 0 &&
      scenePromptContaminationProblems(scene.prompt, current).length === 0;
    const extendsBackground = scene.type === 'background' && existing.type === 'background' &&
      scene.paragraphStartIdx === existing.paragraphStartIdx && scene.paragraphEndIdx > existing.paragraphEndIdx &&
      scene.location === existing.location && scene.narrativeFrame === existing.narrativeFrame &&
      JSON.stringify(scene.evidenceRefs) === JSON.stringify(existing.evidenceRefs);
    if (!environmentChanged && !promptSafetyUpgrade) {
      const sameSource = existing.locationAuthority !== 'manual' && scene.location === existing.location &&
        scene.narrativeFrame === existing.narrativeFrame && scene.paragraphStartIdx === existing.paragraphStartIdx &&
        JSON.stringify(scene.evidenceRefs) === JSON.stringify(existing.evidenceRefs);
      const updated = sameSource && scene.settingRole && !existing.settingRole
        ? { ...existing, settingRole: scene.settingRole } : existing;
      return extendsBackground ? { ...updated, paragraphEndIdx: scene.paragraphEndIdx } : updated;
    }
    let nextPrompt = existing.prompt;
    if (!promptEdited) {
      const proposed = scene.prompt.trim() || buildEnvironmentPrompt(sceneEnvironmentOf(scene));
      if (scenePromptContaminationProblems(proposed, current).length) {
        throw new Error(`场景 ${scene.id} 的环境升级提示词仍包含人物/动作/服装信息，已拒绝覆盖原提示词。`);
      }
      nextPrompt = proposed;
    }
    return {
      ...existing,
      environment: environmentChanged ? scene.environment : existing.environment,
      backgroundVisual: environmentChanged ? scene.backgroundVisual : existing.backgroundVisual,
      prompt: nextPrompt,
      promptStatus: promptEdited ? 'edited' : 'unreviewed',
      promptVersion: existing.promptVersion + 1,
      image: null,
      imageArchive: existing.image ? [...existing.imageArchive, existing.image] : existing.imageArchive
    };
  });
  for (const scene of current.scenes) {
    if (!merged.some(item => item.id === scene.id)) merged.push(scene);
  }
  // Keep source order stable when both snapshots contributed scenes.
  return merged.sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx || a.id.localeCompare(b.id));
}

function overlappingScenes(project: Project, startIdx: number, endIdx: number): Scene[] {
  return project.scenes.filter(scene => scene.type === 'background' &&
    scene.paragraphStartIdx < endIdx && scene.paragraphEndIdx > startIdx);
}

/** Requirements over the planned source range, independent of consent and lookahead. */
export function requiredReadingBackgrounds(project: Project, start: number, end: number,
  legacyVersions?: ReadingPlan['sceneVersions']): Scene[] {
  // Current, flashback, dream and reported backgrounds are all display states.
  // "mentioned" is only a reference, not a physical setting.
  const direction=directionIndex(project);
  const selected=new Set(direction?.spans.flatMap(s=>s.sceneId && s.from<end && s.to>start ? [s.sceneId] : []));
  if(direction?.full) return project.scenes.filter(s=>selected.has(s.id));
  const scenes = overlappingScenes(project,start,end).filter(s=>!directedAt(direction,s.paragraphStartIdx));
  const currentAnalyzed = (scene: Scene) => scene.narrativeFrame === 'current' && scene.locationAuthority !== 'manual';
  const established = scenes.some(currentAnalyzed) ? establishedCurrentBackgrounds(project, legacyVersions) : undefined;
  const legacy=scenes.filter(scene => scene.narrativeFrame !== 'mentioned' &&
    (!currentAnalyzed(scene) || established?.has(scene.id)));
  if (!direction) return legacy;
  legacy.forEach(s=>selected.add(s.id));
  return project.scenes.filter(s=>selected.has(s.id));
}

function existingReadingBackground(project: Project, scene: Scene): boolean {
  const end = project.novel.paragraphs[scene.paragraphEndIdx - 1]?.end;
  return end !== undefined && !scene.imageReplacementReviewRequired && getApprovedSceneImages(project, scene).some(asset =>
    isValidDataImageUrl(asset.dataUrl) && assetRevealDecision(project, scene, asset, end).allowed);
}

let lastSource: { text: string; digest: string } | undefined;
export function bookSourceFingerprint(project: Project): string {
  const text = project.novel.fullText;
  if (!lastSource || text !== lastSource.text) lastSource = { text, digest: '1:' + stableDigest(text) };
  return lastSource.digest;
}

/** AI review is bound to the actual draft and its permitted source, not just its ID. */
export function readingReviewFingerprint(project: Project, kind: 'design' | 'environment', id: string): string | null {
  try {
    if (kind === 'design') {
      const character = project.characters.find(item => item.id === id);
      if (!character) return null;
      return stableDigest(JSON.stringify([previewBasePortraitPrompt(project, id), character.baseAppearanceBefore,
        basePortraitAppearanceFacts(character)]));
    }
    const scene = project.scenes.find(item => item.id === id);
    if (!scene || getScenePromptBlockReason(project, id)) return null;
    return stableDigest(JSON.stringify([sceneBackgroundKeyDigest(scene), scene.evidenceRefs, scene.narrativeFrame,
      scene.paragraphStartIdx, scene.paragraphEndIdx,
      [...IMAGE_STYLE_PROMPT_FIELDS, ...IMAGE_NEGATIVE_PROMPT_FIELDS].map(field => project.visualStyle[field])]));
  } catch {
    return null;
  }
}

export type ReadingVisualProblem = { stage: 'style' | 'design' | 'environment'; targetId?: string; reason: string; manual?: boolean };

export function readingCharacterProblem(project: Project, character: Character, start: number, end: number,
  reviews?: ReadonlyMap<string, string>): ReadingVisualProblem | undefined {
  const { id, name, visualDesign, baseAppearanceBefore } = character;
  const first = (project.storyState?.identities ?? []).reduce((index, proof) =>
      proof.characterId === id && proof.presence === 'present' && exactSourceQuoteEnd(project, proof.evidence) !== null
        ? Math.min(index, idToIndex(proof.evidence.paragraphId)) : index, Infinity);
  if (baseAppearanceBefore !== undefined && start <= first && first < end && baseAppearanceBefore > first + 1) {
    return { stage: 'design', targetId: id, reason: `${name}的基准立绘使用了首次登场后的设计依据。`,
      manual: isReviewed(visualDesign.status) };
  }
  const issues = designCompletenessProblems(visualDesign);
  if (issues.length || visualDesign.status === 'rejected') return { stage: 'design', targetId: id,
    reason: `${name}：${formatFirstProblems(issues) || '角色设计需重新确认。'}` };
  const fingerprint = readingReviewFingerprint(project, 'design', id);
  if (!fingerprint) return { stage: 'design', targetId: id, reason: `${name}的设计未通过生图校验。`,
    manual: isReviewed(visualDesign.status) };
  if (reviews && !isReviewed(visualDesign.status) && !resolveApprovedBase(project, character) &&
      reviews.get(id) !== fingerprint) return { stage: 'design', targetId: id, reason: `${name}的当前设计尚未通过原文核对。` };
}

export function readingStyleProblem(project: Project): ReadingVisualProblem | undefined {
  const style = styleCompletenessProblems(project.visualStyle);
  if (style.length || project.visualStyle.status === 'rejected') return { stage: 'style',
    reason: `全书风格尚未完整或需要重新确认。${formatFirstProblems(style)}` };
}

function bookReviews(project: Project, start: number, end: number) {
  const book = project.storyState?.bookPreparation;
  return start === 0 && (end === project.novel.paragraphs.length || book?.pace) && book?.sourceChecks
    ? new Map(Object.entries(book.visualReviews ?? {})) : undefined;
}

/** 用于本地预检的副本。风格与合格角色会在同一次确认中批准，预检不写回项目或生成授权。 */
function proposedReadingVisuals(project: Project, start: number, end: number) {
  const reviews = bookReviews(project, start, end);
  const selectedIds = new Set(selectReadingCharacters(project, start, end)
    .filter(character => !character.visualDesign.pendingPortraitReview &&
      !readingCharacterProblem(project, character, start, end, reviews))
    .map(character => character.id));
  const characters = project.characters.map(character => selectedIds.has(character.id)
    ? { ...character, visualDesign: { ...character.visualDesign, portraitRepair: undefined, status: 'approved' as const } }
    : character);
  const visualStyle = { ...project.visualStyle, status: 'approved' as const };
  return { preview: { ...project, visualStyle, characters }, selectedIds };
}

/** 准备页与确认操作使用同一份逐图判定。缺图或提示词失败不改变原文覆盖状态。 */
export function readingSceneAdmission(project: Project, start: number, end: number) {
  return assessReadingScenes(project, start, end);
}

function assessReadingScenes(project: Project, start: number, end: number, preview?: Project) {
  const backgrounds = requiredReadingBackgrounds(project, start, end);
  const closeups = project.scenes.filter(scene => scene.type === 'illustration' && scene.closeup === true &&
    scene.paragraphStartIdx < end && scene.paragraphEndIdx > start);
  const reviews = bookReviews(project, start, end);
  const issues = new Map<string, string>();
  // 剧情 CG 拼接风格及角色设计。按确认后的实际输入预检，保留正式生成时的所有审核门槛。
  const cgProject = preview ?? (closeups.length && !readingStyleProblem(project)
    ? proposedReadingVisuals(project, start, end).preview : project);
  for (const scene of [...backgrounds, ...closeups]) {
    const background = scene.type === 'background';
    if (background && existingReadingBackground(project, scene)) continue;
    const reason = getScenePromptBlockReason(background ? project : cgProject, scene.id);
    if (reason || scene.promptStatus === 'rejected') {
      issues.set(scene.id, reason || '提示词已被拒绝，请修改后再确认。');
    } else if (background && reviews && !scene.backgroundPromptOverride && !isReviewed(scene.promptStatus) &&
        reviews.get(scene.id) !== readingReviewFingerprint(project, 'environment', scene.id)) {
      issues.set(scene.id, '当前背景尚未通过原文核对。');
    }
  }
  return { backgrounds, closeups, issues };
}

export type BookPace = 'balanced' | 'large' | 'unified';

/** 按已保存的分窗规则续跑，切换模型不会使已核对的范围失效。 */
export function bookLimits(from: number, pace?: BookPace) {
  if (!pace) return READING_PREPARATION_BATCH_LIMITS;
  if (pace === 'unified') return { paragraphs: 200, chars: 12000 };
  if (from === 0) return { paragraphs: 52, chars: 3600 };
  return pace === 'large' ? { paragraphs: 160, chars: 12000 } : { paragraphs: 96, chars: 8000 };
}

export function useProgressiveReading(project: Project, rebuild = false) {
  const book = project.storyState?.bookPreparation;
  if (book && !rebuild) return !!book.pace;
  return project.novel.fullText.length > 8000 ||
    getReadingWindow(project, 0, { paragraphs: 120, chars: 8000 }).endIdx < project.novel.paragraphs.length;
}

/** 先准备下一窗。读到倒数第二窗末尾前不再向更远处提交请求。 */
export function needsReadingLookahead(project: Project): boolean {
  const plan = project.readingPlan;
  if (plan.endIdx >= project.novel.paragraphs.length) return false;
  const book = project.storyState?.bookPreparation;
  const last = book?.pace && book.sourceChecks?.find(row => row.end === plan.endIdx);
  return project.readingProgress.paragraphIdx >= (last ? last.start : plan.endIdx) - 10;
}

/** 仅在用户已授权自动续读时延伸同一个计划，旧项目继续逐次确认。 */
export function extendProgressivePlan(current: Project, draft: Project): Project {
  const previous = current.readingPlan;
  const plan = draft.readingPlan;
  const book = draft.storyState?.bookPreparation;
  if (!previous.autoContinue || previous.paused || !hasApprovedReadingPlan(current) ||
    !book?.pace || current.storyState?.bookPreparation?.pace !== book.pace ||
    current.id !== draft.id || current.novel.fullText !== draft.novel.fullText ||
    previous.startIdx !== 0 || plan.startIdx !== 0 || plan.endIdx <= previous.endIdx ||
    !book.sourceChecks?.some(row => row.start === previous.endIdx && row.end === plan.endIdx)) {
    throw new Error('续读窗口与当前确认范围不一致，已保留原计划。');
  }
  const gap = getBookPreparationPending(draft).find(row => row.start < plan.endIdx);
  if (gap) throw new Error(`第 ${gap.start + 1}–${gap.end} 段未通过校验，已保留原计划。${gap.reason}`);
  const approved = approveReadingPlan(draft, true, previous.deferredSceneIds);
  if (!hasApprovedReadingPlan(approved)) throw new Error('续读计划未通过校验，已保留原计划。');
  return approved;
}

/** Recompute readiness from durable source checks and the merged project (including local edits). */
export function getBookPreparationPending(project: Project) {
  const book = project.storyState?.bookPreparation;
  if (!book) return [];
  if (!book.sourceChecks) {
    const missingPortrait = new Set(project.characters.map(character => `${character.name}：缺少角色立绘提示词。`));
    return book.pending.filter(window => !missingPortrait.has(window.reason));
  }
  const checks = new Map(book.sourceChecks.map(check => [check.start, check]));
  const styleProblem = readingStyleProblem(project)?.reason;
  const pending: typeof book.pending = [];
  const sourceMatches = book.sourceFingerprint === bookSourceFingerprint(project);
  for (let from = 0; from < project.novel.paragraphs.length;) {
    const to = getReadingWindow(project, from, { ...bookLimits(from, book.pace), skipWhitespace: !!book.skipWhitespace }).endIdx;
    const checked = sourceMatches ? checks.get(from) : undefined;
    const problem = checked?.end !== to || !checked.facts || !checked.identity || !checked.coverage
      ? checked?.reason ?? '此窗口尚未完成原文事实与覆盖校验。'
      : styleProblem;
    if (problem) pending.push({ start: from, end: to, reason: problem.slice(0, 300) });
    from = to;
  }
  return pending;
}

/** Apply one portrait draft and refresh the whole-book gate from its current review. */
export function applyCharacterPromptRetry(project: Project, result: CharacterPromptRetryResult): Project {
  const id = result.proposal.characterId;
  const previous = project.characters.find(item => item.id === id);
  if (!previous) throw new Error('找不到重新生成提示词的角色。');
  const next = applyDesignProposal(project, result.proposal);
  next.characters = next.characters.map(character => {
    if (character.id !== id) return character;
    return {
      ...character,
      ...(result.appearanceBefore !== undefined && (!character.basePortrait ||
        character.visualDesign.version !== previous.visualDesign.version) ? { baseAppearanceBefore: result.appearanceBefore } : {}),
      visualDesign: character.visualDesign.status === 'rejected'
        ? { ...character.visualDesign, status: 'unreviewed' } : character.visualDesign
    };
  });
  previewBasePortraitPrompt(next, id);
  const book = next.storyState?.bookPreparation;
  if (book?.sourceChecks && next.storyState) {
    const visualReviews = { ...book.visualReviews };
    const fingerprint = result.sourceReviewed && !result.proposal.design.pendingPortraitReview && readingReviewFingerprint(next, 'design', id);
    if (fingerprint) visualReviews[id] = fingerprint;
    else delete visualReviews[id];
    const updatedBook = { ...book, visualReviews };
    next.storyState = { ...next.storyState, bookPreparation: updatedBook };
    updatedBook.pending = getBookPreparationPending(next);
  }
  return next;
}

function masteredVersionMap(characters: Character[], scenes: Scene[]): {
  designVersions: Record<string, number>;
  sceneVersions: Record<string, number>;
} {
  return {
    designVersions: Object.fromEntries(characters.map(character => [character.id, character.visualDesign.version])),
    sceneVersions: Object.fromEntries(scenes.map(scene => [scene.id, scene.promptVersion]))
  };
}

function sceneBackgroundKeys(scenes: Scene[]): Record<string, string> {
  return Object.fromEntries(scenes.map(scene => [scene.id, sceneBackgroundKeyDigest(scene)]));
}

function requireValidPreparedRange(project: Project, startIdx: unknown, endIdx: unknown): ReadingWindow {
  if (typeof startIdx !== 'number' || typeof endIdx !== 'number') {
    throw new Error('阅读准备结果缺少有效的阅读范围。');
  }
  return validateReadingWindow(project, startIdx, endIdx, ANALYSIS_RANGE_MAX_PARAGRAPHS);
}

/**
 * 合并分层分析结果，保留现有素材和审核记录，新阅读窗口等待用户确认。
 */
export function applyReadingPreparation(
  input: Project,
  result: { projectId: string; contextToken: string; project: Project; startIdx: number; endIdx: number; wholeBook?: boolean }
): Project {
  const current = reconcileNamedCharacters(input);
  if (!result || typeof result !== 'object') throw new Error('阅读准备结果无效。');
  if (result.projectId !== current.id) throw new Error('阅读准备结果来自其他项目，已拒绝应用。');
  const expectedToken = getPreparationContext(input);
  if (result.contextToken !== expectedToken) {
    throw new Error('阅读准备结果已过期：项目风格、设计、场景、图片或计划在准备期间发生变化，请重新准备。');
  }

  let incoming: Project;
  try {
    incoming = ProjectSchema.parse(result.project);
  } catch (error) {
    throw new Error(`阅读准备结果格式无效：${(error as Error).message.slice(0, 300)}`);
  }
  if (incoming.id !== current.id) throw new Error('阅读准备结果的项目 ID 不匹配，已拒绝应用。');
  if (JSON.stringify(incoming.novel) !== JSON.stringify(current.novel)) {
    throw new Error('阅读准备结果改动了原文，已拒绝应用。');
  }

  const preparedRange = result.wholeBook && result.startIdx === 0 &&
    (result.endIdx === current.novel.paragraphs.length || incoming.storyState?.bookPreparation?.pace)
    ? validatePlanRange(current, result.startIdx, result.endIdx)
    : requireValidPreparedRange(current, result.startIdx, result.endIdx);
  const currentPlan = readingPlanOf(current);

  const merged = reconcileNamedCharacters({
    ...incoming,
    series:current.series,
    instanceId: current.instanceId,
    readingMode: current.readingMode,
    spoilerProtection: current.spoilerProtection,
    continuousArt: current.continuousArt,
    // 原文、阅读进度和既有图片绝不由快照替换。
    novel: current.novel,
    worldBible: incoming.worldBible ?? current.worldBible,
    readingProgress: current.readingProgress,
    visualStyle: sanitizePreparedStyle(current, incoming.visualStyle),
    characters: mergePreparedCharacters(current, incoming),
    scenes: mergePreparedScenes(current, incoming),
    analysisHistory: incoming.analysisHistory,
    sceneReturns: current.sceneReturns,
    updatedAt: nowIso()
  });
  // 旧项目里可能已经积累了同一地点的多条相邻场景（多批次/多窗口各生成一条）。
  // 重新准备时把它们合并，避免 UI 重复提示词与重复生图；只处理本次准备窗口
  // 及其紧邻场景，不改动窗口外已确认的计划。
  const continuousCandidates = merged.scenes.filter(scene => scene.type === 'background' &&
    scene.paragraphStartIdx < preparedRange.endIdx && backgroundRangesTouch(merged, scene.paragraphEndIdx, preparedRange.startIdx));
  if (continuousCandidates.length > 1) {
    merged.scenes = replaceContinuousBackgroundScenes(merged, merged.scenes, continuousCandidates);
  }

  if (result.wholeBook && merged.storyState?.bookPreparation?.sourceChecks) {
    merged.storyState = { ...merged.storyState, bookPreparation: { ...merged.storyState.bookPreparation,
      pending: getBookPreparationPending(merged) } };
  }

  const selected = selectReadingCharacters(merged, preparedRange.startIdx, preparedRange.endIdx);
  const scenes = requiredReadingBackgrounds(merged, preparedRange.startIdx, preparedRange.endIdx);
  const versions = masteredVersionMap(selected, scenes);
  const plan: ReadingPlan = {
    status: 'draft',
    startIdx: preparedRange.startIdx,
    endIdx: preparedRange.endIdx,
    styleVersion: merged.visualStyle.version,
    designVersions: versions.designVersions,
    backgroundRuleVersion: 4,
    sceneVersions: versions.sceneVersions,
    sceneKeys: sceneBackgroundKeys(scenes),
    autoContinue: currentPlan.autoContinue,
    paused: currentPlan.paused,
    approvedAt: null
  };
  return withReadingPlan(withSceneTimeline(merged), plan);
}

// ---------------------------------------------------------------------------
// Plan approval and consent
// ---------------------------------------------------------------------------

/** 用户确认或已获授权的自动续读。自动扩展不能顺带授权此前跳过的画面。 */
export function approveReadingPlan(project: Project, autoContinue?: boolean, keepDeferred: string[] = []): Project {
  const currentPlan = readingPlanOf(project);
  let window: ReadingWindow;
  if (currentPlan.startIdx > 0 || currentPlan.endIdx > 0) {
    window = validatePlanRange(project, currentPlan.startIdx, currentPlan.endIdx);
  } else {
    window = getReadingWindow(project);
    if (window.startIdx >= window.endIdx) {
      throw new Error('当前阅读位置已到结尾，请先选择要准备的阅读范围。');
    }
  }

  const allPending = getBookPreparationPending(project);
  const pending = allPending.filter(item => item.start < window.endIdx);
  if (window.startIdx === 0 && (window.endIdx === project.novel.paragraphs.length ||
      project.storyState?.bookPreparation?.pace) && pending.length) {
    throw new Error(`整篇准备仍有 ${pending.length} 个窗口未完成。已保留完成的结果，可查看分层分析诊断。`);
  }
  const styleProblem = readingStyleProblem(project);
  if (styleProblem) throw new Error(styleProblem.reason);

  const { preview, selectedIds } = proposedReadingVisuals(project, window.startIdx, window.endIdx);
  const { characters, visualStyle } = preview;
  const { backgrounds: scenes, closeups, issues } = assessReadingScenes(project, window.startIdx, window.endIdx, preview);
  const book = project.storyState?.bookPreparation;
  if (currentPlan.status === 'empty' && scenes.length === 0 && closeups.length === 0 && !book?.sourceChecks &&
      !explicitlyUnknownRange(project, window.startIdx, window.endIdx)) {
    throw new Error('本次阅读范围还没有可用场景提示词，请重新准备阅读或补充场景。');
  }
  const deferred = new Set([...issues.keys(), ...keepDeferred]);
  const eligible = (scene: Scene) => !deferred.has(scene.id);
  const sceneIds = new Set(scenes.filter(eligible).map(scene => scene.id));
  const approvedCloseups = closeups.filter(eligible);
  const closeupIds = new Set(approvedCloseups.map(scene => scene.id));
  const closeupVersions = Object.fromEntries(approvedCloseups.map(scene => [scene.id, scene.promptVersion]));
  const deferredSceneIds = [...scenes, ...closeups].filter(scene => !eligible(scene)).map(scene => scene.id);
  const approvedScenes = project.scenes.map(scene => sceneIds.has(scene.id) || closeupIds.has(scene.id)
    ? { ...scene, promptStatus: 'approved' as const }
    : scene);

  const approvedCharacters = characters.filter(character => selectedIds.has(character.id));
  const approvedSceneList = approvedScenes.filter(scene => sceneIds.has(scene.id));
  const versions = masteredVersionMap(approvedCharacters, approvedSceneList);

  return withReadingPlan({
    ...project,
    ...(book?.sourceChecks && project.storyState ? { storyState: { ...project.storyState,
      bookPreparation: { ...book, pending: allPending } } } : {}),
    visualStyle,
    characters,
    scenes: approvedScenes
  }, {
    status: 'approved',
    startIdx: window.startIdx,
    endIdx: window.endIdx,
    styleVersion: visualStyle.version,
    designVersions: versions.designVersions,
    backgroundRuleVersion: 4,
    sceneVersions: versions.sceneVersions,
    sceneKeys: sceneBackgroundKeys(approvedSceneList),
    ...(approvedCloseups.length ? { closeupVersions } : {}),
    ...(deferredSceneIds.length ? { deferredSceneIds } : {}),
    autoContinue: typeof autoContinue === 'boolean' ? autoContinue : currentPlan.autoContinue,
    paused: currentPlan.paused,
    approvedAt: nowIso()
  });
}

/**
 * 当前阅读计划的原文、全书风格和场景是否仍满足审批条件。
 * 暂停由调度器单独处理，不影响本判断。
 */
export function hasApprovedReadingPlan(project: Project): boolean {
  const plan = readingPlanOf(project);
  if (plan.status !== 'approved' || !plan.approvedAt) return false;
  if (!Number.isInteger(plan.startIdx) || !Number.isInteger(plan.endIdx) ||
      plan.startIdx < 0 || plan.endIdx > project.novel.paragraphs.length ||
      plan.startIdx >= plan.endIdx) {
    return false;
  }
  if (project.visualStyle.status !== 'approved' || project.visualStyle.version !== plan.styleVersion) {
    return false;
  }
  if (plan.startIdx === 0 && (plan.endIdx === project.novel.paragraphs.length || project.storyState?.bookPreparation?.pace) &&
      project.storyState?.bookPreparation?.sourceChecks && getBookPreparationPending(project).some(row => row.start < plan.endIdx)) return false;
  if (Object.keys(plan.sceneVersions).some(id => !project.scenes.some(scene => scene.id === id))) return false;
  if (Object.keys(plan.closeupVersions ?? {}).some(id => !project.scenes.some(scene => scene.id === id))) return false;
  const deferred = new Set(plan.deferredSceneIds);
  for (const id of deferred) {
    if (plan.sceneVersions[id] !== undefined || plan.closeupVersions?.[id] !== undefined) return false;
  }
  // A newly added or edited scene in the consented range must not slip through version maps.
  const legacyVersions = plan.backgroundRuleVersion === 4 ? undefined : plan.sceneVersions;
  for (const scene of requiredReadingBackgrounds(project, plan.startIdx, plan.endIdx, legacyVersions)) {
    if (deferred.has(scene.id)) continue;
    if (plan.sceneVersions[scene.id] === undefined) return false;
    if (scene.promptStatus !== 'approved' || plan.sceneVersions[scene.id] !== scene.promptVersion) return false;
    if (plan.sceneKeys[scene.id] !== sceneBackgroundKeyDigest(scene) ||
        (!existingReadingBackground(project, scene) && getScenePromptBlockReason(project, scene.id))) return false;
  }
  for (const scene of project.scenes) {
    if (scene.type !== 'illustration' || scene.closeup !== true ||
        scene.paragraphStartIdx >= plan.endIdx || scene.paragraphEndIdx <= plan.startIdx) continue;
    if (deferred.has(scene.id)) continue;
    const version = plan.closeupVersions?.[scene.id];
    if (version === undefined || scene.promptStatus !== 'approved' || version !== scene.promptVersion ||
        !scene.prompt.trim()) return false;
  }
  return true;
}

export function hasReadingCharacterApproval(project: Project, character: Character): boolean {
  const plan = readingPlanOf(project);
  return plan.status === 'approved' && !character.visualDesign.pendingPortraitReview && character.visualDesign.status === 'approved' &&
    plan.designVersions[character.id] === character.visualDesign.version &&
    !readingCharacterProblem(project, character, plan.startIdx, plan.endIdx);
}

export function approveReadingCharacter(project: Project, characterId: string): Project {
  if (!hasApprovedReadingPlan(project)) throw new Error('请先确认当前阅读计划。');
  const plan = readingPlanOf(project);
  const character = selectReadingCharacters(project, plan.startIdx, plan.endIdx).find(item => item.id === characterId);
  if (!character) throw new Error('该角色不在当前阅读计划的选角范围内。');
  const problem = readingCharacterProblem(project, character, plan.startIdx, plan.endIdx);
  if (problem) throw new Error(problem.reason);
  const approved = approveCharacterDesign(project, characterId);
  return withReadingPlan(approved, { ...plan, designVersions: { ...plan.designVersions, [characterId]: character.visualDesign.version } });
}

export function setReadingPaused(project: Project, paused: boolean): Project {
  const plan = readingPlanOf(project);
  if (plan.paused === paused) return project;
  return touch({ ...project, readingPlan: { ...plan, paused } });
}

// ---------------------------------------------------------------------------
// Asset queue
// ---------------------------------------------------------------------------

function hasApprovedBase(project: Project, character: Character): boolean {
  return !!resolveApprovedBase(project, character);
}

function sceneImageShouldBeAvoided(project: Project, scene: Scene): boolean {
  return !!getReadableSceneImage(project, scene);
}

export function continuousFullArt(project: Project) {
  return project.readingMode === 'continuous' && project.continuousArt === 'all';
}

export type ArtZone = 'current' | 'nearby' | 'ahead' | 'backlog';
export interface ScheduledArt { target: ImageTarget; zone: ArtZone; waitFor?: string[] }

export function getReadingAssetQueue(project: Project, startIdx?: number, endIdx?: number, references=false): ImageTarget[] {
  return getReadingAssetSchedule(project, startIdx, endIdx,'reading',references).map(item => item.target);
}

// The 20-paragraph window sets priority, not the extent of an opted-in continuous plan.
// An explicit end is always a strict range query (e.g. the currently visible page).
export function getReadingAssetSchedule(project: Project, startIdx?: number, endIdx?: number,
  purpose: 'reading' | 'repair' = 'reading', references=false): ScheduledArt[] {
  const plan = readingPlanOf(project);
  if (plan.status !== 'approved' || !hasApprovedReadingPlan(project)) return [];
  if (project.readingMode === 'text') return [];
  const production = project.readingMode === 'production';
  if (production && (plan.startIdx !== 0 || plan.endIdx !== project.novel.paragraphs.length)) return [];
  const planEnd = plan.endIdx;
  const planStart = plan.startIdx;

  let windowStart = startIdx === undefined ? project.readingProgress.paragraphIdx : Math.trunc(startIdx);
  if (!Number.isFinite(windowStart)) windowStart = planStart;
  windowStart = Math.min(Math.max(windowStart, planStart), planEnd - 1);
  let windowEnd = endIdx === undefined
    ? Math.min(planEnd, windowStart + READING_QUEUE_DEFAULT_PARAGRAPHS)
    : Math.trunc(endIdx);
  if (!Number.isFinite(windowEnd)) windowEnd = Math.min(planEnd, windowStart + READING_QUEUE_DEFAULT_PARAGRAPHS);
  windowEnd = Math.min(Math.max(windowEnd, windowStart + 1), planEnd);
  if (windowStart >= windowEnd) return [];

  const queue: ImageTarget[] = [];
  const groups = new Map<string, number>();
  const scenePositions = new Map<string, number>();
  const sceneWeight = new Map<string,number>();
  const seen = new Set<string>();
  const targetKey = (target: ImageTarget) => JSON.stringify([
    target.type, target.id, target.kind ?? '', target.expression ?? '', target.pose ?? '', target.reference ?? ''
  ]);
  const push = (target: ImageTarget, group: number) => {
    const key = targetKey(target);
    if (seen.has(key)) return;
    seen.add(key);
    groups.set(key, group);
    queue.push(target);
  };

  const explicitWindow = endIdx !== undefined;
  const continuous = continuousFullArt(project);
  const imageEnd = !explicitWindow && (production || continuous) ? planEnd : windowEnd;
  const backgroundEnd = !explicitWindow && !project.readingMode ? planEnd : imageEnd;
  const directed=directionIndex(project);
  const nearby=new Set(directed?.spans.flatMap(s=>s.sceneId && s.to>windowStart && s.from<windowEnd ? [s.sceneId] : []));
  const backgroundCandidates = requiredReadingBackgrounds(
    project, explicitWindow ? windowStart : planStart, backgroundEnd
  ).sort((a, b) => Number(a.paragraphEndIdx <= windowStart) - Number(b.paragraphEndIdx <= windowStart) ||
    a.paragraphStartIdx - b.paragraphStartIdx || a.id.localeCompare(b.id));
  const queuedVariants = new Set<string>();
  let backgroundCoverage = 0;
  for (const scene of backgroundCandidates) {
    if (plan.sceneVersions[scene.id] !== scene.promptVersion) continue;
    const frame = sceneNarrativeFrame(project, scene);
    if (frame === 'mentioned' || (frame !== 'current' && !hasFrameBackgroundEvidence(project, scene))) continue;
    const ahead = nearby.has(scene.id) || scene.paragraphEndIdx > windowStart;
    const inWindow = nearby.has(scene.id) || (ahead && scene.paragraphStartIdx < windowEnd);
    if (scene.imageReplacementReviewRequired) continue;
    if (sceneImageShouldBeAvoided(project, scene)) {
      if (ahead) backgroundCoverage++;
      continue;
    }
    if (!scene.prompt.trim() || scene.promptStatus !== 'approved') continue;
    if (getScenePromptBlockReason(project, scene.id)) continue;
    const variantId = deriveBackgroundIdentity(project, scene)?.variantId;
    if (variantId) {
      const variant = `${frame}:${variantId}`;
      // Reading can display one variant for several scenes. A repair scan needs
      // each empty card; the image service can still reuse a compatible donor.
      if (purpose === 'reading' && queuedVariants.has(variant)) continue;
      queuedVariants.add(variant);
    }
    const priorityGroup = inWindow ? 0 : ahead ? (!production && backgroundCoverage < READING_BACKGROUND_RUNWAY ? 2 : 5) : 6;
    push({ type: 'scene', id: scene.id, kind: 'base' }, priorityGroup);
    scenePositions.set(scene.id, scene.paragraphStartIdx);
    // Keep nearby pages in reading order. Among distant settings in the
    // same prefetch window, prioritize substantial locations over brief inserts.
    sceneWeight.set(scene.id, Math.min(30,scene.paragraphEndIdx-scene.paragraphStartIdx) +
      (scene.settingRole==='establish' || scene.settingRole==='restore' ? 5 : 0));
    if (ahead) backgroundCoverage++;
  }

  // 快速翻页不能丢弃已经授权的早期任务。显式指定结束位置时仍严格限制范围。
  const catchUpStart = explicitWindow ? windowStart : planStart;
  const closeups = project.scenes.filter(scene => scene.type === 'illustration' && scene.closeup === true &&
    scene.paragraphStartIdx < imageEnd && scene.paragraphEndIdx > catchUpStart)
    .sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx || a.id.localeCompare(b.id));
  let cgTimeline: ReturnType<typeof compileSceneTimeline> | undefined;
  const waits = new Map<string,string[]>();
  const appearances = new Map<string,number[]>();
  for (const scene of closeups) {
    if (scene.imageReplacementReviewRequired) continue;
    if (sceneImageShouldBeAvoided(project, scene)) continue;
    const version = plan.closeupVersions?.[scene.id];
    if (version === undefined || version !== scene.promptVersion) continue;
    if (!scene.prompt.trim() || scene.promptStatus !== 'approved') continue;
    if (getScenePromptBlockReason(project, scene.id)) continue;
    push({ type: 'scene', id: scene.id, kind: 'base' }, scene.paragraphStartIdx >= windowEnd ? 5 : scene.paragraphEndIdx > windowStart ? 1 : 4);
    scenePositions.set(scene.id, scene.paragraphStartIdx);
    if (references) {
      const roles=referenceRoles(project,scene);
      const dependencies=roles.map(r=>r.characterId);
      if (scene.cgBackground===undefined) cgTimeline ??= compileSceneTimeline(project);
      const bg=shotBackground(project,scene,cgTimeline);
      if (bg) dependencies.push(bg.id);
      waits.set(scene.id,dependencies);
      for (const role of roles) {
        if (role.importance!=='primary') continue;
        if (!appearances.has(role.characterId)) appearances.set(role.characterId,[]);
        appearances.get(role.characterId)!.push(scene.paragraphStartIdx);
      }
    }
  }

  // Enrollment and approval still cover the complete cast. Charge for a
  // portrait for speakers or visible leads of authorized reference-enabled shots.
  const missing = project.characters.filter(c=>plan.designVersions[c.id] !== undefined && !c.readingRole?.photo && !hasApprovedBase(project,c));
  const uses = missing.length ? portraitDemand(project,catchUpStart,imageEnd) : null;
  const firstUse = new Map<string, number>();
  const speakers = new Set<string>();
  for (const character of missing) {
    const pages = [...uses?.get(character.id)?.pages ?? [], ...appearances.get(character.id) ?? []].sort((a,b)=>a-b);
    if (!pages?.length || !hasReadingCharacterApproval(project, character)) continue;
    const next = pages.find(i => i >= windowStart);
    const first = next ?? pages[0];
    firstUse.set(character.id, first);
    if (first === windowStart) speakers.add(character.id);
    push({ type:'character', id:character.id, kind:'base' },
      next === undefined ? 4 : first === windowStart ? 0 : first < windowEnd ? 3 : 5);
  }
  const position = (target: ImageTarget) => target.type === 'scene'
    ? Math.max(windowStart, scenePositions.get(target.id) ?? windowStart)
    : firstUse.get(target.id) ?? windowStart;
  const priority = (target: ImageTarget) => target.type === 'scene' ? 0 : speakers.has(target.id) ? 1 : 2;
  const group = (target: ImageTarget) => groups.get(targetKey(target)) ?? 0;
  const zone = (target: ImageTarget): ArtZone => {
    const rank = group(target);
    if (rank === 4 || rank === 6) return 'backlog';
    if (rank === 2 || rank === 5) return 'ahead';
    return position(target) === windowStart ? 'current' : 'nearby';
  };
  const order: Record<ArtZone, number> = { current: 0, nearby: 1, ahead: 2, backlog: 3 };
  const layer = (target: ImageTarget) => target.type === 'scene'
    ? group(target) === 1 ? 2 : 0
    : speakers.has(target.id) ? 1 : 3;
  const rank = (target:ImageTarget) => {
    const pos=position(target);
    const weight=sceneWeight.get(target.id);
    if (!weight || zone(target)!=='ahead' || pos<windowEnd) return pos;
    const bucket=Math.floor((pos-windowEnd)/READING_QUEUE_DEFAULT_PARAGRAPHS);
    return windowEnd+bucket*READING_QUEUE_DEFAULT_PARAGRAPHS+(36-weight)/37;
  };
  queue.sort((a, b) => continuous
    ? order[zone(a)] - order[zone(b)] || rank(a)-rank(b) || position(a) - position(b) || layer(a) - layer(b)
    : group(a) - group(b) || position(a) - position(b) || priority(a) - priority(b));
  // Preserve every background and closeup slot and keep the active page and backlog isolated.
  if (uses) {
    const scores = portraitPriorities(uses,windowStart);
    const slots=new Map<string,number[]>();
    queue.forEach((target,i)=>{
      if (target.type!=='character') return;
      const key=zone(target);
      if (!slots.has(key)) slots.set(key,[]);
      slots.get(key)!.push(i);
    });
    for (const indices of slots.values()) {
      const ranked=indices.map(i=>queue[i]).sort((a,b)=>scores.get(b.id)!-scores.get(a.id)!);
      indices.forEach((i,k)=>queue[i]=ranked[k]);
    }
  }
  if (!waits.size) return queue.map(target => ({ target, zone: zone(target) }));
  // Only move existing, authorized jobs forward. A missing or failed dependency
  // does not block other shots, nor trigger an unapproved extra generation.
  const ordered:ScheduledArt[]=[];
  const pending = new Map(queue.map(t=>[t.id,t]));
  function add(target:ImageTarget,area:ArtZone) {
    if (!pending.delete(target.id)) return;
    const waitFor=waits.get(target.id);
    for (const id of waitFor ?? []) {
      const dep=pending.get(id);
      if (dep) add(dep,area);
    }
    ordered.push({target,zone:area,...(waitFor && {waitFor})});
  }
  for (const target of queue) add(target,zone(target));
  return ordered;
}

function explicitlyUnknownRange(project: Project, start: number, end: number): boolean {
  const intervals = project.analysisHistory.filter(item => item.success && item.sceneDisposition === 'unknown')
    .sort((a, b) => a.chunkStartIdx - b.chunkStartIdx);
  let covered = start;
  for (const item of intervals) {
    if (item.chunkStartIdx > covered) break;
    covered = Math.max(covered, item.chunkEndIdx);
    if (covered >= end) return true;
  }
  return false;
}

/** Bind approved reusable background bytes before selecting another model task. */
export function adoptReusableReadingBackgrounds(project: Project, profile: string): { project: Project; hits: number } {
  const plan = readingPlanOf(project);
  if (plan.paused || !hasApprovedReadingPlan(project)) return { project, hits: 0 };
  let current = project;
  let hits = 0;
  if (project.readingMode === 'text') return { project, hits };
  const end = project.readingMode && project.readingMode !== 'production' && !continuousFullArt(project)
    ? Math.min(plan.endIdx, project.readingProgress.paragraphIdx + READING_QUEUE_DEFAULT_PARAGRAPHS) : plan.endIdx;
  for (const scene of requiredReadingBackgrounds(project, plan.startIdx, end)) {
    if (plan.sceneVersions[scene.id] !== scene.promptVersion) continue;
    const frame = sceneNarrativeFrame(current, scene);
    if (frame === 'mentioned' || (frame !== 'current' && !hasFrameBackgroundEvidence(current, scene))) continue;
    if (getReadableSceneImage(current, scene)) continue;
    const match = findReusableSceneBackground(current, scene.id, profile);
    if (!match) continue;
    const target = { type: 'scene', id: scene.id, kind: 'base' } as const;
    const asset = createGeneratedAsset(current, target, match.dataUrl, match.asset.meta?.prompt ?? '');
    if (!asset.meta) continue;
    asset.meta.backgroundVariantKey = deriveBackgroundIdentity(current, scene)?.variantId;
    asset.meta.generationProfile = profile;
    asset.meta.reusedFromSceneId = match.sceneId;
    asset.meta.promptTemplateVersion = match.asset.meta?.promptTemplateVersion;
    current = acceptReadingAsset(current, target, {
      asset, dataUrl: match.dataUrl, projectId: project.id, targetId: scene.id,
      contextToken: getGenerationContext(current, target), kind: 'base',
      promptVersion: scene.promptVersion, styleVersion: current.visualStyle.version
    });
    hits++;
  }
  return { project: current, hits };
}

/** 失败追踪/去重使用的确定性任务键：目标 + 当前生成上下文。 */
export function getReadingTaskKey(project: Project, target: ImageTarget): string {
  const normalized = normalizeImageTarget(target);
  const context = getGenerationContext(project, normalized);
  return `rtask1:${normalized.type}:${normalized.id}:${normalized.kind}:${normalized.expression ?? '-'}:${normalized.pose ?? '-'}:${normalized.reference ?? '-'}|${context}`;
}

// ---------------------------------------------------------------------------
// Plan-authorized automatic image adoption
// ---------------------------------------------------------------------------

function markSceneApprovalMode(project: Project, sceneId: string): Project {
  return {
    ...project,
    scenes: project.scenes.map(scene => scene.id === sceneId && scene.image
      ? {
          ...scene,
          image: {
            ...scene.image,
            meta: scene.image.meta
              ? { ...scene.image.meta, approvalMode: 'reading-plan' as const }
              : scene.image.meta
          }
        }
      : scene)
  };
}

function markCharacterApprovalMode(project: Project, characterId: string): Project {
  return {
    ...project,
    characters: project.characters.map(character => {
      const base = character.basePortrait;
      if (character.id !== characterId || !base?.meta) return character;
      return { ...character, basePortrait: { ...base, meta: { ...base.meta, approvalMode: 'reading-plan' as const } } };
    })
  };
}

/**
 * 采用一张由一次阅读计划确认所授权的自动生成图片。
 * 仍然复用既有 applyGeneratedAsset + confirm* 的全套过期保护，成功后标记 approvalMode。
 */
export function acceptReadingAsset(
  project: Project,
  target: ImageTarget,
  result: {
    dataUrl: string;
    projectId: string;
    targetId: string;
    contextToken: string;
    kind: string;
    expression?: ExpressionType;
    pose?: string;
    asset: VisualAsset;
    [key: string]: unknown;
  }
): Project {
  const plan = readingPlanOf(project);
  if (plan.status !== 'approved' || !hasApprovedReadingPlan(project)) {
    throw new Error('当前阅读计划尚未确认或已失效，不能自动采用图片。');
  }
  const normalized = normalizeImageTarget(target);
  if (normalized.type === 'scene') {
    const scene = project.scenes.find(item => item.id === normalized.id);
    if (!scene || scene.paragraphStartIdx >= plan.endIdx || scene.paragraphEndIdx <= plan.startIdx) {
      throw new Error('该场景不在已确认的阅读准备范围内。');
    }
    if (scene.type === 'illustration') {
      if (scene.closeup !== true) throw new Error('手工剧情 CG 需要在场景页逐张确认。');
      const version = plan.closeupVersions?.[scene.id];
      if (version === undefined) throw new Error('该特写未包含在已确认的阅读计划中。');
      if (scene.promptStatus !== 'approved' || version !== scene.promptVersion) {
        throw new Error('该特写的提示词在确认后发生变化，不能自动采用旧图片。');
      }
      const problem = getScenePromptBlockReason(project, scene.id);
      if (problem) throw new Error(`特写计划不可用：${problem}`);
    } else {
      if (scene.imageReplacementReviewRequired) {
        const source = result.asset.meta?.reusedFromSceneId;
        const replacement = source && findReusableSceneBackground(project, scene.id, result.asset.meta?.generationProfile);
        if (!replacement || replacement.sceneId !== source || replacement.dataUrl !== result.dataUrl) {
          throw new Error('此场景的原图已标记异常。请从场景页生成一张候选图并确认。');
        }
      }
      if (plan.sceneVersions[scene.id] === undefined) {
        throw new Error('该场景未包含在已确认的阅读计划中。');
      }
      if (getScenePromptBlockReason(project, scene.id)) {
        throw new Error('该场景缺少可信的纯环境背景计划；背景只展示环境，人物通过立绘显示。请重新准备当前窗口。');
      }
      if (plan.sceneKeys[scene.id] !== sceneBackgroundKeyDigest(scene)) {
        throw new Error('该场景的环境数据或背景提示词在确认后发生变化，不能自动采用旧图片。');
      }
    }
  } else {
    if (normalized.kind === 'expression') throw new Error('角色表情生成已暂停。');
    if (normalized.kind !== 'base') {
      throw new Error('阅读计划只自动采用角色基准立绘，参考图和姿态请在作品编辑中处理。');
    }
    if (plan.designVersions[normalized.id] === undefined) {
      throw new Error('该角色未包含在已确认的阅读计划中。');
    }
    const character = selectReadingCharacters(project, plan.startIdx, plan.endIdx).find(item => item.id === normalized.id);
    if (!character) {
      throw new Error('该角色不在已确认的阅读准备范围内。');
    }
    if (!hasReadingCharacterApproval(project, character)) {
      throw new Error('该角色的当前立绘需要重新确认，不能自动采用旧图片。');
    }
  }

  const applied = applyGeneratedAsset(project, normalized, result as Parameters<typeof applyGeneratedAsset>[2]);
  if (normalized.type === 'scene') {
    const confirmed = confirmSceneAsset(applied, normalized.id);
    return touch(markSceneApprovalMode(confirmed, normalized.id));
  }
  const confirmed = confirmCharacterAsset(applied, normalized.id, 'base');
  return touch(markCharacterApprovalMode(confirmed, normalized.id));
}
