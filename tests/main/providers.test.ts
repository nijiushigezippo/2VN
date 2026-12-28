import { describe, it, expect, vi } from 'vitest';
import { OpenAITextProvider, AnthropicTextProvider, OpenAIImageProvider, createTextProvider, createImageProvider } from '../../src/main/providers';
import { TextProviderConfig, ImageProviderConfig } from '../../src/shared/schema';

function mockFetch(status: number, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300, status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { get: (k: string) => headers[k.toLowerCase()] || null },
    arrayBuffer: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)
  });
}

const oaiCfg: TextProviderConfig = {
  protocol: 'openai-chat', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test',
  maxTokens: 100, timeoutMs: 5000, useMaxCompletionTokens: false, jsonMode: 'json_object',
  anthropicVersion: '2023-06-01'
};

const antCfg: TextProviderConfig = {
  ...oaiCfg, protocol: 'anthropic-messages',
  baseUrl: 'https://api.anthropic.com/v1', model: 'claude-test', jsonMode: 'none'
};

it.each([
  { config: oaiCfg, route: '/v1', response: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] } },
  { config: antCfg, route: '/anthropic', response: { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' } }
])('disables thinking on the official DeepSeek $config.protocol endpoint for generation and connection tests',
  async ({ config, route, response }) => {
    const fetch = mockFetch(200, response);
    const provider = createTextProvider({ ...config, baseUrl: `https://api.deepseek.com${route}`, model: 'deepseek-flash' }, 'fixture', fetch);
    const signal = new AbortController().signal;
    await expect(provider.generateJson('提取事实', '原文', signal)).resolves.toEqual({});
    await expect(provider.testConnection(signal)).resolves.toBeGreaterThanOrEqual(0);
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).thinking))
      .toEqual([{ type: 'disabled' }, { type: 'disabled' }]);
  });

describe('OpenAITextProvider', () => {
  it('correct wire format with Bearer auth', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider(oaiCfg, 'sk-testkey123', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, opts] = f.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(opts.method).toBe('POST');
    expect(opts.headers['Authorization']).toBe('Bearer sk-testkey123');
    expect(opts.headers['Content-Type']).toBe('application/json');
    const b = JSON.parse(opts.body);
    expect(b.model).toBe('gpt-test');
    expect(b.stream).toBe(false);
    expect(b.max_tokens).toBe(100);
    expect(b.thinking).toBeUndefined();
    expect(b.response_format).toEqual({ type: 'json_object' });
    expect(b.messages.length).toBe(2);
    expect(b.messages[0].role).toBe('system');
    expect(b.messages[1].role).toBe('user');
    expect(b.messages[1].content).toBe('段落原文');
  });

  it('omits auth header when empty key (local mode)', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider(oaiCfg, '', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(f.mock.calls[0][1].headers['Authorization']).toBeUndefined();
  });

  it('uses max_completion_tokens when configured', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider({ ...oaiCfg, useMaxCompletionTokens: true }, 'k', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    const b = JSON.parse(f.mock.calls[0][1].body);
    expect(b.max_completion_tokens).toBe(100);
    expect(b.max_tokens).toBeUndefined();
  });

  it('throws on HTTP 401', async () => {
    const f = mockFetch(401, { error: { message: 'Invalid' } });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow(/HTTP 401/);
  });

  it('passes the Retry-After delay to the scheduler when the service is rate limited', async () => {
    const f = mockFetch(429, { error: { message: 'Rate limit' } }, { 'retry-after': '15' });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal))
      .rejects.toMatchObject({ kind: 'http', httpStatus: 429, retryAfterMs: 15_000 });
  });

  it('throws on length truncation', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow(/长度被截断/);
  });

  it('handles JSON in code fences', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: '```json\n{"characters":[]}\n```' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    const r = await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(r).toEqual({ characters: [] });
  });

  it('throws on invalid JSON', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: 'not json at all' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow();
  });

  it('custom localhost base URL builds correct endpoint', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider({ ...oaiCfg, baseUrl: 'http://localhost:1234/v1' }, '', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(f.mock.calls[0][0]).toBe('http://localhost:1234/v1/chat/completions');
  });

  it('testConnection returns latency and uses minimal tokens', async () => {
    const f = mockFetch(200, { choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }] });
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    const lat = await p.testConnection(new AbortController().signal);
    expect(typeof lat).toBe('number');
    expect(lat).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(f.mock.calls[0][1].body).max_tokens).toBe(64);
    expect(JSON.parse(f.mock.calls[0][1].body).messages[0].content).toContain('JSON');
  });

  it('abort via signal throws cancel error', async () => {
    const f = vi.fn(() => new Promise((_, rej) => {
      const err: any = new Error('aborted'); err.name = 'AbortError'; rej(err);
    }));
    const p = new OpenAITextProvider(oaiCfg, 'k', f);
    const c = new AbortController();
    c.abort();
    await expect(p.generateJson('提取事实', '段落原文', c.signal)).rejects.toThrow(/请求已取消/);
  });
});

