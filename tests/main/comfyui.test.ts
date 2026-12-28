import { IMAGE_PROMPT_TEMPLATE_VERSION } from '../../src/shared/image-prompt';
import { describe, it, expect, vi } from 'vitest';
import { ComfyUIImageProvider } from '../../src/main/comfyui';
import { createImageProvider } from '../../src/main/providers';
import { ComfyUIConfigSchema, ImageProviderConfigSchema } from '../../src/shared/schema';
import { getBuiltinWorkflow, pruneWorkflowToOutput } from '../../src/shared/comfy-workflow';
import { isValidDataImageUrl } from '../../src/shared/url-utils';

const PNG_BUDGET = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const config = (patch: Record<string, unknown> = {}) => ComfyUIConfigSchema.parse({
  baseUrl: 'http://127.0.0.1:8188',
  timeoutMs: 3000,
  testTimeoutMs: 1000,
  ...patch
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' }
});

const image = (buffer = PNG_BUDGET, mime = 'image/png') => new Response(buffer, {
  headers: { 'content-type': mime, 'content-length': String(buffer.length) }
});

interface WireCall {
  url: string;
  pathname: string;
  method: string;
  body: any;
  headers: Record<string, string>;
}

function record(input: RequestInfo | URL, init?: RequestInit): WireCall {
  const url = new URL(String(input));
  return {
    url: url.href,
    pathname: url.pathname,
    method: init?.method ?? 'GET',
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    headers: (init?.headers ?? {}) as Record<string, string>
  };
}

function mockObjectInfo(classes?: string[]): Record<string, any> {
  const workflow = getBuiltinWorkflow();
  const names = classes ?? Array.from(new Set(Object.values(workflow).map(node => node.class_type)));
  const info: Record<string, any> = {};
  for (const name of names) info[name] = { input: { required: {} } };
  if (info.UNETLoader) {
    info.UNETLoader.input.required.unet_name = [['moss_image_sft_bf16.safetensors', 'other.safetensors']];
  }
  if (info.CLIPLoader) {
    info.CLIPLoader.input.required.clip_name = [['qwen3.5_9b_int8_convrot.safetensors']];
    info.CLIPLoader.input.required.type = [['moss_image']];
  }
  if (info.VAELoader) {
    info.VAELoader.input.required.vae_name = [['flux2-vae.safetensors']];
  }
  if (info.LoraLoaderModelOnly) {
    info.LoraLoaderModelOnly.input.required.lora_name = [['KOOK-MOSS-SFT-观澜.safetensors']];
  }
  if (info.SeedVR2LoadDiTModel) {
    info.SeedVR2LoadDiTModel.input.required.model = [['seedvr2_ema_7b-Q8_0.gguf']];
  }
  if (info.SeedVR2LoadVAEModel) {
    info.SeedVR2LoadVAEModel.input.required.model = [['ema_vae_fp16.safetensors']];
  }
  return info;
}

