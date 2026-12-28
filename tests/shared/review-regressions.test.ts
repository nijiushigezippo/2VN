import { expect, it } from 'vitest';
import { ComfyUIConfigSchema, MOSS_EDIT_DEFAULT_CONFIG } from '../../src/shared/schema';
import { validateComfyConfig } from '../../src/shared/comfy-workflow';
import { confirmCharacterAsset, getReadablePortrait, normalizePortraitEmotion } from '../../src/shared/visual-workflow';
import { assetSourceProblem } from '../../src/renderer/visual-helpers';
import { approvedBaseProject, addApprovedExpression, PNG_B } from '../helpers/visual-fixture';

it('permits explicit UI confirmation of a legacy expression once its current base is approved', () => {
  let project = approvedBaseProject();
  project.characters[0].expressionPortraits.happy = { dataUrl: PNG_B };
  expect(assetSourceProblem(project, project.characters[0], project.characters[0].expressionPortraits.happy)).toBeNull();
  project = confirmCharacterAsset(project, 'char-a', 'expression', 'happy');
  expect(project.characters[0].expressionPortraits.happy?.meta?.status).toBe('approved');
  expect(project.characters[0].expressionPortraits.happy?.dataUrl).toBe(PNG_B);
});

it.each(['高兴', '低声微笑', 'smiling', 'happy'])('uses the approved happy portrait for %s', emotion => {
  const project = addApprovedExpression(approvedBaseProject());
  expect(getReadablePortrait(project, project.characters[0], emotion)).toBe(project.characters[0].expressionPortraits.happy);
  expect(normalizePortraitEmotion('未知的叙事情绪')).toBeNull();
});

it('rejects unsupported multi-image bindings during configuration validation', () => {
  const config = ComfyUIConfigSchema.parse({ ...MOSS_EDIT_DEFAULT_CONFIG, imageBindings: [{ nodeId: '8', input: 'image' }, { nodeId: '8', input: 'image' }] });
  expect(validateComfyConfig(config).ok).toBe(false);
  expect(validateComfyConfig(config).errors.join('')).toContain('只支持一个参考图输入');
});
