import { describe, expect, it } from 'vitest';
import {
  applyReferenceBindings,
  getBuiltinEditWorkflow,
  MOSS_EDIT_BINDINGS,
  resolveWorkflow,
  validateComfyConfig,
  validateWorkflowTemplate
} from '../../src/shared/comfy-workflow';
import { AppSettingsSchema, ComfyUIConfigSchema, MOSS_EDIT_DEFAULT_CONFIG } from '../../src/shared/schema';

describe('MOSS edit workflow', () => {
  it('resolves the bundled native edit graph and validates its documented bindings', () => {
    const config = ComfyUIConfigSchema.parse(MOSS_EDIT_DEFAULT_CONFIG);
    expect(config.preset).toBe('moss-edit');
    expect(config.imageBindings).toEqual([{ nodeId: '8', input: 'image' }]);
    expect(resolveWorkflow(config)['8']).toMatchObject({ class_type: 'LoadImage', inputs: { image: 'reference.png' } });
    expect(validateWorkflowTemplate(getBuiltinEditWorkflow(), MOSS_EDIT_BINDINGS).ok).toBe(true);
    expect(validateComfyConfig(config).ok).toBe(true);
  });

  it('requires at least one image binding for the edit preset', () => {
    const config = ComfyUIConfigSchema.parse({ ...MOSS_EDIT_DEFAULT_CONFIG, imageBindings: [] });
    expect(validateComfyConfig(config)).toMatchObject({ ok: false });
    expect(validateComfyConfig(config).errors.join('')).toContain('LoadImage');
  });

  it('rejects image bindings that overlap text/seed fields, use non-LoadImage nodes, or are unreachable', () => {
    const workflow = getBuiltinEditWorkflow();
    expect(validateWorkflowTemplate(workflow, {
      ...MOSS_EDIT_BINDINGS,
      imageBindings: [{ nodeId: '39', input: 'prompt' }]
    }).errors.join('')).toMatch(/冲突/);
    expect(validateWorkflowTemplate(workflow, {
      ...MOSS_EDIT_BINDINGS,
      imageBindings: [{ nodeId: '38', input: 'samples' }]
    }).errors.join('')).toMatch(/LoadImage/);
    const disconnected = getBuiltinEditWorkflow();
    disconnected['9'].inputs.images = ['30', 0];
    expect(validateWorkflowTemplate(disconnected, MOSS_EDIT_BINDINGS).errors.join(''))
      .toMatch(/参考图节点 8 不在输出节点 9 的依赖图中/);
  });

  it('injects uploaded scalar filenames into the exact bindings without mutating the template', () => {
    const template = getBuiltinEditWorkflow();
    const original = template['8'].inputs.image;
    const request = resolveWorkflow(ComfyUIConfigSchema.parse(MOSS_EDIT_DEFAULT_CONFIG));
    expect(applyReferenceBindings(request, MOSS_EDIT_BINDINGS.imageBindings, ['uploaded/ref.png'])['8'].inputs.image)
      .toBe('uploaded/ref.png');
    expect(template['8'].inputs.image).toBe(original);
    expect(() => applyReferenceBindings(request, MOSS_EDIT_BINDINGS.imageBindings, [])).toThrow(/数量/);
    expect(() => applyReferenceBindings(request, [{ nodeId: '39', input: 'prompt' }], ['x'])).toThrow(/LoadImage/);
  });

  it('adds an independent edit config to old settings without changing the T2I config', () => {
    const parsed = AppSettingsSchema.parse({
      schemaVersion: 1,
      imageProvider: { enabled: true, protocol: 'comfyui', comfyui: { baseUrl: 'http://127.0.0.1:8188', outputNodeId: '9' } }
    });
    expect(parsed.imageProvider.comfyui.preset).toBe('moss-t2i');
    expect(parsed.imageProvider.comfyui.imageBindings).toEqual([]);
    expect(parsed.imageProvider.comfyuiReference.preset).toBe('moss-edit');
    expect(parsed.imageProvider.comfyuiReference.positiveNodeId).toBe('39');
    expect(parsed.imageProvider.comfyuiReference.negativeNodeId).toBe('36');
    expect(parsed.imageProvider.comfyuiReference.outputNodeId).toBe('9');
    expect(parsed.imageProvider.comfyuiReference.seedBindings).toEqual([{ nodeId: '37', input: 'seed' }]);
    expect(parsed.imageProvider.comfyuiReference.imageBindings).toEqual([{ nodeId: '8', input: 'image' }]);
  });
});
