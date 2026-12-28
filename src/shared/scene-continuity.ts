import type { Project, Scene, SceneEvidenceRef, VisualAsset } from './schema';
import { presentationBreakAt } from './presentation-scene';

const GENERIC_LOCATION = /^(?:卧室|寝室|房间|客房|病房|教室|走廊|书房|会议室|办公室|院子|院落|小院|门口|室内|室外|街道|大厅|地下室|未知|不明|原文未明确)$/u;
const UNKNOWN_LOCATION = /^(?:未明确地点|地点不明|地点未明确|未说明|未知(?:地点)?|未确定|不详|unknown|unspecified)$/iu;
function normalizedName(value: string | null | undefined) {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/[\s，。；、,.：:;！？!?「」“”]/gu, "");
}
export function backgroundContinuityKey(scene: Scene) {
  if (scene.type !== "background") return null;
  const frame = scene.narrativeFrame ?? "current";
  if (scene.locationId) return `id:${scene.locationId}|${frame}`;
  const name = normalizedName((scene.locationCanonicalName ?? "").trim() || scene.location.trim());
  if (!name || UNKNOWN_LOCATION.test(name) || GENERIC_LOCATION.test(name)) return null;
  return `name:${name}|${frame}`;
}
export function backgroundRangesTouch(project: Pick<Project, 'novel'>, earlierEnd: number, laterStart: number) {
  if (earlierEnd > laterStart) return true;
  if (project.novel.chapters.some((chapter) => earlierEnd <= chapter.paragraphStartIdx && chapter.paragraphStartIdx <= laterStart)) return false;
  for (let index = earlierEnd; index < laterStart; index++) {
    if (project.novel.paragraphs[index]?.text.trim()) return false;
  }
  return true;
}
function assetKey(asset: VisualAsset) {
  return asset.meta?.id ? `id:${asset.meta.id}` : `data:${asset.dataUrl}`;
}
function uniqueAssets(assets: VisualAsset[]) {
  const seen = new Set<string>();
  const output: VisualAsset[] = [];
  for (const asset of assets) {
    const key = assetKey(asset);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(asset);
  }
  return output;
}
function uniqueStrings(values: string[]) {
  return [...new Set(values.filter((value) => value.trim()))];
}
function earlierEvidence(left: Scene, right: Scene) {
  if (!left.transitionEvidence) return right.transitionEvidence;
  if (!right.transitionEvidence) return left.transitionEvidence;
  const indexOf = (ref: SceneEvidenceRef) => Number(ref.paragraphId.slice(2));
  return indexOf(left.transitionEvidence) <= indexOf(right.transitionEvidence) ? left.transitionEvidence : right.transitionEvidence;
}
function combineScenes(earlier: Scene, later: Scene): Scene {
  if (earlier.paragraphEndIdx < later.paragraphStartIdx) {
    return { ...earlier, paragraphEndIdx: later.paragraphEndIdx };
  }
  const earlierHasPrompt = earlier.prompt.trim().length > 0;
  const earlierHasEnvironment = earlier.environment?.description.trim().length;
  const evidenceRefs = [...earlier.evidenceRefs, ...later.evidenceRefs].filter((ref, index, list) => list.findIndex((item) => item.paragraphId === ref.paragraphId && item.quote === ref.quote) === index);
  const images = uniqueAssets([
    ...earlier.image ? [earlier.image] : [],
    ...later.image ? [later.image] : [],
    ...earlier.imageArchive,
    ...later.imageArchive
  ]);
  return {
    ...earlier,
    paragraphStartIdx: Math.min(earlier.paragraphStartIdx, later.paragraphStartIdx),
    paragraphEndIdx: Math.max(earlier.paragraphEndIdx, later.paragraphEndIdx),
    summary: earlier.summary || later.summary,
    timeOfDay: earlier.timeOfDay || later.timeOfDay,
    lighting: earlier.lighting || later.lighting,
    composition: earlier.composition || later.composition,
    requiredObjects: uniqueStrings([...earlier.requiredObjects, ...later.requiredObjects]),
    presentCharacters: uniqueStrings([...earlier.presentCharacters, ...later.presentCharacters]),
    evidenceRefs,
    inferredAdditions: uniqueStrings([...earlier.inferredAdditions, ...later.inferredAdditions]),
    transitionEvidence: earlierEvidence(earlier, later),
    environment: earlierHasEnvironment ? earlier.environment : later.environment,
    backgroundVisual: earlier.backgroundVisual?.layoutFacts.length ? earlier.backgroundVisual : later.backgroundVisual ?? earlier.backgroundVisual,
    prompt: earlierHasPrompt ? earlier.prompt : later.prompt,
    promptStatus: earlierHasPrompt ? earlier.promptStatus : later.promptStatus,
    promptVersion: earlierHasPrompt ? earlier.promptVersion : later.promptVersion,
    imageReplacementReviewRequired: earlier.imageReplacementReviewRequired || later.imageReplacementReviewRequired || undefined,
    image: images[0] ?? null,
    imageArchive: images.slice(1)
  };
}
export function mergeContinuousBackgroundScenes(project: Pick<Project, 'novel'>, scenes: Scene[]) {
  const sorted = [...scenes].sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx || a.paragraphEndIdx - b.paragraphEndIdx || a.id.localeCompare(b.id));
  const output: Scene[] = [];
  for (const scene of sorted) {
    const key = backgroundContinuityKey(scene);
    const plainContinuation = scene.locationAuthority !== "manual" && scene.evidenceRefs.length > 0 && !scene.transitionEvidence && !scene.prompt.trim() && !scene.environment?.description.trim() && !scene.image && !scene.imageArchive.length;
    const canMerge = (item: Scene) => scene.settingRole !== "insert" && item.settingRole !== "insert" && scene.settingRole !== "restore" && backgroundContinuityKey(item) === key && (item.paragraphEndIdx >= scene.paragraphStartIdx || plainContinuation && item.evidenceRefs.length > 0) && backgroundRangesTouch(project, item.paragraphEndIdx, scene.paragraphStartIdx);
    const previous = output.at(-1);
    const index = key && !presentationBreakAt(project, scene.paragraphStartIdx) ? previous && canMerge(previous) ? output.length - 1 : output.findIndex(canMerge) : -1;
    if (index < 0) output.push(scene);
    else output[index] = combineScenes(output[index], scene);
  }
  return output;
}
export function replaceContinuousBackgroundScenes(project: Pick<Project, 'novel'|'sceneDirection'>, allScenes: Scene[], candidates: Scene[]) {
  // The director explicitly controls reuse. Merging a referenced card would lose
  // the scene ID or move its reveal gate to a later window.
  if(project.sceneDirection?.length) {
    const pinned=new Set(project.sceneDirection.flatMap(w=>w.rows.map(r=>r.sceneId)));
    candidates=candidates.filter(s=>!pinned.has(s.id) && s.locationAuthority!=='manual');
  }
  const unique = [...new Map(candidates.map((scene) => [scene.id, scene])).values()];
  const merged = mergeContinuousBackgroundScenes(project, unique);
  const replaced = new Set(unique.map((scene) => scene.id));
  const retained = allScenes.filter((scene) => !replaced.has(scene.id));
  return [...retained, ...merged].sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx || a.id.localeCompare(b.id));
}
