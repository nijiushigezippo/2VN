import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enableMedia, mediaOf, originalImage, registerImage, dropUnusedMedia } from '../../src/main/media-store';
import { readProjectBundle, writeProjectBundle } from '../../src/main/project-bundle';
import { decodeRenpyImage } from '../../src/main/renpy/story';
import { WorkSnapshots, snapshotKey } from '../../src/main/work-snapshots';
import { prepareCheckpoint } from '../../src/shared/checkpoint';
import { assetSourceFingerprint, getAssetDisplayDataUrl } from '../../src/shared/portrait-cutout';
import { validateProject } from '../../src/shared/project-utils';
import { isValidDataImageUrl } from '../../src/shared/url-utils';
import { approvedBaseProject, approvedScene, PNG_A, testCutout } from '../helpers/visual-fixture';

function padded(byte: number) {
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from(PNG_A.split(',')[1], 'base64'),Buffer.alloc(50000,byte)]).toString('base64');
}
describe('session media references', () => {
  it('preserves source fingerprints, deduplication and RenPy bytes and rejects unknown tokens', () => {
    enableMedia();
    const image = padded(1);
    const url = registerImage(image);
    expect(url.length).toBeLessThan(200);
    expect(registerImage(image)).toBe(url);
    expect(assetSourceFingerprint(url)).toBe(assetSourceFingerprint(image));
    expect(originalImage(url)).toBe(image);
    expect(decodeRenpyImage(url)?.bytes.equals(Buffer.from(image.split(',')[1],'base64'))).toBe(true);
    expect(isValidDataImageUrl(url.replace('/png/', '/jpeg/'))).toBe(false);
    const release = dropUnusedMedia(new Set());
    const newImage = registerImage(padded(2));
    release();
    expect(isValidDataImageUrl(url)).toBe(false);
    expect(isValidDataImageUrl(newImage)).toBe(true);
  });
  it('round trips originals and cutouts without persisting a session URL', async () => {
    enableMedia();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'inkscene-media-'));
    try {
      const p = approvedScene(approvedBaseProject());
      const raw = padded(3);
      const image = registerImage(raw);
      const transparent = registerImage(padded(4));
      p.characters[0].basePortrait = { dataUrl:image, cutout:{ ...testCutout(raw), dataUrl: transparent } };
      p.scenes[0].image = {dataUrl:image};
      expect(mediaOf(p)).toHaveLength(2);
      expect(getAssetDisplayDataUrl(p.characters[0].basePortrait)).toBe(transparent);
      const book = path.join(dir,'project.inkscene');
      await writeProjectBundle(book,p);
      expect((await fs.readFile(book)).includes('inkasset:')).toBe(false);
      const first = prepareCheckpoint(p);
      const work = new WorkSnapshots(dir);
      const receipt = await work.saveChanges(first.transfer);
      const delta = prepareCheckpoint({...p,name:'更新'}, {ids:first.ids,token:receipt!.token});
      expect(delta.transfer.assets.every(a=>a.previous && !a.dataUrl)).toBe(true);
      await work.saveChanges(delta.transfer);
      expect((await fs.readFile(path.join(dir,snapshotKey(p),'project.json'),'utf8')).includes('inkasset:')).toBe(false);
      dropUnusedMedia(new Set())();
      const opened = validateProject(await readProjectBundle(book));
      expect(originalImage(opened.scenes[0].image!.dataUrl)).toBe(raw);
      expect(opened.characters[0].basePortrait!.cutout).toBeDefined();
      expect((await work.read(snapshotKey(p))).name).toBe('更新');
      const bytes = await fs.readFile(book);
      bytes[bytes.length-2] ^= 1;
      await fs.writeFile(book,bytes);
      await expect(readProjectBundle(book)).rejects.toThrow(/校验失败/);
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
  });
});
