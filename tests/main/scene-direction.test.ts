import {describe,expect,it,vi} from 'vitest';
import {planSceneDirection,applySceneDirection} from '../../src/main/scene-direction';
import {prepareReadingSequence} from '../../src/main/reading-preparation';
import {createProject,validateProject} from '../../src/shared/project-utils';
import {compileSceneTimeline,directionIndex,resolvePresentationBackground} from '../../src/shared/presentation-scene';
import {applyReadingPreparation,approveReadingPlan,getReadingAssetQueue,requiredReadingBackgrounds,bookSourceFingerprint} from '../../src/shared/reading-flow';
import {SceneSchema,TextProviderConfigSchema,type Project} from '../../src/shared/schema';
import {inspectBackgrounds} from '../../src/shared/scene-audit';
import {resolveVisualPresentation} from '../../src/shared/visual-shot-resolver';
import {readerCoverage} from '../../src/shared/reader-coverage';
import {smartRepair} from '../../src/shared/smart-repair';
import {createLiveSignatureCache} from '../../src/renderer/live-reader';
import {PNG_A,STYLE} from '../helpers/visual-fixture';

const signal=new AbortController().signal;
const text=['公安部特案组办公室，窗外，大雨哗哗。','他声称是医院里的心理医师。','他们在网吧通宵玩游戏。',
  '“别去医院。”','局长只好将车开进了下街派出所。','接着，问询从头开始。','所有灯光消失。','灯光再次亮起。'];
const make=(lines=text)=>{
  const book=createProject(lines.join('\n'),'调度');
  book.visualStyle={...book.visualStyle,...STYLE,status:'approved'};
  return book;
};
const shot=(a:number,b:number,location:string,kind='establish',frame='current',quote=text[a])=>({
  from:'p-'+a,through:'p-'+b,quote,kind,location,frame,reason:'现场依据'
});
const base=[shot(0,1,'特案组办公室'),shot(2,3,'网吧'),shot(4,5,'下街派出所'),
  shot(6,6,'','blank'),shot(7,7,'下街派出所','restore')];
