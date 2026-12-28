import {afterEach,describe,expect,it,vi} from 'vitest';
import {createProject,validateProject} from '../../src/shared/project-utils';
import {AppSettingsSchema} from '../../src/shared/schema';
import {acquireLock,cancelAll,isBusy,releaseLock} from '../../src/main/request-ctrl';
import {OpenAITextProvider,AnthropicTextProvider} from '../../src/main/providers';

const config=AppSettingsSchema.parse({schemaVersion:1}).textProvider;
const cfg={...config,model:'fixture',baseUrl:'http://127.0.0.1:10000/v1'};
const project=()=>createProject('甲说：“你好。”\r\n乙回答：“再见。”','原创测试');
afterEach(()=>{vi.unstubAllGlobals();cancelAll();});
describe('release regressions',()=>{
  it('rejects a missing original paragraph on project import',()=>{
    const p=project();p.novel.paragraphs.pop();
    expect(()=>validateProject(p)).toThrow(/覆盖/);
  });
  it('late finally from a canceled request cannot unlock a newer request',()=>{
    const old=acquireLock()!;cancelAll();const current=acquireLock()!;
    releaseLock(old);expect(isBusy()).toBe(true);releaseLock(current);expect(isBusy()).toBe(false);
  });
  it('aggregates Anthropic text blocks instead of dropping JSON fragments',async()=>{
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({content:[{type:'text',text:'{"characters":'},{type:'text',text:'[]}'}],stop_reason:'end_turn'})));
    const provider=new AnthropicTextProvider({...cfg,protocol:'anthropic-messages'},'',fetcher);
    expect(await provider.generateJson('提取事实','原文',new AbortController().signal)).toEqual({characters:[]});
  });
  it('redacts arbitrary provider keys echoed by an HTTP error',async()=>{
    const provider=new OpenAITextProvider(cfg,'private-fixture',vi.fn().mockResolvedValue(new Response('bad private-fixture',{status:401})));
    await expect(provider.testConnection(new AbortController().signal)).rejects.not.toThrow(/private-fixture/);
  });
  it('times out an unresponsive service',async()=>{
    const fetcher=vi.fn((_url:any,options:any)=>new Promise<Response>((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')))));
    const provider=new OpenAITextProvider({...cfg,timeoutMs:10},'',fetcher as typeof fetch);
    await expect(provider.testConnection(new AbortController().signal)).rejects.toThrow(/取消|超时/);
  });
});
