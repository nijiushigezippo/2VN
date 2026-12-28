import { deriveBackgroundIdentity, legacyBackgroundIdentity } from './background-reuse';
import { idToIndex } from './novel-parser';
import {
  detectedGroundedDarkness,
  groundedNarrativeText,
  resolvePresentationBackground,
  sceneEvidenceRevealed,
  exactSourceQuoteEnd,
  presentationSceneFrame,
  secondarySceneCovers,
  type PresentationBackgroundScope
} from './presentation-scene';
import {
  sceneBackgroundContentKey,
  sceneEnvironmentOf
} from './scene-environment';
import { sceneAssetIssue } from './scene-asset-quality';
import { assetSourceFingerprint } from './portrait-cutout';
import { isValidDataImageUrl } from './url-utils';
import { getApprovedSceneImages, getReadableSceneImage } from './visual-workflow';
import { activeWorld } from './worldbible';
import type {
  AssetRevealMetadata,
  Project,
  Scene,
  VisualAsset,
  VisualFact
} from './schema';

export type AtmospherePresentation = 'neutral' | 'snow' | 'rain' | 'night' | 'fog' | 'darkness';

export interface BackgroundPresentationCandidate {
  scene: Scene;
  asset: VisualAsset;
}

export interface BackgroundPresentation {
  scope: PresentationBackgroundScope;
  candidates: BackgroundPresentationCandidate[];
  atmosphere: AtmospherePresentation;
  intentionalBlank: boolean;
  diagnostic: string | null;
  weatherOverlay: 'snow' | 'rain' | null;
}

export interface AssetRevealDecision {
  allowed: boolean;
  reason: string | null;
  /** manual：人工审阅的资产内容事实；legacy：仅能退回整个场景证据保守判断。 */
  metadata: 'manual' | 'legacy';
  safeToShowAtOffset: number | null;
}

// ---------- 资产揭露门 ----------

function validParagraph(project: Project, paragraphId: string) {
  const paragraph = project.novel.paragraphs[idToIndex(paragraphId)];
  return paragraph?.id === paragraphId ? paragraph : null;
}

function legacyRevealDecision(
  project: Project,
  scene: Scene,
  sourceEnd: number,
  reason: string | null
): AssetRevealDecision {
  if (!sceneEvidenceRevealed(project, scene, sourceEnd)) {
    return {
      allowed: false,
      reason: reason ?? '场景原文证据尚未全部揭露，旧资产不能提前展示。',
      metadata: 'legacy',
      safeToShowAtOffset: null
    };
  }
  return { allowed: true, reason: null, metadata: 'legacy', safeToShowAtOffset: null };
}

/**
 * 判断某张具体图片在当前 `sourceEnd` 是否允许展示。
 *
 * 可信顺序只有两种：
 * 1. 与该资产 ID + 图片字节指纹绑定、且已完成人工审阅的 visualFacts；
 * 2. 无新元数据的旧资产，退回“整个场景的原文证据都已揭露”的保守规则。
 *
 * 生成提示词、AI 的视觉建议、场景 evidenceRefs 本身都不是图片内容证明；
 * 未绑定/损坏的人工元数据也不会自动放行。
 */
