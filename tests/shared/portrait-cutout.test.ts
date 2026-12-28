import { describe, expect, it } from 'vitest';
import { ProjectSchema, VisualAssetSchema } from '../../src/shared/schema';
import type { ImageTarget, Project, VisualAsset } from '../../src/shared/schema';
import {
  assetSourceFingerprint,
  cutoutMatchesSource,
  getAssetDisplayDataUrl,
  hasUsableCutout,
  sanitizePortraitCutout
} from '../../src/shared/portrait-cutout';
import {
  applyGeneratedAsset,
  applyPortraitCutoutResult,
  confirmCharacterAsset,
  createGeneratedAsset,
  getGenerationContext,
  getReadablePortrait,
  getReadablePortraitTarget,
  resolveApprovedReference
} from '../../src/shared/visual-workflow';
import {
  approvedBaseProject,
  approvedScene,
  baseProject,
  CUTOUT_PNG,
  PNG_A,
  PNG_B,
  PNG_C,
  testCutout,
  withCharacter
} from '../helpers/visual-fixture';

function generationResult(project: Project, target: ImageTarget, dataUrl: string, cutout: VisualAsset['cutout']) {
  const asset = createGeneratedAsset(project, target, dataUrl, '测试生成');
  if (cutout) asset.cutout = cutout;
  return {
    dataUrl,
    projectId: project.id,
    targetId: target.id,
    contextToken: getGenerationContext(project, target),
    kind: asset.meta!.kind,
    requestId: 'portrait-test',
    asset,
    ...(target.expression ? { expression: target.expression } : {}),
    ...(target.pose ? { pose: target.pose } : {})
  };
}