describe('AnthropicTextProvider', () => {
  it.each(['openai-chat', 'anthropic-messages'] as const)('recognizes Ark Flash Economy in %s and respects overrides', async protocol => {
    const fetch = mockFetch(200, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
      content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' });
    const config = { ...antCfg, protocol, baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v1',
      model: 'deepseek-v4-1-flash-economy-261017[1M]', preferDirectJson: true };
    for (const override of [{}, { thinkingMode: 'enabled' as const }, { model: 'unverified' },
      { baseUrl: 'https://example.com/api/coding/v1' }, { model: 'manual', thinkingMode: 'disabled' as const }]) {
      await createTextProvider({ ...config, ...override }, 'fixture', fetch)
        .generateJson('提取事实', '原文', new AbortController().signal);
    }
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).thinking?.type))
      .toEqual(['disabled', 'enabled', undefined, undefined, 'disabled']);
  });
  it('requests direct JSON for the verified Ark Coding Plan model only when analysis opts in', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' });
    const ark = { ...antCfg, baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v1',
      model: 'deepseek-v4-1-flash-261017[1M]' };
    const signal = new AbortController().signal;
    await createTextProvider({ ...ark, preferDirectJson: true }, 'fixture', f).generateJson('提取事实', '原文', signal);
    await createTextProvider(ark, 'fixture', f).generateJson('提取事实', '原文', signal);
    await createTextProvider({ ...antCfg, preferDirectJson: true }, 'fixture', f).generateJson('提取事实', '原文', signal);
    expect(f.mock.calls.map(([, options]) => JSON.parse(options.body).thinking))
      .toEqual([{ type: 'disabled' }, undefined, undefined]);
  });

  it('correct wire format with x-api-key header, no Bearer, no response_format', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn' });
    const p = new AnthropicTextProvider(antCfg, 'sk-ant-test123', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    const [url, opts] = f.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(opts.method).toBe('POST');
    expect(opts.headers['x-api-key']).toBe('sk-ant-test123');
    expect(opts.headers['anthropic-version']).toBe('2023-06-01');
    expect(opts.headers['Authorization']).toBeUndefined();
    const b = JSON.parse(opts.body);
    expect(b.model).toBe('claude-test');
    expect(b.max_tokens).toBe(100);
    expect(typeof b.system).toBe('string');
    expect(b.messages.length).toBe(1);
    expect(b.messages[0].role).toBe('user');
    expect(b.response_format).toBeUndefined();
    expect(b.thinking).toBeUndefined();
  });

  it('omits x-api-key when empty', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' });
    const p = new AnthropicTextProvider(antCfg, '', f);
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(f.mock.calls[0][1].headers['x-api-key']).toBeUndefined();
  });

  it('throws on max_tokens truncation', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: 'partial' }], stop_reason: 'max_tokens' });
    const p = new AnthropicTextProvider(antCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow(/长度被截断/);
  });

  it('throws on HTTP 403', async () => {
    const f = mockFetch(403, { error: { message: 'forbidden' } });
    const p = new AnthropicTextProvider(antCfg, 'k', f);
    await expect(p.generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow(/HTTP 403/);
  });

  it('testConnection returns latency', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn' });
    const p = new AnthropicTextProvider(antCfg, 'k', f);
    const lat = await p.testConnection(new AbortController().signal);
    expect(typeof lat).toBe('number');
    expect(lat).toBeGreaterThanOrEqual(0);
  });
});