function ownRevealDecision(
  project: Project,
  scene: Scene,
  asset: VisualAsset,
  sourceEnd: number
): AssetRevealDecision {
  const meta = asset.meta;
  const reveal = meta?.reveal;
  if (!reveal || reveal.reviewStatus !== 'manual') {
    return legacyRevealDecision(project, scene, sourceEnd,
      reveal ? '旧版/未完成的人工审阅元数据不可用于提前展示，按场景证据保守判断。' : null);
  }
  if (!meta || meta.status !== 'approved' || meta.styleVersion !== project.visualStyle.version) {
    return {
      allowed: false,
      reason: '资产未采用或不是当前风格版本，不能展示。',
      metadata: 'manual',
      safeToShowAtOffset: reveal.safeToShowAtOffset ?? null
    };
  }
  const digest = assetFingerprint(asset);
  if (!reveal.reviewedAssetId || reveal.reviewedAssetId !== meta.id ||
      !reveal.reviewedAssetDigest || reveal.reviewedAssetDigest !== digest) {
    return legacyRevealDecision(project, scene, sourceEnd,
      '人工审阅元数据没有绑定到当前图片 ID/字节，不能用于提前展示。');
  }

  const evidenceEnds: number[] = [];
  for (const fact of reveal.visualFacts) {
    const ends = visualFactEvidenceEnds(project, fact);
    if (!ends) {
      return { allowed: false, reason: '图片的视觉事实缺少可唯一定位的原文证据。',
        metadata: 'manual', safeToShowAtOffset: reveal.safeToShowAtOffset ?? null };
    }
    evidenceEnds.push(...ends);
  }

  const explicit = reveal.safeToShowAtOffset;
  const derived = evidenceEnds.length ? Math.max(...evidenceEnds) : null;
  if (derived === null && typeof explicit === 'number') {
    return legacyRevealDecision(project, scene, sourceEnd, '图片没有可验证的人工审核事实，按场景证据保守判断。');
  }
  if (explicit === null || derived === null) {
    return {
      allowed: false,
      reason: '图片缺少已审阅的安全揭露位置，保持等待人工确认。',
      metadata: 'manual',
      safeToShowAtOffset: null
    };
  }
  if (typeof explicit === 'number' && (!Number.isInteger(explicit) || explicit < 0 || explicit > project.novel.fullText.length)) {
    return {
      allowed: false,
      reason: '图片的安全揭露位置无效，保持等待人工确认。',
      metadata: 'manual',
      safeToShowAtOffset: null
    };
  }
  const safe = Math.max(explicit ?? derived, derived);
  if (sourceEnd < safe) {
    return {
      allowed: false,
      reason: '该图片包含尚未揭露的视觉事实，当前进度不能展示。',
      metadata: 'manual',
      safeToShowAtOffset: safe
    };
  }
  return { allowed: true, reason: null, metadata: 'manual', safeToShowAtOffset: safe };
}

/** Rebinding reused bytes to another occurrence cannot shorten their reveal limit. */
export function assetRevealDecision(project: Project, scene: Scene, asset: VisualAsset, sourceEnd: number): AssetRevealDecision {
  // 自动特写是按"当前段落正在被阅读"选出的插入画面，不要求同一段的引文
  // 在段落开头之前就已经读完；否则特写会永远错过它所属的那一段。
  if (scene.closeup === true && asset.meta?.status === 'approved') {
    const paragraphStart = project.novel.paragraphs[scene.paragraphStartIdx]?.start ?? 0;
    if (sourceEnd >= paragraphStart) {
      return { allowed: true, reason: null, metadata: 'legacy', safeToShowAtOffset: paragraphStart };
    }
  }
  let decision = ownRevealDecision(project, scene, asset, sourceEnd);
  const seen = new Set([scene.id]);
  let donorId = asset.meta?.reusedFromSceneId;
  while (decision.allowed && donorId) {
    const donor = project.scenes.find(item => item.id === donorId);
    const original = donor && [donor.image, ...donor.imageArchive].find(item =>
      item?.meta?.status === 'approved' && item.dataUrl === asset.dataUrl);
    if (!donor || !original || seen.has(donor.id)) {
      return { ...decision, allowed: false, reason: '复用图片的原始揭露依据需要重新确认。' };
    }
    seen.add(donor.id);
    const inherited = ownRevealDecision(project, donor, original, sourceEnd);
    if (!inherited.allowed) return inherited;
    if ((inherited.safeToShowAtOffset ?? -1) > (decision.safeToShowAtOffset ?? -1)) decision = inherited;
    donorId = original.meta?.reusedFromSceneId;
  }
  return decision;
}

// ---------- 候选资产 ----------

export function backgroundSceneRelevance(
  project: Project, scope: PresentationBackgroundScope, scene: Scene, sourceOffset?: number
): { allowed: boolean; reason: string | null } {
  if (scope.directed && scope.scene?.id===scene.id) return {allowed:true,reason:null};
  if (presentationSceneFrame(project, scene) !== 'current') {
    return { allowed: false, reason: '背景属于转述、回忆、梦境或提及的地点。' };
  }
  const current = scope.scene;
  if (!current || scope.intentionalBlank || scope.undetermined) {
    return { allowed: false, reason: '当前镜头没有可确认的地点。' };
  }
  if (current.id === scene.id) return { allowed: true, reason: null };
  const activeIdentity = deriveBackgroundIdentity(project, current, sourceOffset);
  const candidateIdentity = deriveBackgroundIdentity(project, scene, sourceOffset);
  if (activeIdentity && candidateIdentity && activeIdentity.variantId === candidateIdentity.variantId) {
    return { allowed: true, reason: null };
  }
  return { allowed: false, reason: '背景与当前镜头的地点或视觉状态不一致。' };
}

