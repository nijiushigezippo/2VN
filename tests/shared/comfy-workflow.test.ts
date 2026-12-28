import { IMAGE_PROMPT_TEMPLATE_VERSION } from '../../src/shared/image-prompt';
import { describe, it, expect, vi } from 'vitest';
import {
  analyzeWorkflowSubmission,
  buildRequestWorkflow,
  describeComfyConfig,
  getBuiltinEditWorkflow,
  getBuiltinWorkflow,
  MOSS_BINDINGS,
  MOSS_EDIT_BINDINGS,
  modelChoiceMismatches,
  parseApiWorkflowText,
  prepareWorkflowForStorage,
  pruneWorkflowToOutput,
  validateComfyConfig,
  validateWorkflowTemplate
} from '../../src/shared/comfy-workflow';
import { AppSettingsSchema, ComfyUIConfigSchema } from '../../src/shared/schema';
import { COMFY_DEFAULT_BASE_URL, COMFY_GENERATION_TIMEOUT_MS, COMFY_TEST_TIMEOUT_MS } from '../../src/shared/comfy-constants';
import { buildExpressionPrompt } from '../../src/shared/prompts';

const comfyConfig = (patch: Record<string, unknown> = {}) =>
  ComfyUIConfigSchema.parse({ ...patch });