describe('OpenAIImageProvider', () => {
  const imgCfg: ImageProviderConfig = {
    enabled: true, protocol: 'openai-images',
    baseUrl: 'https://api.openai.com/v1', model: 'dall-e-test',
    size: '1024x1024', timeoutMs: 5000,
    omitResponseFormat: false, useUrlResponse: false
  };

  it('b64_json: correct wire format, returns data URL', async () => {
    const fakeB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const f = mockFetch(200, { data: [{ b64_json: fakeB64 }] });
    const p = new OpenAIImageProvider(imgCfg, 'sk-imgkey', f);
    const result = await p.generate('test prompt', new AbortController().signal);
    expect(result).toMatch(/^data:image\/png;base64,/);
    const [url, opts] = f.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(opts.headers['Authorization']).toBe('Bearer sk-imgkey');
    const b = JSON.parse(opts.body);
    expect(b.model).toBe('dall-e-test');
    expect(b.prompt).toBe('test prompt');
    expect(b.size).toBe('1024x1024');
    expect(b.response_format).toBe('b64_json');
    expect(b.n).toBe(1);
  });

  it('omitResponseFormat: no response_format in body', async () => {
    const f = mockFetch(200, { data: [{ url: 'http://example.com/img.png' }] });
    const p = new OpenAIImageProvider({ ...imgCfg, omitResponseFormat: true, useUrlResponse: false }, 'k', f);
    // Without response_format and no b64_json, it should fail because only url present
    await expect(p.generate('test', new AbortController().signal)).rejects.toThrow();
    const b = JSON.parse(f.mock.calls[0][1].body);
    expect(b.response_format).toBeUndefined();
  });

  it('useUrlResponse: fetches image from URL and converts to data URL', async () => {
    const urlImgCfg = { ...imgCfg, useUrlResponse: true };
    const calls: any[] = [];
    const f = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes('images/generations')) {
        return {
          ok: true, status: 200,
          json: () => Promise.resolve({ data: [{ url: 'https://cdn.example.com/img.png' }] }),
          text: () => Promise.resolve(''),
          headers: { get: () => 'application/json' },
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(0))
        };
      }
      // image download
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return {
        ok: true, status: 200,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(''),
        headers: { get: (h: string) => h.toLowerCase() === 'content-type' ? 'image/png' : null },
        arrayBuffer: () => Promise.resolve(png.buffer)
      };
    });
    const p = new OpenAIImageProvider(urlImgCfg, 'k', f);
    const result = await p.generate('test', new AbortController().signal);
    expect(result).toMatch(/^data:image\/png;base64,/);
    expect(calls.length).toBe(2);
    expect(calls[0]).toContain('/images/generations');
    expect(calls[1]).toBe('https://cdn.example.com/img.png');
  });

  it('throws on HTTP error', async () => {
    const f = mockFetch(429, { error: { message: 'rate limit' } });
    const p = new OpenAIImageProvider(imgCfg, 'k', f);
    await expect(p.generate('test', new AbortController().signal)).rejects.toThrow(/HTTP 429/);
  });

  it('no auth when key empty', async () => {
    const f = mockFetch(200, { data: [{ b64_json: 'iVBORw0KGgo=' }] });
    const p = new OpenAIImageProvider(imgCfg, '', f);
    await p.generate('test', new AbortController().signal);
    expect(f.mock.calls[0][1].headers['Authorization']).toBeUndefined();
  });
});

describe('provider factory functions', () => {
  it('createTextProvider dispatches by protocol', () => {
    const oai = createTextProvider(oaiCfg, 'k', vi.fn());
    expect(oai).toBeInstanceOf(OpenAITextProvider);
    const ant = createTextProvider(antCfg, 'k', vi.fn());
    expect(ant).toBeInstanceOf(AnthropicTextProvider);
  });

  it('createImageProvider dispatches by protocol', () => {
    const cfg: ImageProviderConfig = { enabled: true, protocol: 'openai-images', baseUrl: 'https://api.openai.com/v1', model: 'dall-e-3', size: '1024x1024', timeoutMs: 5000, omitResponseFormat: false, useUrlResponse: false };
    const p = createImageProvider(cfg, 'k', vi.fn());
    expect(p).toBeInstanceOf(OpenAIImageProvider);
  });
});
