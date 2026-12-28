import { describe,it,expect,vi } from 'vitest';
import { createProject,validateProject } from '../../src/shared/project-utils';
import { TextProviderConfigSchema,SceneSchema } from '../../src/shared/schema';
import { inspectBackgrounds } from '../../src/shared/scene-audit';
import { applyReadingPreparation, bookSourceFingerprint, getReadingAssetQueue } from '../../src/shared/reading-flow';
import { understandVolume, directorVolumes, stageBookRange,validBookPlan } from '../../src/main/book-director';
import { prepareReadingSequence } from '../../src/main/reading-preparation';
import { proposeCastDesigns } from '../../src/main/visual-proposals';
import { recoverDirectorDraft } from '../../src/main/book-director';
import { STYLE, withCharacter, PORTRAIT } from '../helpers/visual-fixture';

const config=TextProviderConfigSchema.parse({model:'director',contextTokens:1048576,maxTokens:16384,baseUrl:'http://127.0.0.1:9/v1'});
const signal=new AbortController().signal;
const make=()=>{
  const book=createProject(Array.from({length:381},(_,i)=>({2:'水塔顶上有一只风筝。',7:'几个人在网吧通宵。',16:'办公室，夜雨。',59:'机场安检。'}[i]??'第'+i+'段的对话。')).join('\n'),'测试');
  book.visualStyle={...book.visualStyle,...STYLE,status:'approved'};
  return book;
};
const range={start:0,end:381};
const shot=(at:number,location:string,kind='establish')=>({at,location,kind,cue:location,frame:'current',reason:'原文'});
const first={summary:'从办公室出发',cast:[],beats:[],timeline:[shot(1,'','blank'),shot(3,'水塔'),shot(8,'网吧'),
  shot(17,'办公室'),{...shot(47,'办公室','continue'),cue:'错误引用'},shot(60,'机场')]};