describe('ComfyUI workflow validation and pruning', () => {
  it('keeps random and fixed seeds within SeedVR2 uint32 bounds', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
    try {
      const request = buildRequestWorkflow(getBuiltinWorkflow(), MOSS_BINDINGS, '边界种子');
      expect(request['31'].inputs.seed).toBe(4294967295);
      expect(request['46'].inputs.seed).toBe(4294967295);
      expect(ComfyUIConfigSchema.safeParse({ fixedSeed: 4294967296 }).success).toBe(false);
    } finally { random.mockRestore(); }
  });

  it('validates model options from V3 COMBO schemas', () => {
    const workflow = { '48': { class_type: 'SeedVR2LoadDiTModel', inputs: { model: 'missing.gguf' } } };
    const info = { SeedVR2LoadDiTModel: { input: { required: { model: ['COMBO', { options: ['installed.gguf'] }] } } } };
    expect(modelChoiceMismatches(workflow, info).join('')).toContain('missing.gguf');
    workflow['48'].inputs.model = 'installed.gguf';
    expect(modelChoiceMismatches(workflow, info)).toEqual([]);
  });

  it('accepts the bundled MOSS template with the documented bindings', () => {
    const result = validateWorkflowTemplate(getBuiltinWorkflow(), MOSS_BINDINGS);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('reports missing or linked prompt fields before submit', () => {
    const workflow = getBuiltinWorkflow();
    expect(validateWorkflowTemplate(workflow, { ...MOSS_BINDINGS, positiveNodeId: '999' }).errors.join('')).toContain('不存在');
    expect(validateWorkflowTemplate(workflow, { ...MOSS_BINDINGS, positiveInput: 'missing' }).errors.join('')).toContain('没有输入字段');
    expect(validateWorkflowTemplate(workflow, { ...MOSS_BINDINGS, positiveNodeId: '29', positiveInput: 'text' }).errors.join('')).toContain('连线');
    expect(validateWorkflowTemplate(workflow, { ...MOSS_BINDINGS, outputNodeId: '999' }).errors.join('')).toContain('输出节点');
  });

  it('prunes to the explicitly selected output and never mutates the template', () => {
    const template = getBuiltinWorkflow();
    const upscaled = pruneWorkflowToOutput(template, '51');
    expect(Object.keys(upscaled)).toEqual(expect.arrayContaining(['51', '46', '48', '45', '37', '31', '57']));
    expect(upscaled['9']).toBeUndefined();
    expect(upscaled['57'].inputs.value).toBe(template['57'].inputs.value);

    const original = pruneWorkflowToOutput(template, '9');
    expect(original['9']).toBeDefined();
    expect(original['46']).toBeUndefined();
    expect(original['51']).toBeUndefined();
    expect(original['48']).toBeUndefined();
    expect(original['57']).toBeDefined();
    expect(template['57'].inputs.value).not.toBe('');

    const selected = validateWorkflowTemplate(template, { ...MOSS_BINDINGS, outputNodeId: '9' });
    expect(selected.ok).toBe(true);
    const output9 = buildRequestWorkflow(template, { ...MOSS_BINDINGS, outputNodeId: '9' }, '原图提示词', 'random', 0, () => 7);
    expect(output9['31'].inputs.seed).toBe(7);
    expect(output9['46']).toBeUndefined();
  });

  it('injects quoted/newline text safely and keeps stored template immutable', () => {
    const template = getBuiltinWorkflow();
    const prompt = '他说：“你好”\n第二行 "quote" \\ slash';
    const request = buildRequestWorkflow(template, MOSS_BINDINGS, prompt, 'fixed', 123456);
    expect(request['57'].inputs.value).toBe(prompt);
    expect(request['31'].inputs.seed).toBe(123456);
    expect(request['46'].inputs.seed).toBe(123456);
    expect(template['57'].inputs.value).toBe('在此填写已审核的画面提示词');
    expect(template['31'].inputs.seed).toBe(607737269456692);
    expect(request['57']).not.toBe(template['57']);
  });

  it('randomizes seeds on a clone only', () => {
    const template = getBuiltinWorkflow();
    const first = buildRequestWorkflow(template, MOSS_BINDINGS, 'a', 'random', 0, () => 11);
    const second = buildRequestWorkflow(template, MOSS_BINDINGS, 'b', 'random', 0, () => 12);
    expect(first['31'].inputs.seed).toBe(11);
    expect(second['31'].inputs.seed).toBe(12);
    expect(template['31'].inputs.seed).toBe(607737269456692);
  });
});

function minimalWorkflow(patch: {
  cfg?: number;
  negative?: boolean;
  positiveLink?: unknown;
  negativeLink?: unknown;
  latentLink?: unknown;
} = {}) {
  const workflow: Record<string, any> = {
    '1': { class_type: 'SaveImage', inputs: { images: ['2', 0] } },
    '2': {
      class_type: 'KSampler',
      inputs: {
        model: ['8', 0],
        seed: 1,
        steps: 1,
        cfg: patch.cfg ?? 3,
        sampler_name: 'euler',
        scheduler: 'normal',
        positive: patch.positiveLink ?? ['3', 0],
        negative: patch.negativeLink ?? (patch.negative === false ? undefined : ['4', 0]),
        latent_image: patch.latentLink ?? ['7', 0],
        denoise: 1
      }
    },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'positive', clip: ['6', 0] } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: 'negative', clip: ['6', 0] } },
    '6': { class_type: 'CLIPLoader', inputs: { clip_name: 'clip.safetensors' } },
    '7': { class_type: 'EmptyLatentImage', inputs: { width: 1, height: 1, batch_size: 1 } },
    '8': { class_type: 'UNETLoader', inputs: { unet_name: 'moss.safetensors' } }
  };
  for (const [nodeId, node] of Object.entries(workflow)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (value === undefined) delete node.inputs[input];
    }
    if (Object.keys(node.inputs).length === 0) delete workflow[nodeId];
  }
  return workflow;
}

const MINIMAL_BINDINGS = {
  positiveNodeId: '3',
  positiveInput: 'text',
  negativeNodeId: '4',
  negativeInput: 'text',
  outputNodeId: '1',
  seedBindings: [{ nodeId: '2', input: 'seed' }]
};

const promptSpec = (patch: Partial<{ positive: string; negative: string; type: string; version: string }> = {}) => ({
  positive: patch.positive ?? '安静的走廊，雨后微光',
  negative: patch.negative ?? '人物、文字、水印',
  type: (patch.type ?? 'background') as 'background',
  version: patch.version ?? IMAGE_PROMPT_TEMPLATE_VERSION
});

