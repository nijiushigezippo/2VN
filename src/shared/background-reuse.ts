import { isCloud, cloudModel } from './cloud-images';
import type { ImageProviderConfig, Project, Scene, VisualAsset } from './schema';
import {
  formatEnvironmentComposition, isSceneBackgroundPlanReady, sceneBackgroundContentKey, sceneBackgroundKeyDigest, sceneEnvironmentOf
} from './scene-environment';
import { isValidDataImageUrl } from './url-utils';
import { sceneAssetIssue } from './scene-asset-quality';
import { activeWorld, worldLocationId, worldRecordId } from './worldbible';
import { exactSourceQuoteEnd, sceneNarrativeFrame } from './presentation-scene';
import { assetRevealDecision } from './background-presentation';

const genericLocations = /^(?:卧室|寝室|房间|客房|病房|教室|走廊|书房|会议室|办公室|院子|院落|小院|门口|室内|室外|街道|大厅|地下室|未知|不明|原文未明确)$/u;
const missing = /^(?:未知|不明|不详|未描述|无法判断|原文未明确|原文未说明)$/u;

function text(value: string | undefined): string {
  const normalized = (value ?? '').normalize('NFKC').toLowerCase().replace(/[\s，。；、,.：:;！？!?「」“”]/gu, '');
  return missing.test(normalized) ? '' : normalized;
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
}

