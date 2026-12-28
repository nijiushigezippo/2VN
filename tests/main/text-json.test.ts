import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicTextProvider, OpenAITextProvider } from '../../src/main/providers';
import { TextProviderConfigSchema, type TextProviderProtocol } from '../../src/shared/schema';

const protocols: TextProviderProtocol[] = ['openai-chat', 'anthropic-messages'];

function provider(protocol: TextProviderProtocol, fetcher: typeof fetch, timeoutMs = 300000) {
  const config = TextProviderConfigSchema.parse({
    protocol,
    baseUrl: 'http://127.0.0.1:8888/v1',
    model: 'fixture-json',
    maxTokens: 2048,
    timeoutMs
  });
  return protocol === 'openai-chat'
    ? new OpenAITextProvider(config, '', fetcher)
    : new AnthropicTextProvider(config, '', fetcher);
}

function pendingFetch() {
  return vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  })) as unknown as typeof fetch;
}

function modelResponse(protocol: TextProviderProtocol, payload: unknown) {
  const content = JSON.stringify(payload);
  return new Response(JSON.stringify(protocol === 'openai-chat'
    ? { choices: [{ message: { content }, finish_reason: 'stop' }] }
    : { content: [{ type: 'text', text: content }], stop_reason: 'end_turn' }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(protocols)('%s generic JSON generation', protocol => {
  it('uses the protocol wire adapter, custom token budget and returns a parsed object', async () => {
    const fetcher = vi.fn(async () => modelResponse(protocol, { face: '清秀', hair: '乌黑长发' }));
    const result = await provider(protocol, fetcher as typeof fetch).generateJson(
      '只返回角色设计 JSON',
      '角色：林溪',
      new AbortController().signal,
      { maxTokens: 512 }
    );
    expect(result).toEqual({ face: '清秀', hair: '乌黑长发' });
    const body = JSON.parse(String(fetcher.mock.calls[0][1]!.body));
    expect(body.model).toBe('fixture-json');
    if (protocol === 'openai-chat') {
      expect(body.messages[0]).toEqual({ role: 'system', content: '只返回角色设计 JSON' });
      expect(body.messages[1]).toEqual({ role: 'user', content: '角色：林溪' });
      expect(body.max_tokens).toBe(512);
      expect(body.response_format).toEqual({ type: 'json_object' });
    } else {
      expect(body.system).toBe('只返回角色设计 JSON');
      expect(body.messages[0]).toEqual({ role: 'user', content: '角色：林溪' });
      expect(body.max_tokens).toBe(512);
      expect(body.response_format).toBeUndefined();
    }
  });

  it('reports an oversized wait as timeout rather than cancellation and clears its timer', async () => {
    vi.useFakeTimers();
    const pending = pendingFetch();
    const request = provider(protocol, pending).generateJson(
      'system', 'user', new AbortController().signal, { timeoutMs: 5000 }
    ).catch(error => error);
    await vi.advanceTimersByTimeAsync(5000);
    const error = await request;
    expect(error.message).toContain('超时');
    expect(error.message).not.toContain('请求已取消');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a user cancellation distinct from the model deadline', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const request = provider(protocol, pendingFetch(), 5000).generateJson(
      'system', 'user', controller.signal
    ).catch(error => error);
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    expect((await request).message).toBe('请求已取消');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not call the provider for an already-cancelled request', async () => {
    const fetcher = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(provider(protocol, fetcher).generateJson('s', 'u', controller.signal))
      .rejects.toThrow('请求已取消');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects non-object JSON outputs instead of returning arbitrary wire text', async () => {
    const fetcher = vi.fn(async () => modelResponse(protocol, ['not', 'an', 'object']));
    await expect(provider(protocol, fetcher as typeof fetch).generateJson('s', 'u', new AbortController().signal))
      .rejects.toThrow(/不是有效 JSON 对象/);
  });
});
