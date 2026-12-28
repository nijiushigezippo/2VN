function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function unpackBackgroundImages(value: unknown): unknown {
  const project = asRecord(value);
  const pool = asRecord(project?.backgroundImagePool);
  if (!project || !pool || !Array.isArray(project.scenes)) return value;
  const unpack = (value: unknown) => {
    const image = asRecord(value);
    if (!image || typeof image.dataUrl === 'string' || typeof image.backgroundRef !== 'string') return value;
    const key = image.backgroundRef;
    if (!/^bg-\d+$/.test(key) || !Object.hasOwn(pool, key) || typeof pool[key] !== 'string') {
      throw new Error('项目中的背景图片引用缺失或无效。');
    }
    const { backgroundRef, ...metadata } = image;
    return { ...metadata, dataUrl: pool[key] };
  };
  return {
    ...project,
    scenes: project.scenes.map(value => {
      const scene = asRecord(value);
      return scene ? {
        ...scene,
        image: unpack(scene.image),
        imageArchive: Array.isArray(scene.imageArchive) ? scene.imageArchive.map(unpack) : scene.imageArchive
      } : value;
    })
  };
}