function digest(value: string): string {
  let a = 2166136261;
  let b = 0x9e3779b1;
  for (let offset = 0; offset < value.length; offset++) {
    const char = value.charCodeAt(offset);
    a = Math.imul(a ^ char, 16777619);
    b = Math.imul(b ^ char, 0x85ebca6b);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

function list(values: string[]) {
  return [...new Set(values.map(text).filter(Boolean))].sort();
}

function layoutDirections(layout: string): string[] {
  const anchors: string[] = [];
  for (const clause of layout.split(/[，,。；;]/u)) {
    const directions = [
      /(?:左侧|左边|左墙)/u.test(clause) ? '左' : '',
      /(?:右侧|右边|右墙)/u.test(clause) ? '右' : ''
    ].filter(Boolean);
    if (directions.length !== 1) continue;
    const furniture = [
      /书架/u.test(clause) ? '书架' : '',
      /办公桌|桌子|木桌/u.test(clause) ? '桌' : '',
      /窗/u.test(clause) ? '窗' : ''
    ].filter(Boolean);
    if (furniture.length === 1) anchors.push(directions[0] + furniture[0]);
  }
  return list(anchors);
}

export function backgroundProfileFingerprint(config: ImageProviderConfig): string {
  if (isCloud(config.protocol)) return digest(stable([config.protocol, cloudModel(config.protocol, config.cloudModel)]));
  if (config.protocol === 'openai-images') return digest(stable([
    config.protocol, config.baseUrl, config.model, config.size
  ]));
  const { timeoutMs, testTimeoutMs, fixedSeed, ...workflow } = config.comfyui;
  return digest(stable([config.protocol, workflow, workflow.seedMode === 'fixed' ? fixedSeed : null]));
}

/** Trust unique grounded names or explicit user decisions. Generic room names are only suggestions. */
export function backgroundIdentityOffset(project: Project, scene: Scene): number {
  const at = scene.evidenceRefs.flatMap(ref => exactSourceQuoteEnd(project, ref) ?? []);
  return at.length ? Math.min(...at) : project.novel.paragraphs[scene.paragraphStartIdx]?.start ?? 0;
}

function locationIdentity(project: Project, scene: Scene, sourceOffset?: number, legacy = false): { id: string; name: string } | null {
  if (scene.type !== 'background') return null;
  const world = !legacy && activeWorld(project);
  const at = sourceOffset ?? (world ? backgroundIdentityOffset(project, scene) : 0);
  const linked = world && sceneNarrativeFrame(project, scene) === 'current'
    ? worldRecordId(project, 'location', scene.id, at) : scene.id;
  if (linked !== scene.id) {
    const root = project.scenes.find(item => item.id === linked && item.type === 'background');
    const id = worldLocationId(project, scene, at);
    if (root && id) return { id, name: root.locationCanonicalName?.trim() || root.location.trim() };
  }
  if (scene.locationId === null) return null;
  const name = scene.locationCanonicalName?.trim() || scene.location.trim();
  const normalized = text(name);
  if (!normalized) return null;
  const earlierOrCurrent = scene.evidenceRefs.some(ref => {
    const index = Number(ref.paragraphId.slice(2));
    const paragraph = project.novel.paragraphs[index];
    return index < scene.paragraphEndIdx && paragraph?.id === ref.paragraphId && ref.quote.trim().length > 0 &&
      paragraph.text.includes(ref.quote) && text(ref.quote).includes(normalized);
  });
  if (scene.locationAuthority !== 'manual' && (genericLocations.test(normalized) || !earlierOrCurrent)) return null;
  const id = (world ? worldLocationId(project, scene, at) : scene.locationId) ?? `loc-${digest(normalized)}`;
  return { id, name };
}

export const resolveBackgroundLocation = (project: Project, scene: Scene, sourceOffset?: number) =>
  locationIdentity(project, scene, sourceOffset);

/** The occurrence's rendering inputs, independent of wording and narrative metadata. */
export function backgroundVisualContentKey(scene: Scene): string | null {
  const visual = scene.backgroundVisual;
  if (!visual?.layoutFacts.length) return null;
  const env = sceneEnvironmentOf(scene);
  const cameraComposition = formatEnvironmentComposition(env.cameraComposition);
  return stable({
    layout: list(visual.layoutFacts),
    layoutDirections: layoutDirections(env.layout),
    state: text(visual.environmentState),
    objects: list([...visual.visibleObjects, ...env.objects]),
    materials: list(env.materials),
    atmosphere: text(env.ambient),
    time: [text(visual.timeOfDay || env.timeOfDay), text(env.timeOfDay)],
    weather: [text(visual.weather || env.weather), text(env.weather)],
    lighting: [text(visual.lighting || env.lighting), text(env.lighting)],
    framing: [text(visual.camera || env.camera), text(env.camera)],
    ...(cameraComposition ? { cameraComposition } : {}),
    additions: list(env.inferredAdditions),
    manualPrompt: scene.backgroundPromptOverride ? scene.prompt.trim() : ''
  });
}

function backgroundIdentity(project: Project, scene: Scene, location: ReturnType<typeof locationIdentity>) {
  if (!location) return null;
  const { genre, era, region, rendering, palette, lighting, texture, negativePrompt, version } = project.visualStyle;
  const visualKey = backgroundVisualContentKey(scene) ?? sceneBackgroundContentKey(scene);
  const variantId = `bg-${digest(stable([
    location.id, text(location.name), [genre, era, region, rendering, palette, lighting, texture, negativePrompt, version], visualKey
  ]))}`;
  return { locationId: location.id, locationName: location.name, variantId };
}

export function deriveBackgroundIdentity(project: Project, scene: Scene, sourceOffset?: number) {
  return backgroundIdentity(project, scene, resolveBackgroundLocation(project, scene, sourceOffset));
}

export function legacyBackgroundIdentity(project: Project, scene: Scene) {
  return backgroundIdentity(project, scene, locationIdentity(project, scene, undefined, true));
}

export function getBackgroundIdentityIndex(project: Project) {
  return project.scenes.flatMap(scene => {
    const identity = deriveBackgroundIdentity(project, scene);
    return identity ? [{ sceneId: scene.id, ...identity }] : [];
  });
}

export interface BackgroundMatch {
  dataUrl: string;
  sceneId: string;
  asset: VisualAsset;
}

export function findReusableSceneBackground(project: Project, sceneId: string, profile?: string): BackgroundMatch | null {
  const recipient = project.scenes.find(scene => scene.id === sceneId);
  if (!recipient || recipient.promptStatus !== 'approved' || project.visualStyle.status !== 'approved') return null;
  if (!isSceneBackgroundPlanReady(project, recipient)) return null;
  const world = activeWorld(project);
  const at = world ? backgroundIdentityOffset(project, recipient) : undefined;
  const identity = deriveBackgroundIdentity(project, recipient, at);
  if (!identity) return null;
  const donorOrder = project.scenes.filter(scene => scene.paragraphStartIdx <= recipient.paragraphStartIdx)
    .sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx);
  for (const donor of donorOrder) {
    if (world ? sceneNarrativeFrame(project, donor) !== sceneNarrativeFrame(project, recipient)
      : (donor.narrativeFrame ?? 'current') !== (recipient.narrativeFrame ?? 'current')) continue;
    if (donor.promptStatus !== 'approved' || !isSceneBackgroundPlanReady(project, donor)) continue;
    const donorIdentity = deriveBackgroundIdentity(project, donor, at);
    if (!donorIdentity || donorIdentity.locationId !== identity.locationId ||
        text(donorIdentity.locationName) !== text(identity.locationName)) continue;
    const hasFutureEvidence = donor.evidenceRefs.some(ref => Number(ref.paragraphId.slice(2)) >= recipient.paragraphEndIdx);
    if (hasFutureEvidence) continue;
    for (const asset of [donor.image, ...donor.imageArchive]) {
      const meta = asset?.meta;
      if (!asset || !meta || meta.status !== 'approved' || sceneAssetIssue(project, asset) ||
          meta.styleVersion !== project.visualStyle.version ||
          !isValidDataImageUrl(asset.dataUrl)) continue;
      if (at !== undefined && !assetRevealDecision(project, donor, asset, at).allowed) continue;
      if (meta.backgroundVariantKey) {
        const originalVariant = world ? deriveBackgroundIdentity(project, donor)?.variantId : identity.variantId;
        if ((world && donorIdentity.variantId !== identity.variantId) ||
            (meta.backgroundVariantKey !== identity.variantId && meta.backgroundVariantKey !== originalVariant &&
              (!world || meta.backgroundVariantKey !== legacyBackgroundIdentity(project, donor)?.variantId)) ||
            (profile && meta.generationProfile !== profile)) continue;
      } else {
        // A previously approved legacy image participates only with an exact, grounded visual match.
        if (donorIdentity.variantId !== identity.variantId || sceneBackgroundContentKey(donor) !== sceneBackgroundContentKey(recipient) ||
            !meta.sceneKey || meta.sceneKey !== sceneBackgroundKeyDigest(donor) ||
            (meta.promptVersion !== undefined && meta.promptVersion !== donor.promptVersion)) continue;
      }
      return { dataUrl: asset.dataUrl, sceneId: donor.id, asset };
    }
  }
  return null;
}
