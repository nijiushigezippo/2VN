import { assetSourceFingerprint } from './portrait-cutout';
import type { Project, SceneAssetIssueType, VisualAsset } from './schema';

export const SCENE_ASSET_ISSUE_LABELS: Record<SceneAssetIssueType, string> = {
  ui_contamination: '包含对话框或游戏 UI',
  unexpected_text: '出现画面设定以外的文字',
  unexpected_character: '出现不应入镜的人物',
  wrong_asset_type: '画面与素材类型不符',
  invalid_image: '图像损坏或显示异常'
};

const fingerprints = new WeakMap<VisualAsset, string>();

function fingerprint(asset: VisualAsset): string {
  const known = fingerprints.get(asset);
  if (known) return known;
  const value = assetSourceFingerprint(asset.dataUrl);
  fingerprints.set(asset, value);
  return value;
}

export function sceneAssetIssue(project: Project, asset: VisualAsset | null | undefined) {
  return asset && project.sceneAssetIssues ? project.sceneAssetIssues[fingerprint(asset)] ?? null : null;
}

export function sceneReusesAsset(project: Project, asset: VisualAsset) {
  const id = fingerprint(asset);
  return project.scenes.filter(scene => [scene.image, ...scene.imageArchive]
    .some(candidate => candidate && fingerprint(candidate) === id));
}

/** Quarantine the source bytes across all scene occurrences without changing previous approvals. */
export function reportSceneAssetIssue(
  project: Project,
  sceneId: string,
  type: SceneAssetIssueType,
  note = ''
): Project {
  const asset = project.scenes.find(scene => scene.id === sceneId)?.image;
  if (!asset) throw new Error('当前场景没有可标记的图片。');
  const id = fingerprint(asset);
  const reportedAt = new Date().toISOString();
  return {
    ...project,
    updatedAt: reportedAt,
    sceneAssetIssues: { ...project.sceneAssetIssues, [id]: { type, note: note.trim().slice(0, 300), reportedAt } },
    scenes: project.scenes.map(scene => {
      if (!scene.image || fingerprint(scene.image) !== id) return scene;
      const archive = scene.imageArchive.filter(item => item.meta?.id !== scene.image?.meta?.id ||
        fingerprint(item) !== id);
      return { ...scene, image: null, imageArchive: [scene.image, ...archive], imageReplacementReviewRequired: true };
    })
  };
}