describe('actual sampler branch mapping and submission gating', () => {
  it('rejects a positive binding that only feeds the negative branch', () => {
    const workflow = minimalWorkflow({ positiveLink: ['4', 0], negativeLink: ['3', 0] });
    const result = validateWorkflowTemplate(workflow, MINIMAL_BINDINGS);
    expect(result.ok).toBe(false);
    expect(result.errors.join('')).toMatch(/正向.*负向分支|负向.*正向分支/);
  });

  it('writes negative text only into the connected negative condition', () => {
    const request = buildRequestWorkflow(
      minimalWorkflow(),
      MINIMAL_BINDINGS,
      promptSpec().positive,
      'fixed',
      9,
      undefined,
      { promptSpec: promptSpec() }
    );
    expect(request['3'].inputs.text).toBe(promptSpec().positive);
    expect(request['4'].inputs.text).toBe(promptSpec().negative);

    const analysis = analyzeWorkflowSubmission(request, MINIMAL_BINDINGS, { promptSpec: promptSpec() });
    expect(analysis.ok).toBe(true);
    expect(analysis.mappedPositive).toBe(promptSpec().positive);
    expect(analysis.mappedNegative).toBe(promptSpec().negative);
    expect(analysis.negativeWritable).toBe(true);
    expect(analysis.routeId).toBe('custom');
    expect(analysis.modelId).toBe('moss.safetensors');
  });

  it('does not submit negative text when CFG <= 1 or no negative branch exists', () => {
    const cfgOne = buildRequestWorkflow(
      minimalWorkflow({ cfg: 1 }),
      MINIMAL_BINDINGS,
      'P',
      'fixed',
      1,
      undefined,
      { promptSpec: promptSpec({ positive: 'P', negative: 'N' }) }
    );
    expect(cfgOne['4'].inputs.text).toBe('negative');
    const cfgAnalysis = analyzeWorkflowSubmission(cfgOne, MINIMAL_BINDINGS, {
      promptSpec: promptSpec({ positive: 'P', negative: 'N' })
    });
    expect(cfgAnalysis.negativeWritable).toBe(false);
    expect(cfgAnalysis.warnings.join('')).toContain('负向提示词未提交');

    const noNegative = buildRequestWorkflow(
      minimalWorkflow({ negative: false }),
      MINIMAL_BINDINGS,
      'P',
      'fixed',
      1,
      undefined,
      { promptSpec: promptSpec({ positive: 'P', negative: 'N' }) }
    );
    const noNegativeAnalysis = analyzeWorkflowSubmission(noNegative, MINIMAL_BINDINGS, {
      workflowSource: 'imported',
      promptSpec: promptSpec({ positive: 'P', negative: 'N' })
    });
    expect(noNegativeAnalysis.ok).toBe(true);
    expect(noNegativeAnalysis.negativeWritable).toBe(false);
    expect(noNegativeAnalysis.mappedNegative).toBe('');
    expect(noNegativeAnalysis.warnings.join('')).toContain('没有负向条件信号');
  });

  it('rejects active LoadImage/ControlNet conditioning for background targets', () => {
    const withImage = minimalWorkflow({ latentLink: ['9', 0] });
    withImage['9'] = { class_type: 'LoadImage', inputs: { image: 'game-screenshot.png' } };
    const imageAnalysis = analyzeWorkflowSubmission(withImage, MINIMAL_BINDINGS, {
      promptSpec: promptSpec(),
      referenceCount: 0
    });
    expect(imageAnalysis.ok).toBe(false);
    expect(imageAnalysis.errors.join('')).toContain('LoadImage');

    const withControl = minimalWorkflow();
    withControl['10'] = { class_type: 'ControlNetApplyAdvanced', inputs: { model: ['8', 0] } };
    withControl['2'].inputs.model = ['10', 0];
    const controlAnalysis = analyzeWorkflowSubmission(withControl, MINIMAL_BINDINGS, {
      promptSpec: promptSpec()
    });
    expect(controlAnalysis.ok).toBe(false);
    expect(controlAnalysis.errors.join('')).toMatch(/IPAdapter\/ControlNet/);
  });

  it('keeps approved role img2img but blocks extra unbound reference nodes', () => {
    const roleWorkflow = minimalWorkflow();
    roleWorkflow['9'] = { class_type: 'LoadImage', inputs: { image: 'approved.png' } };
    roleWorkflow['2'].inputs.latent_image = ['9', 0];
    const roleBindings = { ...MINIMAL_BINDINGS, imageBindings: [{ nodeId: '9', input: 'image' }] };
    const ok = analyzeWorkflowSubmission(roleWorkflow, roleBindings, {
      promptSpec: promptSpec({ type: 'expression' }),
      referenceCount: 1
    });
    expect(ok.ok).toBe(true);

    roleWorkflow['10'] = { class_type: 'LoadImage', inputs: { image: 'extra.png' } };
    roleWorkflow['2'].inputs.latent_image = ['10', 0];
    const blocked = analyzeWorkflowSubmission(roleWorkflow, roleBindings, {
      promptSpec: promptSpec({ type: 'expression' }),
      referenceCount: 1
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errors.join('')).toContain('未绑定');
  });

  it('rejects UI terms in joined/extra active constant text conditions', () => {
    const joined = minimalWorkflow({ positiveLink: ['9', 0] });
    joined['9'] = {
      class_type: 'ConditioningCombine',
      inputs: { conditioning_1: ['3', 0], conditioning_2: ['10', 0] }
    };
    joined['10'] = {
      class_type: 'CLIPTextEncode',
      inputs: { text: '画面下方预留对话框区域，并绘制状态栏', clip: ['6', 0] }
    };
    const analysis = analyzeWorkflowSubmission(joined, { ...MINIMAL_BINDINGS, positiveNodeId: '3' }, {
      promptSpec: promptSpec({ type: 'event_cg' })
    });
    expect(analysis.ok).toBe(false);
    expect(analysis.errors.join('')).toContain('界面术语');
  });

  it('uses the bundled MOSS edit sampler positive/negative branches independently', () => {
    const analysis = analyzeWorkflowSubmission(getBuiltinEditWorkflow(), MOSS_EDIT_BINDINGS, {
      promptSpec: promptSpec({ type: 'expression', positive: '改变表情', negative: '文字' }),
      referenceCount: 1
    });
    expect(analysis.ok).toBe(true);
    expect(analysis.samplerId).toBe('37');
    expect(analysis.cfg).toBe(4);
    expect(analysis.positiveNodeId).toBe('39');
    expect(analysis.negativeNodeId).toBe('36');
    expect(analysis.negativeWritable).toBe(true);
  });
});

describe('ComfyUI API-format import validation', () => {
  it('accepts a flat API workflow', () => {
    const imported = parseApiWorkflowText(JSON.stringify({
      '1': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'x' } },
      '2': { class_type: 'VAEDecode', inputs: {} }
    }));
    expect(imported.nodeCount).toBe(2);
    expect(imported.workflow['1'].class_type).toBe('SaveImage');
  });

  it('rejects the canvas nodes/links format with export instructions', () => {
    expect(() => parseApiWorkflowText(JSON.stringify({ nodes: [], links: [] })))
      .toThrow(/API.*导出|Save \(API Format\)/);
  });

  it('rejects malformed or non-API JSON', () => {
    expect(() => parseApiWorkflowText('not json')).toThrow(/JSON/);
    expect(() => parseApiWorkflowText(JSON.stringify({ '1': { inputs: {} } }))).toThrow(/class_type/);
    expect(() => parseApiWorkflowText(JSON.stringify([]))).toThrow(/API 格式/);
  });

  it('requires an actual imported template when source is imported', () => {
    const result = validateComfyConfig({ ...comfyConfig({ workflowSource: 'imported' }), workflow: null });
    expect(result.ok).toBe(false);
    expect(result.errors.join('')).toContain('没有有效模板');
  });

  it('clears the stored positive prompt but keeps the rest of the template', () => {
    const workflow = getBuiltinWorkflow();
    workflow['57'].inputs.value = '导入文件里残留的旧提示词';
    const stored = prepareWorkflowForStorage(workflow, MOSS_BINDINGS);
    expect(stored['57'].inputs.value).toBe('');
    expect(stored['31'].inputs.steps).toBe(25);
    expect(workflow['57'].inputs.value).toBe('导入文件里残留的旧提示词');
    expect(describeComfyConfig(comfyConfig()).seeds).toBe('31.seed、46.seed');
  });
});

