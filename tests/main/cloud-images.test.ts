import { describe, it, expect, vi } from 'vitest';
import { CLOUDS, CLOUD_PROTOCOLS, type CloudProtocol } from '../../src/shared/cloud-images';
import { AppSettingsSchema } from '../../src/shared/schema';
import { createImageProvider } from '../../src/main/providers';
import { generateImageAsset } from '../../src/main/image-pipeline';
import { backgroundProfileFingerprint } from '../../src/shared/background-reuse';
import { approvedBaseProject, approvedScene, testCutout, PNG_A } from '../helpers/visual-fixture';
import { usesCloudGeneration, imageServiceConfigured } from '../../src/renderer/reading';

const key = 'only-for-provider';
const link = 'https://cdn.example.com/p.png?signature=temporary';
const signal = new AbortController().signal;
const config = (protocol:CloudProtocol, cloudModel?:string) => AppSettingsSchema.parse({
  schemaVersion:1, imageProvider:{enabled:true, protocol, cloudModel, model:'ignored',baseUrl:'http://localhost:8188'}
});
const result = (p:CloudProtocol) => p === 'dashscope'
  ? {output:{choices:[{message:{content:[{image:link}]}}]}}
  : p === 'siliconflow' ? {images:[{url:link}]} : {data:[{url:link}]};
const png = () => new Response(Buffer.from(PNG_A.split(',')[1],'base64'));
const make = (fetchFn:typeof fetch) => createImageProvider(config('ark').imageProvider,key,fetchFn);