const fingerprints = new WeakMap<VisualAsset, { dataUrl: string; value: string }>();

function assetFingerprint(asset: VisualAsset): string {
  const cached = fingerprints.get(asset);
  if (cached?.dataUrl === asset.dataUrl) return cached.value;
  const value = assetSourceFingerprint(asset.dataUrl);
  fingerprints.set(asset, { dataUrl: asset.dataUrl, value });
  return value;
}

function uniqueAssets(assets: readonly (VisualAsset | null | undefined)[]): VisualAsset[] {
  const seen = new Set<string>();
  const output: VisualAsset[] = [];
  for (const asset of assets) {
    if (!asset) continue;
    const fingerprint = assetFingerprint(asset);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    output.push(asset);
  }
  return output;
}

function activeSceneCandidates(
  project: Project,
  scope: PresentationBackgroundScope,
  scene: Scene,
  sourceEnd: number,
  blocked: string[]
): BackgroundPresentationCandidate[] {
  const relevance = backgroundSceneRelevance(project, scope, scene);
  if (!relevance.allowed) {
    if (relevance.reason) blocked.push(relevance.reason);
    return [];
  }
  // Older projects may have approved the scene and its style before images
  // carried their own metadata. These local assets still use the full evidence gate.
  const legacy = project.visualStyle.status === 'approved' && scene.promptStatus === 'approved'
    ? getReadableSceneImage(project, scene) : null;
  const assets = uniqueAssets([...getApprovedSceneImages(project, scene), legacy]);
  if (!assets.length) {
    blocked.push('当前场景暂无已采用或可读取的背景图。');
    return [];
  }
  const candidates: BackgroundPresentationCandidate[] = [];
  for (const asset of assets) {
    if (sceneAssetIssue(project, asset) || !isValidDataImageUrl(asset.dataUrl)) {
      blocked.push('场景图已被标记异常或图片数据无效。');
      continue;
    }
    const decision = assetRevealDecision(project, scene, asset, sourceEnd);
    if (decision.allowed) candidates.push({ scene, asset });
    else if (decision.reason) blocked.push(decision.reason);
  }
  return candidates;
}

function normalizedLocationName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s，。；、,.：:;！？!?“”「」]/gu, '');
}

function donorAssets(
  project: Project,
  recipient: Scene,
  donor: Scene,
  recipientIdentity: ReturnType<typeof deriveBackgroundIdentity>,
  sourceOffset: number
): VisualAsset[] {
  if (!recipientIdentity) return [];
  const donorIdentity = deriveBackgroundIdentity(project, donor, sourceOffset);
  if (!donorIdentity || donorIdentity.locationId !== recipientIdentity.locationId ||
      normalizedLocationName(donorIdentity.locationName) !== normalizedLocationName(recipientIdentity.locationName)) {
    return [];
  }
  return getApprovedSceneImages(project, donor).filter(asset => {
    if (!isValidDataImageUrl(asset.dataUrl)) return false;
    if (asset.meta?.backgroundVariantKey) {
      // Variant equality already includes location, style and exact visual content.
      if (!activeWorld(project)) return asset.meta.backgroundVariantKey === recipientIdentity.variantId;
      return donorIdentity.variantId === recipientIdentity.variantId &&
        (asset.meta.backgroundVariantKey === recipientIdentity.variantId ||
          asset.meta.backgroundVariantKey === deriveBackgroundIdentity(project, donor)?.variantId ||
          asset.meta.backgroundVariantKey === legacyBackgroundIdentity(project, donor)?.variantId);
    }
    // Old images still need current approval and independently equal visual inputs.
    return donorIdentity.variantId === recipientIdentity.variantId &&
      sceneBackgroundContentKey(donor) === sceneBackgroundContentKey(recipient);
  });
}