describe('expression prompt extension', () => {
  it('appends a small explicit expression instruction to the approved base prompt', () => {
    expect(buildExpressionPrompt('角色：甲。', 'happy')).toBe('角色：甲。\n表情：高兴。尝试保持发型、服装与画风一致。');
  });
});

describe('saved settings compatibility', () => {
  it('keeps old OpenAI Images settings and adds independent ComfyUI defaults', () => {
    const parsed = AppSettingsSchema.parse({
      schemaVersion: 1,
      imageProvider: {
        enabled: true,
        protocol: 'openai-images',
        baseUrl: 'https://images.example.com/v1',
        model: 'dall-e-3',
        size: '1792x1024',
        timeoutMs: 90000,
        omitResponseFormat: true,
        useUrlResponse: true
      }
    });
    expect(parsed.imageProvider.protocol).toBe('openai-images');
    expect(parsed.imageProvider.baseUrl).toBe('https://images.example.com/v1');
    expect(parsed.imageProvider.model).toBe('dall-e-3');
    expect(parsed.imageProvider.comfyui.baseUrl).toBe(COMFY_DEFAULT_BASE_URL);
    expect(parsed.imageProvider.comfyui.timeoutMs).toBe(COMFY_GENERATION_TIMEOUT_MS);
    expect(parsed.imageProvider.comfyui.testTimeoutMs).toBe(COMFY_TEST_TIMEOUT_MS);
    expect(parsed.imageProvider.comfyui.positiveNodeId).toBe('57');
    expect(parsed.imageProvider.comfyui.negativeNodeId).toBe('36');
    expect(parsed.imageProvider.comfyui.outputNodeId).toBe('51');
    expect(parsed.imageProvider.comfyui.seedBindings).toEqual([
      { nodeId: '31', input: 'seed' },
      { nodeId: '46', input: 'seed' }
    ]);
  });

  it('parses a ComfyUI selection without cloud model name or key fields', () => {
    const parsed = AppSettingsSchema.parse({
      schemaVersion: 1,
      imageProvider: {
        enabled: true,
        protocol: 'comfyui',
        baseUrl: 'https://unused.example.com/v1',
        comfyui: {
          baseUrl: 'http://[::1]:8188',
          outputNodeId: '9'
        }
      }
    });
    expect(parsed.imageProvider.protocol).toBe('comfyui');
    expect(parsed.imageProvider.model).toBe('');
    expect(parsed.imageProvider.comfyui.baseUrl).toBe('http://[::1]:8188');
    expect(parsed.imageProvider.comfyui.outputNodeId).toBe('9');
  });

  it('keeps missing image settings on the historical OpenAI default', () => {
    const parsed = AppSettingsSchema.parse({ schemaVersion: 1 });
    expect(parsed.imageProvider.protocol).toBe('openai-images');
    expect(parsed.imageProvider.comfyui.workflowSource).toBe('builtin');
  });
});