describe('domestic cloud image providers',()=>{
  for(const protocol of CLOUD_PROTOCOLS) {
    const platform = CLOUDS[protocol];
    for(const model of platform.models) {
      it('submits a single paid request per asset via '+ protocol + '/' + model.id, async()=>{
        const settings = config(protocol,model.id);
        const calls: RequestInit[] = [];
        const fetchFn: typeof fetch = async (url,init) => {
          calls.push(init!);
          if(String(url)===link) return png();
          expect(url).toBe(platform.endpoint);
          return Response.json(result(protocol));
        };
        const project = approvedScene(approvedBaseProject());
        for(const type of ['character','scene'] as const) {
          const portrait = type==='character';
          const target = {type,id: portrait?'char-a':'scene-1'};
          const response = await generateImageAsset(project,target,settings,key,{
            requestId:'one',fresh:true,fetchFn,
            matting:{ensureAvailable:async()=>{}, process:async input=>testCutout(input.sourceDataUrl)}
          },signal);
          expect(response.dataUrl).toBe(PNG_A);
          expect(response.asset.meta?.generationModel).toBe(model.id);
          expect(!!response.asset.cutout).toBe(portrait);
          expect(usesCloudGeneration(target,settings)).toBe(true);
          expect(calls).toHaveLength(2);
          const [submission, download] = calls.splice(0);
          expect(submission).toMatchObject({method:'POST',redirect:'error',headers:{Authorization:'Bearer '+key}});
          expect(download.headers).toBeUndefined();
          expect(download.redirect).toBe('error');
          const body = JSON.parse(String(submission.body));
          const size = portrait ? model.portrait : model.landscape;
          expect(body.model).toBe(model.id);
          expect(body.batch_size).toBeUndefined();
          if(protocol==='dashscope') {
            expect(body.parameters).toMatchObject({n:1,size:size.replace('x','*'),prompt_extend:false});
            expect(body.input.messages[0].content[0].text).toBe(response.asset.meta?.prompt);
          } else {
            expect(body.prompt).toBe(response.asset.meta?.prompt);
            if(protocol==='siliconflow') expect(body.image_size).toBe(portrait?'896x1152':'1344x768');
            else expect(body.size).toBe(size);
            if(protocol==='ark') expect(Object.keys(body).sort()).toEqual(['model','prompt','response_format','size']);
          }
        }
        expect(imageServiceConfigured(settings,{text:true,image:false},false)).toBe(false);
        expect(usesCloudGeneration({type:'character',id:'char-a',kind:'pose',pose:'sitting'},settings)).toBe(false);
      });
    }
  }

  it('uses landscape sizing for event CG and decodes inline bytes', async()=>{
    const fetchFn = vi.fn(async (_url:RequestInfo|URL,_opts?:RequestInit)=>
      Response.json({data:[{b64_json:PNG_A.split(',')[1]}]}));
    expect(await make(fetchFn).generate('细节',signal,{promptSpec:{
      positive:'细节',negative:'',type:'event_cg',version:'1'
    }})).toBe(PNG_A);
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body)).size).toBe('2048x1152');
  });

  it('blocks references outside the opted-in model, task and request limit before submission',async()=>{
    const fetchFn=vi.fn(async()=>Response.json(result('ark')));
    const [flash,pro,other]=CLOUDS.ark.models;
    for (const [model,enabled,type,count] of [
      [flash,false,'event_cg',1], [pro,true,'event_cg',1], [other,true,'event_cg',1],
      [flash,true,'character',1], [flash,true,'event_cg',5]
    ] as const) {
      const provider=createImageProvider({...config('ark',model.id).imageProvider,arkReferences:enabled},key,fetchFn);
      await expect(provider.generate('x',signal,{
        promptSpec:{positive:'x',negative:'',type,version:'1'},
        references:Array.from({length:count},()=>({dataUrl:PNG_A}))
      })).rejects.toThrow('不支持参考图');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('uses an anonymous non-billable network probe', async()=>{
    const fetchFn=vi.fn(async (_url:RequestInfo|URL,_opts?:RequestInit)=>new Response(null,{status:405}));
    await make(fetchFn).testConnection(signal);
    const req=fetchFn.mock.calls[0][1]!;
    expect(req.method).toBe('HEAD');
    expect(req.body).toBeUndefined();
    expect(req.headers).toBeUndefined();
  });

  it('isolates model profiles and fails closed on a model from another platform',()=>{
    const profiles=CLOUD_PROTOCOLS.flatMap(p=>CLOUDS[p].models.map(m=>
      backgroundProfileFingerprint(config(p,m.id).imageProvider)));
    expect(new Set(profiles).size).toBe(profiles.length);
    expect(()=>createImageProvider(config('ark','glm-image').imageProvider,key)).toThrow('重新选择');
    expect(()=>createImageProvider(config('zhipu').imageProvider,'')).toThrow('API Key');
  });

  it.each(['http://example.com/a','https://localhost/a','https://127.0.0.1/a','https://key@cdn.example.com/'])(
    'does not follow unsafe URLs %s',async url=>{
      const fetchFn=vi.fn(async()=>Response.json({data:[{url}]}));
      await expect(make(fetchFn).generate('x',signal)).rejects.toThrow('不安全');
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

  it('keeps keys and signed URLs out of errors and diagnostics without resubmission',async()=>{
    const logs:unknown[]=[];
    const fetchFn=vi.fn(async()=>Response.json({error:{message:key+link}},{status:429}));
    await expect(make(fetchFn).generate('x',signal,{onDiagnostic:d=>logs.push(d)})).rejects.toThrow(/限流/);
    expect(JSON.stringify(logs)).not.toMatch(/only-for-provider|signature/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['InvalidParameter.UnsupportedParameter', null, 'The parameter sequential_image_generation is not supported', 'sequential_image_generation', '不支持'],
    ['InvalidParameter', 'size', 'invalid size', 'size', '尺寸'],
    ['InvalidParameter', 'image[0]', 'invalid input', 'image', '参考图'],
    ['InvalidParameter.TaskTypeConstraint', null, 'mismatch', undefined, '任务类型']
  ] as const)('explains Ark parameter failures without echoing the provider response (%s, %s)',async(code,param,detail,field,hint)=>{
    const logs:unknown[]=[];
    const message=detail+' '+key+' '+link+' data:image/png;base64,private 私密正文';
    const fetchFn=vi.fn(async()=>Response.json({error:{code,param,message}},{status:400}));
    const failure=make(fetchFn).generate('x',signal,{onDiagnostic:d=>logs.push(d)});
    await expect(failure).rejects.toThrow(hint);
    await expect(failure).rejects.toThrow(code);
    expect(logs[1]).toMatchObject({stage:'failed',errorCode:code,...(field ? {errorParameter:field} : {})});
    expect(JSON.stringify(logs)).not.toMatch(/only-for-provider|signature|data:image|私密正文/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('never copies unrecognized Ark codes or parameters into diagnostics',async()=>{
    const logs:unknown[]=[];
    const error={code:'InvalidParameter.PrivateText',param:'PrivateName',message:'PrivateText'};
    const fetchFn=vi.fn(async()=>Response.json({error},{status:400}));
    await expect(make(fetchFn).generate('x',signal,{onDiagnostic:d=>logs.push(d)})).rejects.toThrow('HTTP 400');
    expect(JSON.stringify(logs)).not.toContain('Private');
    expect(logs[1]).not.toHaveProperty('errorCode');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('blocks rejected, corrupt and oversized responses',async()=>{
    await expect(make(async()=>Response.json({data:[{task_status:'FAILED',task_error_code:'image_unsafe'}]}))
      .generate('x',signal)).rejects.toThrow('审核');
    for(const download of [new Response('not a png'),new Response('x',{headers:{'content-length':'99999999'}})]) {
      await expect(make(async url=>url===link ? download : Response.json(result('ark')))
        .generate('x',signal)).rejects.toThrow(/限制|损坏/);
    }
  });

  it('does not submit after cancellation or fetch the link after abort',async()=>{
    const controller=new AbortController();
    const fetchFn=vi.fn(async()=>{controller.abort();return Response.json(result('ark'));});
    for(let i=0;i<2;i++) await expect(make(fetchFn).generate('x',controller.signal)).rejects.toThrow(/停止|取消/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('times out a stalled POST without another charge',async()=>{
    vi.useFakeTimers();
    try {
      const fetchFn=vi.fn((_url:RequestInfo|URL,init?:RequestInit)=>new Promise<Response>((_,reject)=>
        init!.signal!.addEventListener('abort',()=>reject(new Error('timeout')))));
      const pending=expect(make(fetchFn).generate('x',signal)).rejects.toThrow('请求超时');
      await vi.advanceTimersByTimeAsync(180001);
      await pending;
      expect(fetchFn).toHaveBeenCalledTimes(1);
    } finally {vi.useRealTimers();}
  });
});