describe('ComfyUI wire lifecycle', () => {
  it('preserves a configured reverse-proxy path when downloading the selected image', async () => {
    const paths: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (url.pathname === '/comfy/prompt') return json({ prompt_id: 'proxy-job' });
      if (url.pathname === '/comfy/history/proxy-job') return json({ 'proxy-job': { outputs: { '51': { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } }, status: { completed: true, status_str: 'success' } } });
      if (url.pathname === '/comfy/view') return image();
      throw new Error(`Wrong proxy route: ${url.pathname}`);
    });
    const provider = new ComfyUIImageProvider(config({ baseUrl: 'https://images.example.com/comfy' }), '', fetchFn);
    await expect(provider.generate('代理路径测试', new AbortController().signal)).resolves.toMatch(/^data:image\/png/);
    expect(paths).toEqual(['/comfy/prompt', '/comfy/history/proxy-job', '/comfy/view']);
  });

  it('receives a high-resolution PNG larger than 10MB and rejects a declared image over 32MB', async () => {
    const large = Buffer.alloc(11 * 1024 * 1024);
    PNG_BUDGET.copy(large);
    let overBudget = false;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'large-job' });
      if (pathname === '/history/large-job') return json({ 'large-job': { outputs: { '51': { images: [{ filename: 'large.png' }] } }, status: { completed: true } } });
      if (pathname === '/view') return overBudget
        ? new Response(PNG_BUDGET, { headers: { 'content-type': 'image/png', 'content-length': String(33 * 1024 * 1024) } })
        : image(large);
      throw new Error(pathname);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn);
    const dataUrl = await provider.generate('高清图片', new AbortController().signal);
    expect(isValidDataImageUrl(dataUrl)).toBe(true);
    expect(Buffer.from(dataUrl.split(',')[1], 'base64').byteLength).toBe(large.length);
    overBudget = true;
    await expect(provider.generate('超出限制', new AbortController().signal)).rejects.toThrow(/32MB/);
  });

  it('posts, polls, rejects node_errors-free queued task, and downloads the selected output node', async () => {
    const calls: WireCall[] = [];
    let historyCount = 0;
    const promptText = '他说：“你好”\n第二行 "quote" \\ slash';
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'pid-1', number: 1, node_errors: {} });
      if (call.pathname === '/history/pid-1') {
        historyCount++;
        if (historyCount === 1) return json({});
        return json({
          'pid-1': {
            outputs: {
              '9': { images: [{ filename: 'wrong-branch.png', subfolder: '', type: 'output' }] },
              '51': { images: [{ filename: 'target one.png', subfolder: 'sub dir', type: 'output' }] }
            },
            status: { status_str: 'success', completed: true, messages: [] }
          }
        });
      }
      if (call.pathname === '/queue') {
        return json({ queue_running: [[0, 'pid-1']], queue_pending: [] });
      }
      if (call.pathname === '/view') return image();
      throw new Error(`unexpected ${call.url}`);
    });

    const provider = new ComfyUIImageProvider(config(), 'sk-cloud-secret', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    const phases: string[] = [];
    const dataUrl = await provider.generate(promptText, new AbortController().signal, {
      onPhase: phase => phases.push(phase)
    });

    expect(isValidDataImageUrl(dataUrl)).toBe(true);
    expect(phases).toEqual(['submitting', 'queued', 'running', 'downloading']);
    const promptCall = calls.find(call => call.pathname === '/prompt')!;
    expect(promptCall.method).toBe('POST');
    expect(promptCall.headers['Content-Type']).toBe('application/json');
    expect(promptCall.headers['Authorization']).toBeUndefined();
    expect(typeof promptCall.body.client_id).toBe('string');
    expect(promptCall.body.client_id.length).toBeGreaterThan(10);
    expect(promptCall.body.prompt['57'].inputs.value).toBe(promptText);
    expect(promptCall.body.prompt['9']).toBeUndefined();
    expect(promptCall.body.prompt['46']).toBeDefined();
    expect(calls.every(call => new URL(call.url).origin === 'http://127.0.0.1:8188')).toBe(true);

    const viewCall = calls.find(call => call.pathname === '/view')!;
    const viewUrl = new URL(viewCall.url);
    expect(viewUrl.searchParams.get('filename')).toBe('target one.png');
    expect(viewUrl.searchParams.get('subfolder')).toBe('sub dir');
    expect(viewUrl.searchParams.get('type')).toBe('output');
    expect(viewUrl.pathname).toBe('/view');
  });

  it('uses the original SaveImage node 9 output and prunes the SeedVR2 branch', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') {
        expect(call.body.prompt['51']).toBeUndefined();
        expect(call.body.prompt['9']).toBeDefined();
        return json({ prompt_id: 'pid-original' });
      }
      if (call.pathname === '/history/pid-original') {
        return json({
          'pid-original': {
            outputs: { '9': { images: [{ filename: 'original.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true, messages: [] }
          }
        });
      }
      if (call.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
      if (call.pathname === '/view') return image();
      throw new Error(`unexpected ${call.url}`);
    });

    const provider = new ComfyUIImageProvider(config({ outputNodeId: '9' }), 'sk-should-not-be-sent', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    const dataUrl = await provider.generate('原图', new AbortController().signal);
    expect(isValidDataImageUrl(dataUrl)).toBe(true);
    expect(new URL(calls.find(call => call.pathname === '/view')!.url).searchParams.get('filename')).toBe('original.png');
  });

  it('rejects node_errors even when HTTP 200', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') {
        return json({
          prompt_id: 'pid-errors',
          node_errors: {
            '57': { class_type: 'PrimitiveStringMultiline', errors: [{ message: '提示词输入无效' }] }
          }
        });
      }
      if (pathname === '/queue') { expect(JSON.parse(String(init?.body))).toEqual({ delete: ['pid-errors'] }); return json({}); }
      if (pathname === '/interrupt') { expect(JSON.parse(String(init?.body))).toEqual({ prompt_id: 'pid-errors' }); return json({}); }
      throw new Error(`unexpected ${pathname}`);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/node_errors|提示词输入无效/);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('rejects non-empty node_errors in array form instead of starting to poll', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'pid-array-errors', node_errors: [{ message: 'bad graph' }] });
      if (pathname === '/queue') { expect(JSON.parse(String(init?.body))).toEqual({ delete: ['pid-array-errors'] }); return json({}); }
      if (pathname === '/interrupt') { expect(JSON.parse(String(init?.body))).toEqual({ prompt_id: 'pid-array-errors' }); return json({}); }
      throw new Error(`unexpected ${pathname}`);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/node_errors/);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('fails quickly on execution_error/OOM instead of polling until timeout', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'pid-oom', node_errors: {} });
      if (call.pathname === '/history/pid-oom') {
        return json({
          'pid-oom': {
            outputs: {},
            status: {
              status_str: 'error',
              completed: false,
              messages: [['execution_error', { exception_message: 'CUDA error: out of memory', node_id: '31' }]]
            }
          }
        });
      }
      throw new Error(`unexpected ${call.url}`);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/显存|内存不足/);
    expect(calls.map(call => call.pathname)).toEqual(['/prompt', '/history/pid-oom']);
  });

  it('reports execution_interrupted and completed-with-no-target-image clearly', async () => {
    const interruptedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'pid-int' });
      if (pathname === '/history/pid-int') {
        return json({ 'pid-int': { status: { status_str: 'success', messages: [['execution_interrupted', {}]] } } });
      }
      throw new Error(pathname);
    });
    const interrupted = new ComfyUIImageProvider(config(), '', interruptedFetch as typeof fetch, { pollIntervalMs: 5 });
    await expect(interrupted.generate('x', new AbortController().signal)).rejects.toThrow(/中断/);

    const noImageFetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'pid-empty' });
      if (pathname === '/history/pid-empty') {
        return json({
          'pid-empty': {
            outputs: { '9': { images: [{ filename: 'other.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true, messages: [] }
          }
        });
      }
      throw new Error(pathname);
    });
    const noImage = new ComfyUIImageProvider(config(), '', noImageFetch as typeof fetch, { pollIntervalMs: 5 });
    await expect(noImage.generate('x', new AbortController().signal)).rejects.toThrow(/输出节点 51/);
  });

  it('rejects malformed image MIME and unsafe data', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'pid-bad' });
      if (pathname === '/history/pid-bad') {
        return json({
          'pid-bad': {
            outputs: { '51': { images: [{ filename: 'bad.bin', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (pathname === '/view') return image(Buffer.from('not-an-image'), 'text/plain');
      throw new Error(pathname);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/MIME/);
  });
});

describe('ComfyUI submitted payload and diagnostics', () => {
  const spec = (patch: Record<string, unknown> = {}) => ({
    positive: '安静的走廊，雨后微光',
    negative: '人物、文字、水印、UI',
    type: 'background' as const,
    version: IMAGE_PROMPT_TEMPLATE_VERSION,
    ...patch
  });

  it('submits spec.negative only into the actual negative encoder and reports mapped payload', async () => {
    const calls: WireCall[] = [];
    const diagnostics: any[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'diag-1', node_errors: {} });
      if (call.pathname === '/history/diag-1') {
        return json({
          'diag-1': {
            outputs: { '51': { images: [{ filename: 'diag.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true, messages: [] }
          }
        });
      }
      if (call.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
      if (call.pathname === '/view') return image();
      throw new Error(`unexpected ${call.url}`);
    });
    const provider = new ComfyUIImageProvider(config(), 'sk-secret-never-logged', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    const dataUrl = await provider.generate(spec().positive, new AbortController().signal, {
      promptSpec: spec(),
      assetId: 'scene-3',
      onDiagnostic: diagnostic => diagnostics.push(diagnostic)
    });
    expect(isValidDataImageUrl(dataUrl)).toBe(true);

    const posted = calls.find(call => call.pathname === '/prompt')!.body.prompt;
    expect(posted['57'].inputs.value).toBe(spec().positive);
    expect(posted['36'].inputs.text).toBe(spec().negative);
    expect(posted['31'].inputs.negative).toEqual(['36', 0]);

    const validated = diagnostics.find(item => item.stage === 'validated');
    expect(validated.positive).toBe(spec().positive);
    expect(validated.negative).toBe(spec().negative);
    expect(validated.promptType).toBe('background');
    expect(validated.promptVersion).toBe(IMAGE_PROMPT_TEMPLATE_VERSION);
    expect(validated.routeId).toBe('moss-t2i');
    expect(validated.modelId).toBe('moss_image_sft_bf16.safetensors');
    expect(validated.referenceCount).toBe(0);
    expect(validated.assetId).toBe('scene-3');
    expect(validated.loraNodes[0]).toMatchObject({ nodeId: '41', classType: 'LoraLoaderModelOnly' });
    expect(diagnostics.find(item => item.stage === 'queued').taskId).toBe('diag-1');
    expect(diagnostics.find(item => item.stage === 'completed').taskId).toBe('diag-1');

    const serialized = JSON.stringify(diagnostics);
    expect(serialized).not.toContain('sk-secret-never-logged');
    expect(serialized).not.toContain('127.0.0.1:8188');
    expect(serialized).not.toContain('data:image');
    expect(serialized).not.toContain('diag.png');
  });

  it('keeps direct string calls unchanged but still validates the sampler graph', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/prompt') return json({ prompt_id: 'direct-string' });
      if (pathname === '/history/direct-string') {
        return json({
          'direct-string': {
            outputs: { '51': { images: [{ filename: 'x.png', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (pathname === '/view') return image();
      throw new Error(pathname);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await provider.generate('旧直接调用提示词', new AbortController().signal);
    const posted = fetchFn.mock.calls[0][1] && JSON.parse(String((fetchFn.mock.calls[0][1] as RequestInit).body)).prompt;
    expect(posted['57'].inputs.value).toBe('旧直接调用提示词');
    expect(posted['36'].inputs.text).toBe('');
  });

  it('accepts an imported layout with no negative signal, skips negative and explains why', async () => {
    const workflow = getBuiltinWorkflow();
    delete workflow['31'].inputs.negative;
    const calls: WireCall[] = [];
    const diagnostics: any[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'no-neg' });
      if (call.pathname === '/history/no-neg') {
        return json({
          'no-neg': {
            outputs: { '51': { images: [{ filename: 'x.png', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (call.pathname === '/view') return image();
      throw new Error(call.url);
    });
    const imported = config({
      workflowSource: 'imported',
      workflow,
      negativeNodeId: '',
      negativeInput: '',
      seedBindings: [{ nodeId: '31', input: 'seed' }, { nodeId: '46', input: 'seed' }]
    });
    const provider = new ComfyUIImageProvider(imported, '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await provider.generate(spec().positive, new AbortController().signal, {
      promptSpec: spec(),
      onDiagnostic: diagnostic => diagnostics.push(diagnostic)
    });
    const posted = calls.find(call => call.pathname === '/prompt')!.body.prompt;
    expect(posted['57'].inputs.value).toBe(spec().positive);
    expect(posted['36']).toBeUndefined();
    const validated = diagnostics.find(item => item.stage === 'validated');
    expect(validated.negative).toBe('');
    expect(validated.routeId).toBe('imported');
    expect(validated.warnings.join('')).toContain('负向提示词未提交');
  });

  it('rejects an imported background workflow that activates an unreviewed LoadImage', async () => {
    const workflow = getBuiltinWorkflow();
    workflow['99'] = { class_type: 'LoadImage', inputs: { image: 'old-screenshot.png' } };
    workflow['31'].inputs.latent_image = ['99', 0];
    const imported = config({
      workflowSource: 'imported',
      workflow,
      imageBindings: [{ nodeId: '99', input: 'image' }]
    });
    const provider = new ComfyUIImageProvider(imported, '', vi.fn() as typeof fetch);
    await expect(provider.generate('x', new AbortController().signal, {
      promptSpec: spec({ type: 'background' })
    })).rejects.toThrow(/LoadImage|图像条件/);
  });
});

describe('ComfyUI cancellation and timeout ownership', () => {
  it('fails immediately on an already-aborted signal without network calls', async () => {
    const fetchFn = vi.fn();
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    const controller = new AbortController();
    controller.abort();
    await expect(provider.generate('x', controller.signal)).rejects.toThrow(/取消/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('on cancel deletes and interrupts only its own prompt id', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'pid-own', node_errors: {} });
      if (call.pathname === '/history/pid-own') return json({});
      if (call.pathname === '/queue') {
        if (call.method === 'POST') return json({});
        return json({ queue_running: [[0, 'pid-own']], queue_pending: [[1, 'other-client']] });
      }
      if (call.pathname === '/interrupt') return json({});
      throw new Error(call.url);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch, { pollIntervalMs: 10 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    await expect(provider.generate('x', controller.signal)).rejects.toThrow(/取消/);

    const queuePosts = calls.filter(call => call.pathname === '/queue' && call.method === 'POST');
    expect(queuePosts).toHaveLength(1);
    expect(queuePosts[0].body).toEqual({ delete: ['pid-own'] });
    const interrupt = calls.filter(call => call.pathname === '/interrupt');
    expect(interrupt).toHaveLength(1);
    expect(interrupt[0].body).toEqual({ prompt_id: 'pid-own' });
    expect(interrupt[0].body).not.toEqual({});
    expect(calls.some(call => JSON.stringify(call.body ?? {}).includes('other-client') && call.method === 'POST')).toBe(false);
    expect(calls.some(call => call.pathname.includes('clear'))).toBe(false);
  });

  it('times out and cleans up only the owned task', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/prompt') return json({ prompt_id: 'pid-timeout', node_errors: {} });
      if (call.pathname === '/history/pid-timeout') return json({});
      if (call.pathname === '/queue') {
        if (call.method === 'POST') return json({});
        return json({ queue_running: [[0, 'pid-timeout']], queue_pending: [] });
      }
      if (call.pathname === '/interrupt') return json({});
      throw new Error(call.url);
    });
    const provider = new ComfyUIImageProvider(config({ timeoutMs: 80 }), '', fetchFn as typeof fetch, { pollIntervalMs: 10 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/超时/);
    const queueDelete = calls.find(call => call.pathname === '/queue' && call.method === 'POST');
    const interrupt = calls.find(call => call.pathname === '/interrupt');
    expect(queueDelete?.body).toEqual({ delete: ['pid-timeout'] });
    expect(interrupt?.body).toEqual({ prompt_id: 'pid-timeout' });
  });
});

describe('ComfyUI connection test', () => {
  it('reads system_stats and object_info without enqueueing generation', async () => {
    const calls: WireCall[] = [];
    const objectInfo = mockObjectInfo();
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/system_stats') return json({ system: { os: 'test' } });
      if (call.pathname === '/object_info') return json(objectInfo);
      throw new Error(`unexpected ${call.url}`);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch);
    const latency = await provider.testConnection(new AbortController().signal);
    expect(latency).toBeGreaterThanOrEqual(0);
    expect(calls.map(call => `${call.method} ${call.pathname}`)).toEqual([
      'GET /system_stats',
      'GET /object_info'
    ]);
    expect(calls.some(call => call.pathname === '/prompt')).toBe(false);
  });

  it('reports missing node classes for the selected upscaled output', async () => {
    const objectInfo = mockObjectInfo();
    delete objectInfo.SeedVR2LoadDiTModel;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/system_stats') return json({ system: {} });
      if (pathname === '/object_info') return json(objectInfo);
      throw new Error(pathname);
    });
    const provider = new ComfyUIImageProvider(config(), '', fetchFn as typeof fetch);
    await expect(provider.testConnection(new AbortController().signal)).rejects.toThrow(/SeedVR2LoadDiTModel/);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not require SeedVR2 nodes when output is the original node 9', async () => {
    const classes = Array.from(new Set(Object.values(pruneWorkflowToOutput(getBuiltinWorkflow(), '9')).map(node => node.class_type)));
    const objectInfo = mockObjectInfo(classes);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/system_stats') return json({ system: {} });
      if (pathname === '/object_info') return json(objectInfo);
      throw new Error(pathname);
    });
    const provider = new ComfyUIImageProvider(config({ outputNodeId: '9' }), '', fetchFn as typeof fetch);
    await expect(provider.testConnection(new AbortController().signal)).resolves.toBeGreaterThanOrEqual(0);
  });

  it('reports model choice mismatches and unavailable services', async () => {
    const objectInfo = mockObjectInfo();
    objectInfo.UNETLoader.input.required.unet_name = [['other.safetensors']];
    const mismatchFetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/system_stats') return json({ system: {} });
      if (pathname === '/object_info') return json(objectInfo);
      throw new Error(pathname);
    });
    const mismatch = new ComfyUIImageProvider(config(), '', mismatchFetch as typeof fetch);
    await expect(mismatch.testConnection(new AbortController().signal)).rejects.toThrow(/unet_name/);

    const offline = new ComfyUIImageProvider(config(), '', vi.fn().mockRejectedValue(new TypeError('fetch failed')) as typeof fetch);
    await expect(offline.testConnection(new AbortController().signal)).rejects.toThrow(/无法连接 ComfyUI/);
  });
});

describe('provider routing', () => {
  it('routes comfyui protocol without sending the cloud key or falling back to OpenAI', () => {
    const imageConfig = ImageProviderConfigSchema.parse({
      enabled: true,
      protocol: 'comfyui',
      baseUrl: 'https://cloud-images.example.com/v1',
      model: 'dall-e-3',
      comfyui: { baseUrl: 'http://127.0.0.1:8188' }
    });
    const provider = createImageProvider(imageConfig, 'sk-cloud-key', vi.fn());
    expect(provider).toBeInstanceOf(ComfyUIImageProvider);
  });
});