/** Try compatible images after local candidates, including after a decode failure. */
function donorCandidates(
  project: Project,
  scope: PresentationBackgroundScope,
  recipient: Scene,
  sourceEnd: number,
  blocked: string[]
): BackgroundPresentationCandidate[] {
  if (project.visualStyle.status !== 'approved' || recipient.imageReplacementReviewRequired) return [];
  const identity = deriveBackgroundIdentity(project, recipient, sourceEnd);
  if (!identity) return [];
  const order = project.scenes
    .filter(donor => donor.type === 'background' && donor.id !== recipient.id &&
      donor.paragraphStartIdx <= recipient.paragraphStartIdx)
    .slice()
    .sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx);
  const candidates: BackgroundPresentationCandidate[] = [];
  for (const donor of order) {
    if (!backgroundSceneRelevance(project, scope, donor, sourceEnd).allowed) continue;
    for (const asset of donorAssets(project, recipient, donor, identity, sourceEnd)) {
      const decision = assetRevealDecision(project, donor, asset, sourceEnd);
      if (decision.allowed) candidates.push({ scene: donor, asset });
      else if (decision.reason) blocked.push(decision.reason);
    }
  }
  return candidates;
}

// ---------- 氛围 ----------

const NEGATION_PREFIX = /(?:没有|没|不曾|从未|未曾|并非|不是|不|未|无)[^，。；,.;!?！？]{0,4}$/u;

const SNOW = /下(?:起|了|着)?(?:大|小|鹅毛)?雪|雪(?:花|片|幕|粒)|飘(?:着)?雪|大雪|小雪|积雪|风雪|鹅毛大雪/u;
const RAIN = /下(?:起|了|着)?(?:大|小|暴|细|阵)?雨|雨(?:水|滴|幕|声|点)|大雨|小雨|暴雨|细雨|阵雨|雨夜/u;
const FOG = /浓雾|大雾|雾气|雾蒙蒙|起雾|白雾|雾中|弥漫着雾/u;
const NIGHT = /夜晚|夜色|入夜|天黑|深夜|夜幕|月光|星空|夜空|月色|一片漆黑|漆黑一片/u;