const second={checked:[[1,381]],remove:[],cast:[],beats:[],timeline:[]};
const provider=(draft:unknown=first,review:unknown=second)=>({generateJson:vi.fn().mockResolvedValueOnce(draft).mockResolvedValueOnce(review)});
describe('full text direction',()=>{
  it('reads all 381 paragraphs once per pass and survives a bad quote and a lost predecessor',async()=>{
    const book=make(),api=provider();
    const plan=await understandVolume(book,range,api,signal);
    expect(api.generateJson.mock.calls.map(c=>JSON.parse(c[1]).source.length)).toEqual([381,381]);
    expect(plan.checked).toBe(true);
    expect(plan.rows.find(r=>r.from===46)?.quote).toBe(book.novel.paragraphs[46].text);
    let staged=stageBookRange(book,plan,0,52);
    expect(staged.scenes.map(s=>s.location)).toEqual(['水塔','网吧','办公室']);
    staged=stageBookRange(staged,plan,52,212);
    expect(staged.scenes.filter(s=>s.location==='办公室')).toHaveLength(1);
    const standalone=stageBookRange(book,plan,52,212);
    expect(standalone.scenes.map(s=>s.location)).toEqual(['办公室','机场']);
    expect(standalone.sceneDirection?.[0].rows[0].kind).toBe('establish');
    expect(inspectBackgrounds(staged).pending).toHaveLength(0);
  });
  it('applies only valid corrections, binds the saved plan to the exact source and retains manual choices',async()=>{
    const book=make();
    const plan=await understandVolume(book,range,provider(first,{...second,timeline:[shot(60,'机场安检'),shot(112,'','missing')]}),signal);
    expect(plan.rows.find(r=>r.from===59)?.location).toBe('机场安检');
    expect(plan.rows.find(r=>r.from===111)?.kind).toBe('unknown');
    book.bookDirection=[plan];
    book.scenes=[SceneSchema.parse({id:'scene-1',location:'手工地点',paragraphStartIdx:7,paragraphEndIdx:9,
      narrativeFrame:'current',locationAuthority:'manual',evidenceRefs:[{paragraphId:'p-7',quote:'网吧'}]})];
    const saved=validateProject(JSON.parse(JSON.stringify(stageBookRange(book,plan,0,52))));
    expect(validBookPlan(saved,saved.bookDirection![0])).toBe(true);
    expect(inspectBackgrounds(saved).required.has('scene-1')).toBe(true);
    saved.novel.paragraphs[22].text+=' changed';
    expect(validBookPlan(saved,plan)).toBe(false);
  });
  it('does not claim an incomplete independent review covered the source',async()=>{
    expect((await understandVolume(make(),range,provider(first,{...second,checked:[[1,70],[72,381]]}),signal)).checked).toBe(false);
  });
  it('uses actual capacity, not the reply setting, to group output batches',()=>{
    const book=make(), batches=[{start:0,end:52},{start:52,end:212},{start:212,end:372},{start:372,end:381}];
    expect(directorVolumes(book,batches,config)).toEqual([range]);
    expect(directorVolumes(book,batches,{...config,contextTokens:undefined,maxTokens:1000000})).toEqual([]);
    expect(directorVolumes(book,batches,{...config,contextTokens:undefined,model:'deepseek-v4-1-flash-economy-261017[1M]'})).toEqual([range]);
    for(const p of book.novel.paragraphs) p.text='中'.repeat(20);
    expect(directorVolumes(book,batches,{...config,contextTokens:32768}).length).toBeGreaterThan(1);
  });
  it('keeps damaged draft recovery limited to parseable rows and requires a complete review',async()=>{
    const raw='{"timeline":[{"at":!},'+JSON.stringify(shot(3,'水塔'))+']}';
    expect(recoverDirectorDraft(raw)?.timeline).toEqual([shot(3,'水塔')]);
    const api=provider();
    api.generateJson.mockReset().mockImplementationOnce((_s,_u,_signal,opt)=>opt.recoverDraft(raw))
      .mockResolvedValueOnce({...second,checked:[[1,3]]});
    await expect(understandVolume(make(),range,api,signal)).rejects.toThrow('未获独立复核');
  });
  it('only sends the abnormal blank for local repair and ignores out-of-range revisions',async()=>{
    const api=provider({...first,timeline:[shot(1,'','blank'),shot(17,'办公室')]});
    api.generateJson.mockResolvedValueOnce({timeline:[shot(3,'水塔'),shot(8,'网吧'),shot(17,'越界')]});
    const plan=await understandVolume(make(),range,api,signal);
    expect(JSON.parse(api.generateJson.mock.calls[2][1]).source).toHaveLength(16);
    expect(plan.rows.map(r=>r.location)).toEqual(['','水塔','网吧','办公室']);
  });
  it('leaves unanchorable or fragmented paragraphs to the source batch reader',()=>{
    for(const text of ['原'.repeat(450),'很长的段落'.repeat(2500)]) {
      expect(directorVolumes(createProject(text,'长段'),[{start:0,end:1}],config)).toEqual([]);
    }
  });
  it('reviews cast prompts independently and only revises rejected IDs',async()=>{
    const book=withCharacter(withCharacter(make()),'char-b','林雨');
    const seen:string[][]=[];
    const fetchFn:typeof fetch=async(url,init)=>{
      expect(String(url)).toContain('chat/completions');
      const {messages}=JSON.parse(String(init?.body));
      const ids=JSON.parse(messages[1].content).entries.map((e:{id:string})=>e.id);
      seen.push(ids);
      const answer=messages[0].content.includes('原文核对员')
        ? {reviews:ids.map((id:string)=>({id,matchesSource:seen.length!==2 || id!=='char-b',reason:'再核对服装'}))}
        : {portraits:ids.map((id:string)=>({id,...PORTRAIT}))};
      return Response.json({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]});
    };
    const targets=book.characters.map(({id})=>({id,designWindow:{startIdx:0,endIdx:52}}));
    const proposals=await proposeCastDesigns(book,targets,config,'',signal,fetchFn);
    expect(seen).toEqual([['char-a','char-b'],['char-a','char-b'],['char-b'],['char-b']]);
    expect(proposals.map(p=>p.characterId)).toEqual(['char-a','char-b']);
  });
  it('replans an existing book in one pass plus review across four output checkpoints without authorizing art',async()=>{
    const book=make();
    const sourceChecks=[0,52,212,372].map((start,i)=>({start,end:[52,212,372,381][i],facts:true,identity:true,coverage:true,closeups:true}));
    book.readingPlan={...book.readingPlan,startIdx:0,endIdx:381,status:'draft'};
    book.storyState={windows:[],identities:[],facts:[],conflicts:[],bookPreparation:{
      sourceFingerprint:bookSourceFingerprint(book),totalWindows:4,pending:[],sourceChecks,pace:'large',skipWhitespace:true}};
    const calls:string[]=[];
    const lengths:number[]=[];
    const fetchFn:typeof fetch=async(url,init)=>{
      expect(String(url)).toContain('chat/completions');
      const {messages}=JSON.parse(String(init?.body));
      const [{content:sys},{content:user}]=messages;
      let response:unknown;
      if(sys.includes('全文导演')){
        calls.push('read');
        const request=JSON.parse(user);
        lengths.push(request.source.length);
        response=request.draft ? {...second,checked:[[1,request.source.at(-1)[0]]]} :
          {...first,timeline:first.timeline.filter(t=>t.at<=request.source.at(-1)[0])};
      }else if(sys.includes('背景环境整理助手')){
        calls.push('env');
        response={environments:[...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(([,sceneId])=>({sceneId,
          environment:{description:'青色墙面与桌椅',layout:'窗户靠左，木桌在中央',camera:'平视广角',ambient:'安静清幽',
            lighting:'窗边柔和光线',timeOfDay:'不明',weather:'不明',objects:['木桌','窗户'],materials:['木材']}}))};
      }else if(sys.includes('原文核对员'))response={reviews:JSON.parse(user).entries.map((e:{id:string})=>({id:e.id,matchesSource:true}))};
      else if(sys.startsWith('只把原文')) response={dialogueLines:JSON.parse(user).source.map(({id}:{id:string})=>({paragraphId:id,anchors:[]}))};
      else if(sys.startsWith('只规划')) response={shotProposals:[]};
      else throw Error('unexpected call '+sys.slice(0,12));
      return Response.json({choices:[{message:{content:JSON.stringify(response)},finish_reason:'stop'}]});
    };
    const draft=applyReadingPreparation(book,await prepareReadingSequence(book,0,381,config,'',{mode:'scenes',wholeBook:true,forceReanalysis:true,fetchFn}));
    expect(calls.filter(c=>c==='read')).toHaveLength(2);
    expect(draft.scenes.map(s=>s.location)).toEqual(['水塔','网吧','办公室','机场']);
    expect(draft.scenes.every(s=>s.prompt)).toBe(true);
    expect(draft.novel).toEqual(book.novel);
    expect(draft.readingProgress).toEqual(book.readingProgress);
    expect(getReadingAssetQueue(draft)).toEqual([]);
    calls.length=0;
    const fresh=make();
    fresh.readingMode='production';
    const prepare=async(b:typeof fresh)=>applyReadingPreparation(b,await prepareReadingSequence(b,0,381,config,'',{mode:'next',wholeBook:true,fetchFn}));
    const opening=await prepare(fresh);
    expect(opening.readingPlan.endIdx).toBe(200);
    const resumed=await prepare(validateProject(JSON.parse(JSON.stringify(opening))));
    expect(resumed.readingPlan.endIdx).toBe(381);
    expect(calls.filter(c=>c==='read')).toHaveLength(2);
    expect(getReadingAssetQueue(resumed)).toEqual([]);
    for(const mode of ['instant','continuous'] as const) {
      lengths.length=0;
      const chosen=make();
      chosen.readingMode=mode;
      const firstPage=await prepare(chosen);
      const scope=mode==='instant'?52:381;
      expect(lengths).toEqual([scope,scope]);
      expect(firstPage.readingPlan.endIdx).toBe(mode==='instant'?52:200);
      const next=await prepare(firstPage);
      expect(lengths).toEqual(mode==='instant'?[52,52,381,381]:[381,381]);
      expect(next.bookDirection?.map(v=>[v.start,v.end])).toEqual([[0,381]]);
      expect(getReadingAssetQueue(next)).toEqual([]);
    }
  });
});
