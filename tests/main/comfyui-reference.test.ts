import { describe, expect, it, vi } from 'vitest';
import { ComfyUIImageProvider } from '../../src/main/comfyui';
import { ComfyUIConfigSchema, MOSS_EDIT_DEFAULT_CONFIG } from '../../src/shared/schema';
import { editObjectInfo } from '../helpers/comfy-fixture';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const PNG_DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

const editConfig = (patch: Record<string, unknown> = {}) => ComfyUIConfigSchema.parse({
  ...MOSS_EDIT_DEFAULT_CONFIG,
  timeoutMs: 5000,
  testTimeoutMs: 1000,
  ...patch
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' }
});
const image = () => new Response(PNG, {
  headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) }
});

interface WireCall {
  pathname: string;
  method: string;
  body: unknown;
}

function record(input: RequestInfo | URL, init?: RequestInit): WireCall {
  return {
    pathname: new URL(String(input)).pathname,
    method: init?.method ?? 'GET',
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
  };
}

describe('reference-conditioned ComfyUI editing', () => {
  it('uploads the selected reference as multipart input and injects the returned scalar filename', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/object_info') return json(editObjectInfo());
      if (call.pathname === '/upload/image') {
        expect(call.method).toBe('POST');
        expect(call.body).toBeInstanceOf(FormData);
        const form = call.body as FormData;
        const file = form.get('image') as File;
        expect(file).toBeInstanceOf(File);
        expect(file.type).toBe('image/png');
        expect(file.name).toMatch(/^inkscene-ref-[a-z0-9-]+\.png$/);
        expect((await file.arrayBuffer()).byteLength).toBe(PNG.length);
        expect(form.get('type')).toBe('input');
        expect(form.get('overwrite')).toBe('false');
        return json({ name: 'uploaded-ref.png', subfolder: '', type: 'input' });
      }
      if (call.pathname === '/prompt') {
        const prompt = (call.body as any).prompt;
        expect(prompt['8'].class_type).toBe('LoadImage');
        expect(prompt['8'].inputs.image).toBe('uploaded-ref.png');
        expect(prompt['39'].inputs.prompt).toBe('把角色转成侧面视图');
        return json({ prompt_id: 'ref-job' });
      }
      if (call.pathname === '/history/ref-job') {
        return json({
          'ref-job': {
            outputs: {
              '8': { images: [{ filename: 'wrong-input.png', subfolder: '', type: 'output' }] },
              '9': { images: [{ filename: 'chosen.png', subfolder: 'rendered', type: 'output' }] }
            },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (call.pathname === '/view') {
        const url = new URL(String(input));
        expect(url.searchParams.get('filename')).toBe('chosen.png');
        expect(url.searchParams.get('subfolder')).toBe('rendered');
        expect(url.searchParams.get('type')).toBe('output');
        return image();
      }
      throw new Error(`unexpected ${call.pathname}`);
    });

    const provider = new ComfyUIImageProvider(editConfig(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    const dataUrl = await provider.generate('把角色转成侧面视图', new AbortController().signal, {
      references: [{ dataUrl: PNG_DATA_URL }]
    });
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(calls.map(call => call.pathname)).toEqual([
      '/object_info',
      '/upload/image',
      '/prompt',
      '/history/ref-job',
      '/view'
    ]);

    const promptCall = calls.find(call => call.pathname === '/prompt')!;
    expect((promptCall.body as any).prompt['9'].inputs.images).toEqual(['38', 0]);
  });

  it('rejects any reference count that does not match the one configured LoadImage binding before network calls', async () => {
    const fetchFn = vi.fn();
    const provider = new ComfyUIImageProvider(editConfig(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal, {
      references: [{ dataUrl: PNG_DATA_URL }, { dataUrl: PNG_DATA_URL }]
    })).rejects.toThrow(/数量/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('never silently falls back to text-to-image when an edit preset has no reference', async () => {
    const fetchFn = vi.fn();
    const provider = new ComfyUIImageProvider(editConfig(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal)).rejects.toThrow(/不会静默回退/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('rejects references on a T2I workflow that has no image input binding', async () => {
    const fetchFn = vi.fn();
    const t2i = ComfyUIConfigSchema.parse({ baseUrl: 'http://127.0.0.1:8188', imageBindings: [] });
    const provider = new ComfyUIImageProvider(t2i, '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal, {
      references: [{ dataUrl: PNG_DATA_URL }]
    })).rejects.toThrow(/没有参考图输入绑定/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('rejects an invalid upload response before submitting /prompt', async () => {
    const calls: WireCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/object_info') return json(editObjectInfo());
      if (call.pathname === '/upload/image') {
        return json({ name: '../escape.png', subfolder: '', type: 'input' });
      }
      throw new Error(`unexpected ${call.pathname}`);
    });
    const provider = new ComfyUIImageProvider(editConfig(), '', fetchFn as typeof fetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal, {
      references: [{ dataUrl: PNG_DATA_URL }]
    })).rejects.toThrow(/文件名无效/);
    expect(calls.map(call => call.pathname)).toEqual(['/object_info', '/upload/image']);
  });

  it('includes the upload in the overall deadline and never attempts /prompt after a timeout', async () => {
    const calls: WireCall[] = [];
    const pendingFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/object_info') return json(editObjectInfo());
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }) as unknown as typeof fetch;
    const provider = new ComfyUIImageProvider(editConfig({ timeoutMs: 60 }), '', pendingFetch, { pollIntervalMs: 5 });
    await expect(provider.generate('x', new AbortController().signal, {
      references: [{ dataUrl: PNG_DATA_URL }]
    })).rejects.toThrow(/超时/);
    expect(calls.map(call => call.pathname)).toEqual(['/object_info', '/upload/image']);
  });

  it('distinguishes user cancellation during upload and cleans up nothing unowned', async () => {
    const calls: WireCall[] = [];
    const pendingFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = record(input, init);
      calls.push(call);
      if (call.pathname === '/object_info') return json(editObjectInfo());
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }) as unknown as typeof fetch;
    const provider = new ComfyUIImageProvider(editConfig({ timeoutMs: 5000 }), '', pendingFetch, { pollIntervalMs: 5 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);
    await expect(provider.generate('x', controller.signal, {
      references: [{ dataUrl: PNG_DATA_URL }]
    })).rejects.toThrow(/取消/);
    expect(calls.map(call => call.pathname)).toEqual(['/object_info', '/upload/image']);
  });
});