function matches(text: string, pattern: RegExp): boolean {
  const global = new RegExp(pattern.source, `${pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`}`);
  let match: RegExpExecArray | null;
  while ((match = global.exec(text)) !== null) {
    const prefix = text.slice(Math.max(0, match.index - 8), match.index);
    if (!NEGATION_PREFIX.test(prefix)) return true;
    if (match[0].length === 0) global.lastIndex++;
  }
  return false;
}

/** 只按旁白文本判断氛围；对白中的“下雪了”不是环境证据。 */
export function detectNarrativeAtmosphere(text: string): AtmospherePresentation | null {
  if (matches(text, SNOW)) return 'snow';
  if (matches(text, RAIN)) return 'rain';
  if (matches(text, FOG)) return 'fog';
  if (matches(text, NIGHT)) return 'night';
  return null;
}

function sceneEnvironmentText(scene: Scene): string {
  const environment = sceneEnvironmentOf(scene);
  return [
    environment.description,
    environment.layout,
    environment.camera,
    environment.ambient,
    environment.timeOfDay,
    environment.lighting,
    environment.weather,
    ...environment.materials,
    ...environment.inferredAdditions
  ].filter(value => value.trim().length > 0).join('\n');
}

const INDOOR_MARKERS = /室内|屋内|屋里|房间|卧室|寝室|客房|病房|客厅|书房|教室|办公室|会议室|厨房|浴室|洗手间|走廊|地下室|仓库|车厢|电梯|楼梯|大厅|店员|店铺|图书馆|博物馆|礼堂|教堂|医院|学校/u;
const OUTDOOR_MARKERS = /室外|户外|屋外|野外|街道|街上|小路|路上|道路|巷子|巷口|院子|庭院|院落|广场|公园|山林|树林|森林|河边|湖边|海边|田野|屋顶|天台|阳台|门口|门前/u;

function sceneIsIndoor(scene: Scene | null): boolean {
  if (!scene) return false;
  const text = [
    scene.location,
    scene.locationCanonicalName ?? '',
    ...(scene.locationAliases ?? []),
    sceneEnvironmentText(scene)
  ].join('\n');
  if (!INDOOR_MARKERS.test(text)) return false;
  // 阳台/庭院/门前也常与“房间/屋子”同句出现；有明确室外锚点时按室外处理。
  return !OUTDOOR_MARKERS.test(text);
}

function recentNarration(project: Project, paragraphIndex: number, sourceEnd: number): string[] {
  const parts: string[] = [];
  const from = Math.max(0, paragraphIndex - 2);
  for (let index = from; index <= paragraphIndex; index++) {
    const paragraph = project.novel.paragraphs[index];
    if (!paragraph || secondarySceneCovers(project, index)) continue;
    const localEnd = index === paragraphIndex
      ? Math.max(0, Math.min(paragraph.text.length, sourceEnd - paragraph.start))
      : paragraph.text.length;
    const narration = groundedNarrativeText(paragraph.text, localEnd);
    if (narration.trim()) parts.push(narration);
  }
  return parts.flatMap(part => part.split(/[。！？；\n]+/u)).reverse();
}

export function currentParagraphDarkness(project: Project, paragraphIndex: number, sourceEnd: number): boolean {
  const paragraph = project.novel.paragraphs[paragraphIndex];
  if (!paragraph || secondarySceneCovers(project, paragraphIndex)) return false;
  const localEnd = Math.max(0, Math.min(paragraph.text.length, sourceEnd - paragraph.start));
  return detectedGroundedDarkness(paragraph.text, localEnd);
}

function resolveAtmosphere(
  project: Project,
  scope: PresentationBackgroundScope,
  paragraphIndex: number,
  sourceEnd: number
): { atmosphere: AtmospherePresentation; weatherBlockedByIndoor: boolean } {
  const narrative = recentNarration(project, paragraphIndex, sourceEnd);
  let local: AtmospherePresentation | null = null;
  for (const clause of narrative) {
    if (matches(clause, /[雨雪](?:已经|渐渐|终于)?停(?:了|下|息)|雨过天晴|浓雾(?:散去|散开)|天亮了/u)) {
      local = 'neutral';
      break;
    }
    local = detectNarrativeAtmosphere(clause);
    if (local) break;
  }
  let atmosphere: AtmospherePresentation = local ?? 'neutral';
  if (!local && scope.scene && sceneEvidenceRevealed(project, scope.scene, sourceEnd)) {
    atmosphere = detectNarrativeAtmosphere(sceneEnvironmentText(scope.scene)) ?? 'neutral';
  }
  const latestNarration = narrative.find(part => part.trim()) ?? '';
  const indoors = sceneIsIndoor(scope.scene) || (!scope.scene &&
    INDOOR_MARKERS.test(latestNarration) && !OUTDOOR_MARKERS.test(latestNarration));
  if ((atmosphere === 'snow' || atmosphere === 'rain') && indoors) {
    return { atmosphere: 'neutral', weatherBlockedByIndoor: true };
  }
  return { atmosphere, weatherBlockedByIndoor: false };
}

// ---------- 主解析入口 ----------

/**
 * 体验层唯一入口。严格按以下优先级返回安全可展示内容：
 * 1. 当前已验证地点的已揭露资产；
 * 2. 当前地点（跨窗口延续）的已揭露资产；
 * 3. 同一地点、精确兼容的旧图（需独立验证双方原文证据）；
 * 4. 安全氛围背景（neutral/snow/rain/night/fog/darkness）；
 * 5. 纯文本（candidates 为空、intentionalBlank=false）。
 *
 * 不发起模型请求、不写回 Project、不创建第二套资产仓库。
 */
export function resolveBackgroundPresentation(
  project: Project,
  paragraphIndex: number,
  sourceEnd: number
): BackgroundPresentation {
  const baseScope = resolvePresentationBackground(project, paragraphIndex, sourceEnd);
  const index = Math.max(0, Math.min(project.novel.paragraphs.length - 1, Math.floor(paragraphIndex)));
  const localBlank = !baseScope.directed && currentParagraphDarkness(project, index, sourceEnd);

  if (baseScope.intentionalBlank || localBlank) {
    const scope: PresentationBackgroundScope = {
      ...baseScope,
      scene: null,
      key: null,
      continuity: 'intentional_blank',
      intentionalBlank: true,
      undetermined: false,
      diagnostic: null
    };
    return {
      scope,
      candidates: [],
      atmosphere: 'darkness',
      intentionalBlank: true,
      // 明确黑暗演出不是素材失败，诊断保持空，统计不应计入缺图。
      diagnostic: null,
      weatherOverlay: null
    };
  }

  const blocked: string[] = [];
  let candidates: BackgroundPresentationCandidate[] = [];
  if (baseScope.scene) {
    const ordered = [
      ...activeSceneCandidates(project, baseScope, baseScope.scene, sourceEnd, blocked),
      ...donorCandidates(project, baseScope, baseScope.scene, sourceEnd, blocked)
    ];
    const unique = new Set(uniqueAssets(ordered.map(item => item.asset)));
    candidates = ordered.filter(item => unique.delete(item.asset));
  }

  const resolved = resolveAtmosphere(project, baseScope, index, sourceEnd);
  const atmosphere = resolved.atmosphere;
  const paragraph = project.novel.paragraphs[index];
  const visibleNarration = paragraph && !secondarySceneCovers(project, index)
    ? groundedNarrativeText(paragraph.text, sourceEnd - paragraph.start) : '';
  const knownOutdoors = baseScope.scene && !sceneIsIndoor(baseScope.scene) &&
    OUTDOOR_MARKERS.test(`${baseScope.scene.location} ${baseScope.scene.locationCanonicalName ?? ''} ${visibleNarration}`);
  const weatherOverlay = candidates.length > 0 && knownOutdoors && (atmosphere === 'snow' || atmosphere === 'rain')
    ? atmosphere
    : null;

  let diagnostic: string | null = null;
  if (!candidates.length) {
    if (!baseScope.scene) {
      diagnostic = baseScope.diagnostic ?? '当前地点尚未确定，使用安全氛围背景，不沿用无法验证的具体地点。';
    } else if (blocked.length) {
      diagnostic = blocked[0];
    } else {
      diagnostic = '当前地点的已审核背景尚未就绪，正在使用氛围背景。';
    }
  }
  if (resolved.weatherBlockedByIndoor) {
    diagnostic = diagnostic
      ? `${diagnostic} 当前地点为室内，已抑制全景雨雪叠加。`
      : '当前地点为室内，已抑制全景雨雪叠加。';
  }

  return {
    scope: baseScope,
    candidates,
    atmosphere,
    intentionalBlank: false,
    diagnostic,
    weatherOverlay
  };
}

// ---------- 显式人工审阅入口（供设置/审阅 UI 调用） ----------

export interface VisualFactInput {
  id?: string;
  description: string;
  evidenceParagraphIds: string[];
  evidenceRefs?: VisualFact['evidenceRefs'];
}

function visualFactEvidenceEnds(project: Project, fact: VisualFactInput): number[] | null {
  const paragraphIds = new Set(fact.evidenceParagraphIds);
  const preciseIds = new Set<string>();
  const ends: number[] = [];
  for (const ref of fact.evidenceRefs ?? []) {
    const end = exactSourceQuoteEnd(project, ref);
    if (!paragraphIds.has(ref.paragraphId) || end === null) return null;
    preciseIds.add(ref.paragraphId);
    ends.push(end);
  }
  for (const id of paragraphIds) {
    if (preciseIds.has(id)) continue;
    const paragraph = validParagraph(project, id);
    if (!paragraph) return null;
    ends.push(paragraph.end);
  }
  return ends.length ? ends : null;
}

export interface AssetVisualFactsReviewOptions {
  /** 绝对 UTF-16 原文偏移；显式 null 表示“尚未完成审阅”。 */
  safeToShowAtOffset?: number | null;
  reviewedAt?: string;
}

function uniqueParagraphIds(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

/**
 * 把人工确认的“这张图实际包含什么”绑定到指定场景的指定资产。
 *
 * 这是唯一会创建可信 reveal 元数据的入口：
 * - 资产 ID 必须存在于该场景且图片字节唯一；
 * - 每个视觉事实必须引用真实存在的段落；
 * - 未显式提供安全偏移时，取所有事实段落的结束偏移；
 * - 保存 reviewedAssetId + reviewedAssetDigest（图片字节指纹）作为防篡改绑定；
 * - 不修改图片、不重置审批、不生成、不发请求。
 *
 * UI 接入建议：审阅面板列出资产的 visualFacts，用户勾选/编辑后调用本函数。
 * 任何来自 AI 建议或生成提示词的描述都不得直接写入，必须先由人工确认。
 */
export function applyAssetVisualFactsReview(
  project: Project,
  sceneId: string,
  assetId: string,
  facts: readonly VisualFactInput[],
  options: AssetVisualFactsReviewOptions = {}
): Project {
  const sceneIndex = project.scenes.findIndex(scene => scene.id === sceneId);
  if (sceneIndex < 0) throw new Error(`场景不存在：${sceneId}`);
  const scene = project.scenes[sceneIndex];
  const assets = [scene.image, ...scene.imageArchive].filter((asset): asset is VisualAsset => !!asset);
  const matching = assets.filter(asset => asset.meta?.id === assetId);
  if (!matching.length) throw new Error(`场景 ${sceneId} 中不存在资产 ${assetId}。`);
  const fingerprints = new Set(matching.map(asset => assetSourceFingerprint(asset.dataUrl)));
  if (fingerprints.size !== 1) {
    throw new Error(`资产 ID ${assetId} 绑定了不同的图片数据，无法安全审阅。`);
  }
  const digest = assetSourceFingerprint(matching[0].dataUrl);

  const normalizedFacts: VisualFact[] = [];
  const usedIds = new Set<string>();
  let maxEvidenceEnd = 0;
  for (let index = 0; index < facts.length; index++) {
    const description = facts[index].description.trim();
    if (!description) throw new Error(`视觉事实 #${index + 1} 缺少描述。`);
    if (description.length > 400) throw new Error(`视觉事实 #${index + 1} 超过 400 字。`);
    const evidence = uniqueParagraphIds(facts[index].evidenceParagraphIds);
    if (!evidence.length) throw new Error(`视觉事实「${description.slice(0, 40)}」缺少原文段落。`);
    const evidenceRefs = facts[index].evidenceRefs?.map(ref => ({ ...ref }));
    const ends = visualFactEvidenceEnds(project, { description, evidenceParagraphIds: evidence, evidenceRefs });
    if (!ends || (evidenceRefs?.length ?? 0) > 50 || evidenceRefs?.some(ref => ref.quote.length > 400)) {
      throw new Error(`视觉事实「${description.slice(0, 40)}」的原文段落或精确引文无效。`);
    }
    maxEvidenceEnd = Math.max(maxEvidenceEnd, ...ends);
    const rawId = facts[index].id?.trim() || `vf-${index + 1}`;
    if (usedIds.has(rawId)) throw new Error(`视觉事实 ID 重复：${rawId}`);
    usedIds.add(rawId);
    normalizedFacts.push({ id: rawId, description, evidenceParagraphIds: evidence, evidenceRefs });
  }

  let safeToShowAtOffset: number | null;
  if (options.safeToShowAtOffset === undefined) {
    if (!normalizedFacts.length) {
      throw new Error('没有视觉事实时必须显式提供 safeToShowAtOffset（或 null 表示尚未审阅）。');
    }
    safeToShowAtOffset = maxEvidenceEnd;
  } else {
    safeToShowAtOffset = options.safeToShowAtOffset;
    if (safeToShowAtOffset !== null) {
      if (!normalizedFacts.length) throw new Error('提前展示必须有至少一条已审核的图片事实。');
      if (!Number.isInteger(safeToShowAtOffset) || safeToShowAtOffset < 0 ||
          safeToShowAtOffset > project.novel.fullText.length) {
        throw new Error('safeToShowAtOffset 必须是原文范围内的非负整数。');
      }
      if (safeToShowAtOffset < maxEvidenceEnd) {
        throw new Error('safeToShowAtOffset 早于视觉事实证据的结束位置。');
      }
    }
  }

  const reveal: AssetRevealMetadata = {
    visualFacts: normalizedFacts,
    safeToShowAtOffset,
    reviewStatus: 'manual',
    reviewedAssetId: assetId,
    reviewedAssetDigest: digest,
    reviewedAt: options.reviewedAt ?? new Date().toISOString()
  };
  const reviewed = (asset: VisualAsset): VisualAsset => {
    if (!asset.meta || asset.meta.id !== assetId || assetSourceFingerprint(asset.dataUrl) !== digest) return asset;
    return { ...asset, meta: { ...asset.meta, reveal } };
  };
  const updated: Scene = {
    ...scene,
    image: scene.image ? reviewed(scene.image) : scene.image,
    imageArchive: scene.imageArchive.map(reviewed)
  };
  const scenes = project.scenes.slice();
  scenes[sceneIndex] = updated;
  return { ...project, scenes, updatedAt: new Date().toISOString() };
}