async function direct(book:Project,timeline=base,start=0,end=book.novel.paragraphs.length) {
  const plan=await planSceneDirection(book,start,end,{generateJson:async()=>({timeline})},signal);
  return applySceneDirection(book,plan);
}
function place(book:Project,index:number) {return resolvePresentationBackground(book,index).scene?.location;}
function painted(book:Project) {
  return {...book,scenes:book.scenes.map(s=>({...s,promptStatus:'approved' as const,prompt:s.location,
    image:{dataUrl:PNG_A,meta:{id:'img-'+s.id,kind:'base' as const,status:'approved' as const,
      styleVersion:book.visualStyle.version,designVersion:0,promptVersion:0,baseId:null,referenceId:null,createdAt:'',
      prompt:'',approvalMode:'manual' as const}}}))};
}
describe('model scene direction',()=>{
  it('binds real settings, ignores a mention, reuses on return and does not overwrite the source or reveal future artwork',async()=>{
    const book=make();
    book.scenes=[SceneSchema.parse({id:'scene-1',paragraphStartIdx:1,paragraphEndIdx:2,narrativeFrame:'current',
      location:'医院',evidenceRefs:[{paragraphId:'p-1',quote:'医院'}]})];
    const next=validateProject(JSON.parse(JSON.stringify(await direct(book))));
    expect(next.novel).toEqual(book.novel);
    expect(directionIndex(next)?.full).toBe(true);
    expect(requiredReadingBackgrounds(next,0,8).map(s=>s.location)).toEqual(['特案组办公室','网吧','下街派出所']);
    expect(requiredReadingBackgrounds(next,7,8).map(s=>s.location)).toEqual(['下街派出所']);
    expect(place(next,1)).toBe('特案组办公室');
    expect(place(next,3)).toBe('网吧');
    expect(place(next,7)).toBe('下街派出所');
    expect(inspectBackgrounds(next).pending).toEqual([]);
    expect(smartRepair(next).ids).toEqual(inspectBackgrounds(next).required);
    const ready=validateProject(painted(next));
    const show=(i:number)=>resolveVisualPresentation(ready,i,ready.novel.paragraphs[i].start).background;
    expect(show(0).candidates).toHaveLength(0);
    expect(show(1).candidates[0]?.scene.location).toBe('特案组办公室');
    expect(show(2).candidates).toHaveLength(0);
    expect(show(3).candidates[0]?.scene.location).toBe('网吧');
    expect(show(6).intentionalBlank).toBe(true);
    expect(show(7).candidates[0]?.scene.location).toBe('下街派出所');
    expect(show(1).candidates[0]?.scene.location).toBe('特案组办公室');
  });

  it('preserves an explicit manual range and invalidates live output when only direction changes',async()=>{
    const initial=await direct(make());
    const manual=SceneSchema.parse({id:'scene-22',location:'指定房间',paragraphStartIdx:1,paragraphEndIdx:3,locationAuthority:'manual'});
    const next={...initial,scenes:[...initial.scenes,manual]};
    expect([0,1,2,3].map(i=>place(next,i))).toEqual(['特案组办公室','指定房间','指定房间','网吧']);
    const sig=createLiveSignatureCache();
    expect(sig(initial)).not.toBe(sig({...initial,sceneDirection:undefined}));
    const altered=structuredClone(initial);
    altered.sceneDirection![0].rows[0].quote='错误的引文';
    expect(directionIndex(validateProject(altered))).toBeUndefined();
    const changed=structuredClone(initial);
    changed.sceneDirection![0].rows[2].sceneId='scene-999';
    expect(directionIndex(validateProject(changed))).toBeUndefined();
  });

  it.each([
    ['gap',[base[0],...base.slice(2)]],
    ['overlap',[shot(0,3,'办公室'),...base.slice(1)]],
    ['fabricated quote',[{...base[0],quote:'虚构'},...base.slice(1)]],
    ['future reuse',[{...base[0],reuseId:'scene-123'},...base.slice(1)]],
    ['unknown interval',[shot(0,1,'','unknown'),...base.slice(1)]],
    ['non-contiguous carry',[base[0],{...base[1],kind:'continue'},...base.slice(2)]]
  ] as const)('automatically resubmits %s with diagnostic context',async(_,timeline)=>{
    const generateJson=vi.fn().mockResolvedValueOnce({timeline}).mockResolvedValueOnce({timeline:base});
    const result=await planSceneDirection(make(),0,8,{generateJson},signal);
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(JSON.parse(generateJson.mock.calls[1][1]).correction.issues.length).toBeGreaterThan(0);
    expect(result.window.rows.map(r=>r.kind)).toEqual(['establish','establish','establish','blank','restore']);
    expect(result.additions).toHaveLength(3);
  });
  it('bounds correction and does not retry a provider refusal or cancellation',async()=>{
    const generateJson=vi.fn().mockResolvedValue({timeline:[]});
    await expect(planSceneDirection(make(),0,8,{generateJson},signal)).rejects.toThrow();
    expect(generateJson).toHaveBeenCalledTimes(2);
    const refusal=vi.fn().mockRejectedValue(new Error('未授权'));
    await expect(planSceneDirection(make(),0,8,{generateJson:refusal},signal)).rejects.toThrow('未授权');
    await expect(planSceneDirection(make(),0,8,{generateJson:refusal},AbortSignal.abort())).rejects.toThrow('取消');
    expect(refusal).toHaveBeenCalledTimes(1);
  });
  it('accepts implicit settings and nonliteral narrative layers without consulting Chinese movement rules',async()=>{
    const novel=['白光一闪，他已置身竹海。','风起。','舷窗外地球缩成了一颗星。','耳机里响起呼叫。','竹叶落在肩上。'];
    const book=make(novel);
    const next=painted(await direct(book,[shot(0,1,'竹林','establish','current',novel[0]),
      shot(2,3,'飞船驾驶舱','insert','dream',novel[2]),shot(4,4,'竹林','restore','current',novel[4])]));
    expect(compileSceneTimeline(next).spans.map(s=>s.frame)).toEqual(['current','dream','current']);
    expect(resolveVisualPresentation(next,3,next.novel.paragraphs[3].start).background.candidates[0]?.scene.location).toBe('飞船驾驶舱');
    expect(place(next,4)).toBe('竹林');
  });
  it('holds a single location for a hundred paragraphs across windows and excludes intentional darkness from page quality',async()=>{
    const lines=[text[0],...Array.from({length:100},(_,i)=>'“第'+i+'次汇报。”'),text[6]];
    const first=await direct(make(lines),[shot(0,49,'办公室')],0,50);
    const second=await direct(first,[shot(50,100,'办公室','continue','current',lines[50]),shot(101,101,'','blank','current',text[6])],50,102);
    const book=validateProject(painted(second));
    expect(book.scenes).toHaveLength(1);
    expect(place(book,100)).toBe('办公室');
    const scan=readerCoverage(book);
    let result=scan.next();
    while(!result.done) result=scan.next();
    expect(result.value).toMatchObject({excluded:1,covered:100,missing:1,gaps:[]});
  });

  it('replans a verified legacy book through the real provider wire, checks drafts and waits for consent to enqueue',async()=>{
    const book=make();
    book.readingPlan={...book.readingPlan,status:'draft',startIdx:0,endIdx:8};
    book.storyState={facts:[],identities:[],conflicts:[],windows:[],bookPreparation:{
      sourceFingerprint:bookSourceFingerprint(book),sourceChecks:[{start:0,end:8,coverage:true,identity:true,facts:true,closeups:true}],
      totalWindows:1,pending:[],visualReviews:{},skipWhitespace:true}};
    const calls:string[]=[];
    const fetchFn:typeof fetch=async(_url,init)=>{
      const {messages}=JSON.parse(String(init?.body));
      const system:string=messages[0].content,user:string=messages.at(-1).content;
      let response:unknown;
      if(system.includes('视觉小说场景导演')) {
        calls.push('staging'); response={timeline:base};
      } else if(system.includes('背景环境整理助手')) {
        calls.push('environment');
        response={environments:[...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(([,sceneId])=>({sceneId,
          environment:{description:'青色墙面与桌椅',layout:'窗户靠左，木桌在中央',camera:'平视广角',ambient:'安静清幽',
            lighting:'窗边柔和光线',timeOfDay:'不明',weather:'不明',objects:['木桌','窗户'],materials:['木材']}}))};
      } else if(system.includes('原文核对员')) {
        calls.push('review');response={reviews:JSON.parse(user).entries.map((e:{id:string})=>({id:e.id,matchesSource:true}))};
      } else throw Error('unexpected provider call');
      return Response.json({choices:[{message:{content:JSON.stringify(response)},finish_reason:'stop'}]});
    };
    const config=TextProviderConfigSchema.parse({baseUrl:'http://127.0.0.1:9/v1',model:'test'});
    const result=await prepareReadingSequence(book,0,8,config,'',{mode:'scenes',wholeBook:true,forceReanalysis:true,fetchFn});
    const draft=applyReadingPreparation(book,result);
    expect(calls).toEqual(['staging','environment','review']);
    expect(draft.scenes.every(s=>s.prompt.length>0)).toBe(true);
    expect(getReadingAssetQueue(draft)).toEqual([]);
    const approved=approveReadingPlan(draft);
    expect(getReadingAssetQueue(approved).map(s=>s.id).sort()).toEqual(approved.scenes.map(s=>s.id).sort());
    expect(approved.readingProgress).toEqual(book.readingProgress);
  });
});