describe('portrait cutout binding', () => {
  it('keeps legacy projects without a derivative readable and displays the original', () => {
    const legacy = {
      ...withCharacter(baseProject()),
      characters: withCharacter(baseProject()).characters.map(character => ({
        ...character,
        basePortrait: { dataUrl: PNG_A }
      }))
    } as Project;
    const parsed = ProjectSchema.parse(legacy);
    expect(parsed.characters[0].basePortrait?.cutout).toBeUndefined();
    expect(getAssetDisplayDataUrl(parsed.characters[0].basePortrait!)).toBe(PNG_A);
    expect(hasUsableCutout(parsed.characters[0].basePortrait!)).toBe(false);
  });

  it('drops a stale or forged derivative during schema parsing without losing the original', () => {
    const project = approvedBaseProject();
    const forged = {
      ...project,
      characters: project.characters.map(character => ({
        ...character,
        basePortrait: {
          ...character.basePortrait!,
          cutout: testCutout(PNG_B) // fingerprint belongs to PNG_B, not dataUrl PNG_A
        }
      }))
    } as Project;
    expect(forged.characters[0].basePortrait?.cutout).toBeDefined();
    const parsed = ProjectSchema.parse(forged);
    const asset = parsed.characters[0].basePortrait!;
    expect(asset.cutout).toBeUndefined();
    expect(asset.dataUrl).toBe(PNG_A);
    expect(asset.meta?.status).toBe('approved');
    expect(getAssetDisplayDataUrl(asset)).toBe(PNG_A);
  });

  it('rejects untrusted derivative objects with extra keys and foreign fingerprints', () => {
    expect(sanitizePortraitCutout(PNG_A, { ...testCutout(PNG_A), injected: 'x' })).toBeUndefined();
    expect(sanitizePortraitCutout(PNG_A, testCutout(PNG_B))).toBeUndefined();
    expect(sanitizePortraitCutout(PNG_A, { ...testCutout(PNG_A), dataUrl: 'data:image/jpeg;base64,AAAA' })).toBeUndefined();
    const valid = sanitizePortraitCutout(PNG_A, testCutout(PNG_A));
    expect(valid?.dataUrl).toBe(CUTOUT_PNG);
    expect(valid?.sourceFingerprint).toBe(assetSourceFingerprint(PNG_A));
    expect(cutoutMatchesSource(valid, PNG_A)).toBe(true);
  });

  it('uses the validated derivative for display while references keep the original', () => {
    const project = approvedBaseProject();
    const base = project.characters[0].basePortrait!;
    expect(getAssetDisplayDataUrl(base)).toBe(CUTOUT_PNG);
    expect(getReadablePortrait(project, project.characters[0], 'neutral')?.cutout?.dataUrl).toBe(CUTOUT_PNG);
    expect(getReadablePortrait(project, project.characters[0], 'neutral')?.dataUrl).toBe(PNG_A);
    expect(resolveApprovedReference(project, project.characters[0], 'base')?.dataUrl).toBe(PNG_A);
    const target = getReadablePortraitTarget(project, project.characters[0], 'neutral');
    expect(target?.characterId).toBe('char-a');
    expect(target?.sourceFingerprint).toBe(assetSourceFingerprint(PNG_A));
  });

  it('requires a valid derivative for newly generated base/expression/pose but not scenes', () => {
    let project = approvedBaseProject();
    const baseTarget: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    expect(() => applyGeneratedAsset(project, baseTarget, generationResult(project, baseTarget, PNG_B, undefined)))
      .toThrow(/缺少有效的本地透明立绘/);
    expect(() => applyGeneratedAsset(project, baseTarget, generationResult(project, baseTarget, PNG_B, testCutout(PNG_C))))
      .toThrow(/缺少有效的本地透明立绘/);

    project = applyGeneratedAsset(project, baseTarget, generationResult(project, baseTarget, PNG_B, testCutout(PNG_B)));
    expect(project.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
    expect(project.characters[0].basePortrait?.cutout?.dataUrl).toBe(CUTOUT_PNG);
    const parsed = ProjectSchema.parse(project);
    expect(parsed.characters[0].basePortrait?.cutout?.dataUrl).toBe(CUTOUT_PNG);
    expect(parsed.characters[0].basePortrait?.dataUrl).toBe(PNG_B);

    const sceneProject = approvedScene(withCharacter(baseProject()));
    const sceneTarget: ImageTarget = { type: 'scene', id: 'scene-1' };
    const sceneResult = generationResult(sceneProject, sceneTarget, PNG_C, undefined);
    const appliedScene = applyGeneratedAsset(sceneProject, sceneTarget, sceneResult);
    expect(appliedScene.scenes[0].image?.dataUrl).toBe(PNG_C);
    expect(appliedScene.scenes[0].image?.cutout).toBeUndefined();
  });

  it('archives the old derivative bound to its own original when the base is replaced', () => {
    let project = approvedBaseProject();
    const oldBase = project.characters[0].basePortrait!;
    const target: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    project = applyGeneratedAsset(project, target, generationResult(project, target, PNG_C, testCutout(PNG_C)));
    project = confirmCharacterAsset(project, 'char-a', 'base');
    const archived = project.characters[0].assetArchive.find(entry => entry.kind === 'base' && entry.asset.dataUrl === PNG_A);
    expect(archived?.asset.cutout?.dataUrl).toBe(CUTOUT_PNG);
    expect(archived?.asset.cutout?.sourceFingerprint).toBe(assetSourceFingerprint(PNG_A));
    expect(project.characters[0].basePortrait?.cutout?.sourceFingerprint).toBe(assetSourceFingerprint(PNG_C));
    expect(getAssetDisplayDataUrl(archived!.asset)).toBe(CUTOUT_PNG);
  });

  it('rejects stale or cross-project optimization results', () => {
    let project = approvedBaseProject();
    const target = getReadablePortraitTarget(project, project.characters[0], 'neutral')!;
    const result = {
      projectId: project.id,
      characterId: target.characterId,
      kind: target.kind,
      slot: target.slot,
      sourceFingerprint: target.sourceFingerprint,
      cutout: testCutout(PNG_A)
    };
    project = applyPortraitCutoutResult(project, result);
    expect(project.characters[0].basePortrait?.cutout?.dataUrl).toBe(CUTOUT_PNG);

    const changed = {
      ...project,
      characters: project.characters.map(character => ({
        ...character,
        basePortrait: { dataUrl: PNG_C, meta: character.basePortrait?.meta }
      }))
    } as unknown as Project;
    expect(() => applyPortraitCutoutResult(changed, result)).toThrow(/发生变化/);
    expect(() => applyPortraitCutoutResult(project, { ...result, projectId: 'other-project' })).toThrow(/其他项目/);
  });

  it('validates an independently parsed asset shape, including optional cutout', () => {
    const withCutout = VisualAssetSchema.parse({ dataUrl: PNG_A, cutout: testCutout(PNG_A), meta: { id: 'm' } });
    expect(withCutout.cutout?.dataUrl).toBe(CUTOUT_PNG);
    const withoutCutout = VisualAssetSchema.parse({ dataUrl: PNG_B });
    expect(withoutCutout.cutout).toBeUndefined();
    const stale = VisualAssetSchema.parse({ dataUrl: PNG_A, cutout: testCutout(PNG_B) });
    expect(stale.cutout).toBeUndefined();
    expect(stale.dataUrl).toBe(PNG_A);
  });
});
