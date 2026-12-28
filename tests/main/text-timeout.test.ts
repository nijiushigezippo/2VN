import {afterEach, describe, expect, it, vi} from 'vitest';
import {AnthropicTextProvider, OpenAITextProvider} from '../../src/main/providers';
import {TextProviderConfigSchema, type TextProviderProtocol} from '../../src/shared/schema';
import {TEXT_ANALYSIS_TIMEOUT_MS, TEXT_CONNECTION_TEST_TIMEOUT_MS} from '../../src/shared/constants';

const protocols: TextProviderProtocol[] = ['openai-chat', 'anthropic-messages'];
function provider(protocol: TextProviderProtocol, fetcher: typeof fetch, timeoutMs=1000) {
  const config = TextProviderConfigSchema.parse({protocol,baseUrl:'http://127.0.0.1:8888/v1',model:'fixture',maxTokens:16384,timeoutMs});
  return protocol==='openai-chat' ? new OpenAITextProvider(config,'',fetcher) : new AnthropicTextProvider(config,'',fetcher);
}
function pendingFetch() {
  return vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((_resolve,reject)=>{
    options.signal!.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});
  })) as unknown as typeof fetch;
}
function success(protocol: TextProviderProtocol) {
  const content=JSON.stringify({characters:[],scenes:[],dialogueLines:[]});
  return new Response(JSON.stringify(protocol==='openai-chat'
    ? {choices:[{message:{content},finish_reason:'stop'}]}
    : {content:[{type:'text',text:content}],stop_reason:'end_turn'}));
}
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

describe.each(protocols)('%s timeout and cancellation', protocol=>{
  it('reports a slow response as timeout rather than user cancellation',async()=>{
    vi.useFakeTimers();
    const request=provider(protocol,pendingFetch()).generateJson('提取事实', '段落原文', new AbortController().signal).catch(e=>e);
    await vi.advanceTimersByTimeAsync(1000);
    const error=await request;
    expect(error.message).toContain('超时');
    expect(error.message).toContain('1 秒');
    expect(error.message).not.toContain('请求已取消');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a caller cancellation distinct and removes its timeout',async()=>{
    vi.useFakeTimers();
    const controller=new AbortController();
    const request=provider(protocol,pendingFetch()).generateJson('提取事实', '段落原文', controller.signal).catch(e=>e);
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    expect((await request).message).toBe('请求已取消');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not send a request for an already-cancelled operation',async()=>{
    const fetcher=vi.fn();
    const controller=new AbortController();controller.abort();
    await expect(provider(protocol,fetcher).generateJson('提取事实', '段落原文', controller.signal)).rejects.toThrow('请求已取消');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('covers the response body with the same deadline',async()=>{
    vi.useFakeTimers();
    const fetcher=vi.fn(async(_url:unknown,options:RequestInit)=>({ok:true,json:()=>new Promise((_resolve,reject)=>{
      options.signal!.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});
    })})) as unknown as typeof fetch;
    const request=provider(protocol,fetcher).generateJson('提取事实', '段落原文', new AbortController().signal).catch(e=>e);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await request).message).toContain('超时');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('accepts a response that finishes before the configured longer deadline',async()=>{
    vi.useFakeTimers();
    const fetcher=vi.fn(()=>new Promise<Response>(resolve=>setTimeout(()=>resolve(success(protocol)),1500)));
    const request=provider(protocol,fetcher as typeof fetch,3000).generateJson('提取事实', '段落原文', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await request).toEqual({characters:[],scenes:[],dialogueLines:[]});
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses a short connection-test deadline and preserves the analysis token budget',async()=>{
    vi.useFakeTimers();
    const budget: number[]=[];
    let calls=0;
    const fetcher=vi.fn((url:unknown,options:RequestInit)=>{
      budget.push(JSON.parse(String(options.body)).max_tokens);
      if(++calls===1)return pendingFetch()(String(url),options);
      return Promise.resolve(success(protocol));
    });
    const p=provider(protocol,fetcher as typeof fetch,TEXT_ANALYSIS_TIMEOUT_MS);
    const connection=p.testConnection(new AbortController().signal).catch(e=>e);
    await vi.advanceTimersByTimeAsync(TEXT_CONNECTION_TEST_TIMEOUT_MS);
    expect((await connection).message).toContain('15 秒');
    await p.generateJson('提取事实', '段落原文', new AbortController().signal);
    expect(budget).toEqual([64,16384]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not label a transport AbortError as a user cancellation',async()=>{
    const fetcher=vi.fn().mockRejectedValue(new DOMException('Transport aborted','AbortError'));
    await expect(provider(protocol,fetcher).generateJson('提取事实', '段落原文', new AbortController().signal)).rejects.toThrow('连接意外中断');
  });
});

it('defaults novel analysis to a five-minute deadline',()=>{
  expect(TextProviderConfigSchema.parse({}).timeoutMs).toBe(300000);
});
