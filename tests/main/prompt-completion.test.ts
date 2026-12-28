import {describe,it,expect,vi} from 'vitest';
import {applyReadingPreparation,bookSourceFingerprint,getReadingAssetQueue,readingSceneAdmission} from '../../src/shared/reading-flow';
import {TextProviderConfigSchema,SceneSchema} from '../../src/shared/schema';
import {approvedStyle,baseProject,PNG_A} from '../helpers/visual-fixture';
import {prepareReadingSequence} from '../../src/main/reading-preparation';
import {checkSelectedCloseups,compileAutoCloseups} from '../../src/main/layered-analysis';

const config=TextProviderConfigSchema.parse({baseUrl:'http://127.0.0.1:9/v1',model:'director',contextTokens:1048576,maxTokens:8192});
const signal=new AbortController().signal;
const q=['小雨在站台拾起一双蓝色的手套。','她翻开左手手套，发现一枚铜钥匙。'];
const sample=()=>{
  const b=approvedStyle(baseProject(q[0]+'后来才知手套属于张先生。\n'+q[1]));
  const rows=q.map((quote,i)=>{
    const ref={paragraphId:'p-'+i,quote};
    return {start:ref,end:ref,focus:i?'藏在手套里的钥匙':'蓝手套'};
  });
  b.scenes=compileAutoCloseups(b,{closeups:rows},0,2,'director',{},true);
  b.scenes[0].closeupBeat!.origin='local';
  b.readingMode='production';
  b.readingPlan={...b.readingPlan,status:'draft',startIdx:0,endIdx:2};
  b.storyState={facts:[],identities:[],conflicts:[],windows:[],bookPreparation:{
    sourceFingerprint:bookSourceFingerprint(b),skipWhitespace:true,totalWindows:1,pace:'unified',pending:[],
    sourceChecks:[{start:0,end:2,facts:true,identity:true,coverage:true,closeups:true}]}};
  b.closeupWindows=[{start:0,end:2,state:'fallback',budget:2,selected:2,pending:2,rejected:0,reasons:{}}];
  return b;
};
function textService(reject=0) {
  const calls:string[][]=[];
  let reviews=0;
  const fetchFn:typeof fetch=async(url,init)=>{
    expect(String(url)).toMatch(/\/chat\/completions$/);
    const [sys,user]=JSON.parse(String(init?.body)).messages.map((m:{content:string})=>m.content);
    expect(user).not.toContain('张先生');
    const ids:string[]=JSON.parse(user).entries.map((r:{id:string})=>r.id);
    calls.push(ids);
    const verify=sys.includes('原文核对员');
    if(!verify) expect(sys).toContain('特写分镜师');
    if(verify) reviews++;
    const data=verify ? {reviews:ids.map((id,i)=>({id,matchesSource:reviews>reject || i===0 && ids.length>1,reason:'金属材质不符'}))} :
      {closeups:ids.map(id=>({id,focus:'钥匙',visualPrompt:'一枚铜钥匙露出边缘，斜向构图，背景虚化。'})).reverse()};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
  };
  return {fetchFn,calls};
}
describe('text-only draft completion',()=>{
  it('repairs a saved production draft before any image consent, rechecks only failed IDs and is idempotent',async()=>{
    const b=sample(),before=structuredClone(b),service=textService(1);
    const run=async(book:typeof b)=>applyReadingPreparation(book,await prepareReadingSequence(book,0,2,config,'',
      {wholeBook:true,mode:'prompts',fetchFn:service.fetchFn}));
    const complete=await run(b);
    const ids=b.scenes.map(s=>s.id);
    expect(service.calls).toEqual([ids,ids,[ids[1]],[ids[1]]]);
    expect(complete.scenes.every(s=>s.closeupBeat?.reviewed && s.prompt.trim())).toBe(true);
    expect(complete.closeupWindows?.[0]).toMatchObject({state:'complete',pending:0});
    expect(readingSceneAdmission(complete,0,2).issues.size).toBe(0);
    expect(getReadingAssetQueue(complete)).toEqual([]);
    expect(complete.readingPlan.status).toBe('draft');
    expect(complete.novel).toEqual(b.novel);
    expect(complete.readingProgress).toEqual(b.readingProgress);
    expect(b).toEqual(before);
    await run(complete);
    expect(service.calls).toHaveLength(4);
  });
  it('allows a paraphrased subject with exact evidence, but requires independent semantic review',async()=>{
    const b=sample();
    expect(b.scenes[1].closeupFocus).toBe('藏在手套里的钥匙');
    const service=textService(4);
    const result=await checkSelectedCloseups(b,b.scenes,config,'',signal,service.fetchFn);
    expect(service.calls).toHaveLength(8);
    expect(result[0].closeupBeat?.reviewed).toBe(true);
    expect(result[1]).toMatchObject({prompt:'',closeupBeat:{issue:'金属材质不符',reviewed:false}});
    const invalid={paragraphId:'p-0',quote:'根本没有这句话'};
    expect(compileAutoCloseups(b,{closeups:[{start:invalid,end:invalid,focus:'伪造'}]},0,2,'director',{},true)).toEqual([]);
  });
  it('drops a disputed label on the last pass without moving the source anchor',async()=>{
    const b=sample();
    const requests:Record<string,unknown>[]=[];
    const service=textService(3);
    const result=await checkSelectedCloseups(b,b.scenes,config,'',signal,async(url,init)=>{
      const {messages}=JSON.parse(String(init?.body));
      requests.push(JSON.parse(messages[1].content).entries.at(-1));
      return service.fetchFn(url,init);
    });
    expect(requests).toHaveLength(8);
    expect(requests[6]).not.toHaveProperty('focus');
    expect(requests[6].anchor).toBe(q[1]);
    expect(result[1].closeupBeat?.reviewed).toBe(true);
    expect(result[1].evidenceRefs).toEqual(b.scenes[1].evidenceRefs);
  });
  it('does not change hand-written, rejected or illustrated scenes, or submit them for repair',async()=>{
    const b=sample();
    b.scenes[0].artDraft='保留我的草稿';
    b.scenes[1].promptStatus='rejected';
    b.scenes.push(SceneSchema.parse({...b.scenes[0],id:'scene-3000',artDraft:undefined,image:{dataUrl:PNG_A}}));
    const fetchFn=vi.fn<typeof fetch>();
    const result=await prepareReadingSequence(b,0,2,config,'',{wholeBook:true,mode:'prompts',fetchFn});
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.project.scenes.map(s=>[s.artDraft,s.promptStatus,s.image?.dataUrl])).toEqual(b.scenes.map(s=>[s.artDraft,s.promptStatus,s.image?.dataUrl]));
    await expect(prepareReadingSequence({...b,readingPlan:{...b.readingPlan,status:'approved'}},0,2,config,'',
      {wholeBook:true,mode:'prompts',fetchFn})).rejects.toThrow();
  });
  it('fails closed on omitted, duplicate or unreviewed rows and respects cancellation',async()=>{
    const b=sample();
    const fetchFn=vi.fn<typeof fetch>(async()=>{
      const row={id:b.scenes[0].id,visualPrompt:'阳光下的一双蓝色手套'};
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({closeups:[row,row]})}}]});
    });
    const result=await checkSelectedCloseups(b,b.scenes,config,'',signal,fetchFn);
    expect(result.every(s=>s.prompt==='' && !s.closeupBeat?.reviewed)).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    const stop=new AbortController();
    stop.abort();
    await expect(checkSelectedCloseups(b,b.scenes,config,'',stop.signal,fetchFn)).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});

