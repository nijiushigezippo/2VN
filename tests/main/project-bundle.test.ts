import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { SceneSchema, validateProjectImport } from '../../src/shared/schema';
import { dehydrateProjectAssets, hydrateProjectAssets } from '../../src/shared/asset-bundle';
import { isProjectBundle, readProjectBundle, readProjectPoster, writeProjectBundle } from '../../src/main/project-bundle';
import { PNG_A, PNG_B } from '../helpers/visual-fixture';

function projectWithImages() {
  let project = createProject('第一段。\n第二段。\n第三段。', 'bundle');
  const scene = SceneSchema.parse({
    id: 'scene-1',
    type: 'background',
    paragraphStartIdx: 0,
    paragraphEndIdx: 2,
    location: '房间',
    prompt: '安静的房间，木桌与窗',
    promptStatus: 'approved',
    promptVersion: 1,
    evidenceRefs: [{ paragraphId: 'p-0', quote: '第一段。' }],
    image: { dataUrl: PNG_A, meta: { id: 'asset-a', status: 'approved', styleVersion: 0, designVersion: 0, baseId: null, referenceId: null, createdAt: '' } },
    imageArchive: [{ dataUrl: PNG_B }]
  });
  project = { ...project, scenes: [scene] };
  return project;
}

describe('project bundle', () => {
  it('reads only the selected shelf backdrop and rejects damaged bytes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-poster-'));
    const file = path.join(dir,'poster.inkscene');
    try {
      const project = projectWithImages();
      const shot=project.scenes[0];
      const other={...shot,image:{dataUrl:PNG_B},imageArchive:[]};
      project.scenes=[{...other,type:'illustration'}, {...other,promptStatus:'rejected'},
        {...other,imageReplacementReviewRequired:true}, {...other,paragraphStartIdx:5},shot];
      await writeProjectBundle(file,project);
      const bytes=Buffer.from(PNG_A.split(',')[1],'base64');
      expect(await readProjectPoster(file)).toEqual(bytes);
      const raw=await fs.readFile(file);
      raw[raw.indexOf(bytes)]^=1;
      await fs.writeFile(file,raw);
      expect(await readProjectPoster(file)).toBeNull();
      await writeProjectBundle(file,{...project,scenes:[{...other,type:'illustration'}]});
      expect(await readProjectPoster(file)).toBeNull();
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
  });
  it('never persists an expired media URL even if it was cached', () => {
    const dataUrl = 'inkasset://media/expired';
    expect(() => dehydrateProjectAssets({ image: { dataUrl } }, new Map([[dataUrl, 'old']]))).toThrow('失效');
  });
  it('round-trips projects with embedded images and preserves bytes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-bundle-'));
    const file = path.join(dir, 'sample.inkscene');
    try {
      const project = validateProject(projectWithImages());
      await writeProjectBundle(file, project);
      expect(await isProjectBundle(file)).toBe(true);
      const raw = await readProjectBundle(file);
      const reopened = validateProject(validateProjectImport(raw));
      expect(reopened.id).toBe(project.id);
      expect(reopened.scenes[0].image?.dataUrl).toBe(PNG_A);
      expect(reopened.scenes[0].imageArchive[0].dataUrl).toBe(PNG_B);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('replaces nested data URLs with references and restores them', () => {
    const input = {
      scene: { image: { dataUrl: PNG_A, meta: { id: 'a' } }, archive: [{ dataUrl: PNG_B }] },
      character: { basePortrait: { dataUrl: PNG_A, cutout: { dataUrl: PNG_B, geometry: {} } } }
    };
    const dehydrated = dehydrateProjectAssets(input);
    expect(dehydrated.assets.map(asset => asset.dataUrl).sort()).toEqual([PNG_A, PNG_B].sort());
    expect(JSON.stringify(dehydrated.project)).not.toContain('data:image/');
    const restored = hydrateProjectAssets(dehydrated.project, id => dehydrated.assets.find(asset => asset.id === id)!.dataUrl);
    expect(restored).toEqual(input);
  });

  it('rejects a bundle whose asset bytes were altered', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-bundle-'));
    const file = path.join(dir, 'tampered.inkscene');
    try {
      const project = validateProject(projectWithImages());
      await writeProjectBundle(file, project);
      const buffer = await fs.readFile(file);
      buffer[buffer.length - 1] = buffer[buffer.length - 1] ^ 0xff;
      await fs.writeFile(file, buffer);
      await expect(readProjectBundle(file)).rejects.toThrow(/校验失败/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
