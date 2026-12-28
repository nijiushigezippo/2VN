import type { Project } from './schema';

import { withSceneTimeline } from './presentation-scene';
export { unpackBackgroundImages } from './unpack-backgrounds';

/** Keep the in-memory shape consumed by both readers. Deduplicate exact bytes on disk. */
export function packBackgroundImages(input: Project): object {
  const project = withSceneTimeline(input);
  const keys = new Map<string, string | null>();
  const pool: Record<string, string> = {};
  let pooled = 0;
  const count = (image: { dataUrl: string } | null) => {
    if (!image) return;
    if (!keys.has(image.dataUrl)) {
      keys.set(image.dataUrl, null);
    } else if (!keys.get(image.dataUrl)) {
      const key = `bg-${pooled++}`;
      keys.set(image.dataUrl, key);
      pool[key] = image.dataUrl;
    }
  };
  for (const scene of project.scenes) {
    count(scene.image);
    scene.imageArchive.forEach(count);
  }
  if (!pooled) return project;
  const pack = <T extends { dataUrl: string }>(image: T) => {
    const key = keys.get(image.dataUrl);
    if (!key) return image;
    const { dataUrl, ...metadata } = image;
    return { ...metadata, backgroundRef: key };
  };
  return {
    ...project, backgroundImagePool: pool,
    scenes: project.scenes.map(scene => ({
      ...scene, image: scene.image ? pack(scene.image) : null, imageArchive: scene.imageArchive.map(pack)
    }))
  };
}
