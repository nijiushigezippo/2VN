import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { approvedBaseProject, approvedScene, PNG_A, PNG_B } from '../helpers/visual-fixture';
import { AppSettingsSchema, SceneSchema, TextProviderConfigSchema, type Project } from '../../src/shared/schema';
import { castForShot, defaultRole } from '../../src/shared/cg-cast';
import { cgPlan, cgReferencesChanged } from '../../src/shared/cg-references';
import { applyGeneratedAsset, createGeneratedAsset, confirmSceneAsset } from '../../src/shared/visual-workflow';
import { approveReadingPlan, getReadingAssetSchedule } from '../../src/shared/reading-flow';
import { idlePortraits } from '../../src/shared/portrait-demand';
import { smartRepair } from '../../src/shared/smart-repair';
import { nextReadingImage } from '../../src/renderer/reading-tasks';
import { CLOUDS } from '../../src/shared/cloud-images';
import { compileAutoCloseups, checkSelectedCloseups } from '../../src/main/layered-analysis';
import { generateImageAsset } from '../../src/main/image-pipeline';
import { adoptArt, prepareArt } from '../../src/shared/art-workbench';
import { registerImage, enableMedia } from '../../src/main/media-store';
import { forModels } from '../../src/shared/reading-role';
import { portraitSourceFingerprint } from '../../src/shared/portrait-cutout';

const image=(name:string)=>'data:image/png;base64,'+readFileSync('src/atmosphere/'+name+'.png').toString('base64');
const [a,b,c,privatePhoto]=['rain-overlay','snow-overlay','night','neutral'].map(image);
const text='林溪推着轮椅上的梁教授，听到老王的消息。';
const prompt='林溪双手握住轮椅推把向前推行，轮椅上的梁教授身体前倾坐着。';
const target={type:'scene',id:'scene-2'} as const;
const signal=new AbortController().signal;
function sample() {
  let book=approvedScene(approvedBaseProject(text+'\n巷子里很静。'));
  const actor=book.characters[0];
  actor.aliases=[];
  actor.basePortrait!.dataUrl=a;
  actor.basePortrait!.meta!.identityFingerprint=portraitSourceFingerprint(actor.basePortrait!);
  actor.basePortrait!.meta!.approvalMode='reading-plan';
  const second=structuredClone(actor);
  second.id='char-b';
  second.name='梁教授';
  second.basePortrait!.dataUrl=b;
  second.basePortrait!.meta!.id='second';
  second.basePortrait!.meta!.identityFingerprint=portraitSourceFingerprint(second.basePortrait!);
  book.characters.push(second);
  const bg=book.scenes[0];
  bg.evidenceRefs=[{paragraphId:'p-0',quote:text}];
  bg.image=createGeneratedAsset(book,{type:'scene',id:bg.id},c,'雨后的街道');
  book=confirmSceneAsset(book,bg.id);
  book.scenes.push(SceneSchema.parse({id:target.id,type:'illustration',paragraphStartIdx:0,paragraphEndIdx:1,
    cgBackground:bg.id,prompt,promptStatus:'approved',promptVersion:1,closeup:true,evidenceRefs:bg.evidenceRefs}));
  return book;
}
async function run(book:Project,enable=true,model?:string,photos?:string[],fresh=true) {
  const settings=AppSettingsSchema.parse({schemaVersion:1,imageProvider:{
    enabled:true,protocol:'ark',cloudModel:model,arkReferences:enable}});
  const diagnostics:unknown[]=[];
  const bodies:any[]=[];
  const result=await generateImageAsset(forModels(book),target,settings,'offline-key',{
    requestId:'cg-test',fresh,cgSource:book,cgPhotoIds:photos,onDiagnostic:d=>diagnostics.push(d),
    fetchFn:async (_url,init)=>{
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({data:[{b64_json:PNG_A.split(',')[1]}]});
    }
  },signal);
  expect(bodies).toHaveLength(1);
  return {body:bodies[0],diagnostics,result};
}

describe('reference-aware closeups',()=>{
  it('recovers ordered named actors from old projects, honors an empty cast and refuses ambiguous aliases',()=>{
    const book=sample(), shot=book.scenes[1];
    expect(castForShot(book,shot).map(r=>r.characterId)).toEqual(['char-a','char-b']);
    expect(castForShot(book,{...shot,cgCast:[]})).toEqual([]);
    book.characters=[book.characters[0],{...book.characters[1],aliases:['林溪']}];
    expect(castForShot(book,shot).map(r=>r.characterId)).toEqual(['char-b']);
    expect(castForShot(book,{...shot,prompt:'一只轮椅的局部特写。'})).toEqual([]);
  });
  it('keeps grounded cast before designs are ready, verifies role/action and ignores invented IDs',async()=>{
    const book=sample();
    book.scenes=[];
    book.characters[0].visualDesign.status='unreviewed';
    book.characters[0].basePortrait=null;
    const ref={paragraphId:'p-0',quote:text};
    const cast=[{characterId:'char-a',position:'后方',action:'推轮椅'},{characterId:'char-a'},{characterId:'unknown'}];
    const shots=compileAutoCloseups(book,{closeups:[{start:ref,end:ref,visualPrompt:prompt,cast}]},0,1,'director',{},true);
    expect(shots[0].cgCast).toEqual([{...defaultRole('char-a'),action:'推轮椅',position:'后方'}]);
    expect(shots[0].presentCharacters).toEqual([]);
    const config=TextProviderConfigSchema.parse({baseUrl:'http://127.0.0.1:9/v1',model:'director',maxTokens:8192});
    const service=vi.fn(async(_url:unknown,init?:RequestInit)=>{
      const {messages}=JSON.parse(String(init?.body));
      expect(messages[1].content).toContain('推轮椅');
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
        reviews:[{id:shots[0].id,matchesSource:true,reason:''}]})}}]});
    });
    const checked=await checkSelectedCloseups(book,shots,config,'',signal,service);
    expect(checked[0].cgCast).toEqual(shots[0].cgCast);
    expect(checked[0].promptStatus).toBe('approved');
    expect(service).toHaveBeenCalledTimes(1);
  });
  it('sends actual one-based roles followed by the verified environment, with no bytes in records',async()=>{
    const book=sample(),shot=book.scenes[1];
    shot.cgCast=[{...defaultRole('char-b'),importance:'supporting',position:'前方'}, {...defaultRole('char-a'),action:'握住推把'}];
    const {body,diagnostics,result}=await run(book);
    expect(Object.keys(body).sort()).toEqual(['image','model','prompt','response_format','size']);
    expect(body.image).toEqual([a,b,c]);
    expect(body.prompt).toContain('图1对应林溪，主要人物，握住推把');
    expect(body.prompt).toContain('图2对应梁教授，次要人物，前方');
    expect(body.prompt).toContain('图3只参考空间');
    expect(body.prompt).toContain(prompt);
    expect(diagnostics[0]).toMatchObject({referenceCount:3});
    expect(JSON.stringify([diagnostics,result.asset.meta])).not.toContain('data:image');
    const accepted=confirmSceneAsset(applyGeneratedAsset(book,target,result),target.id);
    const after=accepted.scenes[1];
    expect(after.image!.meta?.cgReferences).toHaveLength(3);
    expect(after.image!.meta?.generationModel).toBe(CLOUDS.ark.models[0].id);
    expect(cgReferencesChanged(accepted,after)).toBe(false);
    accepted.characters[0].basePortrait!.meta!.id='new-base';
    expect(cgReferencesChanged(accepted,after)).toBe(true);
    expect(after.image?.dataUrl).toBe(PNG_A);
    expect(()=>applyGeneratedAsset(accepted,target,result)).toThrow('特写参考已变化');
    expect(idlePortraits(accepted)).toHaveLength(0);
  });
  it('uses text when disabled or unsupported and never forwards a local photo without a fresh selection',async()=>{
    const book=sample();
    book.characters[0].readingRole={name:'秘密称呼',photo:{dataUrl:privatePhoto},speech:true,narration:false,carry:false};
    expect((await run(book,false)).body.image).toBeUndefined();
    expect((await run(book,true,CLOUDS.ark.models[1].id)).body.image).toBeUndefined();
    const normal=await run(book);
    expect(normal.body.image).toEqual([a,b,c]);
    expect(normal.body.prompt).not.toContain('秘密称呼');
    const once=await run(book,true,undefined,['char-a']);
    expect(once.body.image).toEqual([privatePhoto,b,c]);
    expect(once.result.asset.meta?.cgReferences?.[0].kind).toBe('photo');
    await expect(run(book,true,undefined,['char-a'],false)).rejects.toThrow('照片选择');
    expect((await run(book)).body.image).toEqual([a,b,c]);
    book.characters[0].basePortrait!.meta!.prompt='用户导入的角色立绘';
    expect((await run(book)).body.image).toEqual([b,c]);
  });
  it('does not reveal a future design, reuse an unapproved image or reference a disabled setting',async()=>{
    const book=sample(),shot=book.scenes[1];
    book.characters[0].appearanceFacts[0].evidenceParagraphIds=['p-1'];
    book.characters[1].basePortrait!.meta!.status='unreviewed';
    shot.cgBackground='off';
    expect(cgPlan(book,shot).refs).toHaveLength(0);
    const {body}=await run(book);
    expect(body.image).toBeUndefined();
    expect(body.prompt).not.toContain('图1');
    shot.cgBackground='scene-1';
    book.scenes[0].evidenceRefs=[{paragraphId:'p-1',quote:'巷子里很静。'}];
    expect(cgPlan(book,shot).refs).toHaveLength(0);
  });
  it('sends only image for an environment reference, without group generation options',async()=>{
    const book=sample();
    book.scenes[1].cgCast=[];
    const {body}=await run(book,true,undefined,[],false);
    expect(body.image).toEqual([c]);
    expect(body.prompt).toContain('图1只参考空间');
    expect(body).not.toHaveProperty('sequential_image_generation');
  });
  it('reports an Ark rejection with the reference count and never retries as text-only',async()=>{
    const book=sample();
    const settings=AppSettingsSchema.parse({schemaVersion:1,imageProvider:{
      enabled:true,protocol:'ark',arkReferences:true}});
    const fetchFn=vi.fn(async()=>Response.json({error:{
      code:'InvalidParameter.UnsupportedParameter',param:'image',message:'private'
    }},{status:400}));
    const diagnostics:unknown[]=[];
    await expect(generateImageAsset(forModels(book),target,settings,'offline-key',{
      requestId:'rejected',cgSource:book,fetchFn,onDiagnostic:d=>diagnostics.push(d)
    },signal)).rejects.toThrow('参考图');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(diagnostics[1]).toMatchObject({stage:'failed',referenceCount:3,errorParameter:'image'});
    expect(JSON.stringify(diagnostics)).not.toMatch(/data:image|private|offline-key/);
  });
  it('limits reference portraits to three, with optional environment and no duplicate IDs',async()=>{
    const book=sample(), shot=book.scenes[1];
    for(const id of ['char-c','char-d']){
      const copy=structuredClone(book.characters[1]);
      copy.id=id;
      copy.name=id;
      copy.basePortrait!.dataUrl=image(id==='char-c'?'rain':'snow');
      copy.basePortrait!.meta!.identityFingerprint=portraitSourceFingerprint(copy.basePortrait!);
      book.characters.push(copy);
    }
    shot.cgCast=['char-a','char-b','char-c','char-d','char-c'].map(defaultRole);
    expect(cgPlan(book,shot).refs.map(r=>r.stamp.ownerId)).toEqual(['char-a','char-b','char-c','scene-1']);
    const {body}=await run(book);
    expect(body.image).toHaveLength(4);
    expect(body).not.toHaveProperty('sequential_image_generation');
  });
  it('orders eligible silent leads ahead of a shot and releases it after failed tasks',()=>{
    const initial=sample();
    initial.characters.forEach(actor=>{actor.basePortrait=null;});
    initial.readingPlan={...initial.readingPlan,startIdx:0,endIdx:2,status:'draft'};
    const book=approveReadingPlan(initial);
    expect(getReadingAssetSchedule(book).filter(r=>r.target.type==='character')).toHaveLength(0);
    const queue=getReadingAssetSchedule(book,undefined,undefined,'reading',true);
    const order=queue.map(row=>row.target.id);
    expect(order).toContain('char-a');
    expect(order.indexOf('scene-2')).toBeGreaterThan(order.indexOf('char-a'));
    expect(nextReadingImage(book,queue,false,false,undefined,()=>true,t=>t.id===target.id)?.target.type).toBe('character');
    expect(nextReadingImage(book,queue,false,false,undefined,t=>t.id===target.id,()=>false)?.target.id).toBe(target.id);
    expect(smartRepair(book,true).ids.has('char-a')).toBe(true);
    expect(smartRepair(book,false).ids.has('char-a')).toBe(false);
  });
  it('materializes desktop media only for the provider and accepts the same references through manual redraw',async()=>{
    const book=sample();
    enableMedia();
    const asset=book.scenes[0].image!;
    asset.dataUrl=registerImage(c);
    expect(asset.dataUrl).not.toContain('data:image');
    const shot=book.scenes[1];
    shot.image=createGeneratedAsset(book,target,PNG_B,'先前的特写');
    const custom=prompt+'低角度，画面聚焦在轮椅扶手。';
    const {body,result}=await run(prepareArt(book,target,custom));
    expect(body.image).toEqual([a,b,c]);
    expect(body.prompt).toContain(custom);
    const updated=adoptArt(book,target,{original:shot,prompt:custom,result});
    const after=updated.scenes[1];
    expect(after.prompt).toBe(custom);
    expect(after.imageArchive[0].dataUrl).toBe(PNG_B);
    expect(cgReferencesChanged(updated,after)).toBe(false);
    expect(SceneSchema.parse(JSON.parse(JSON.stringify(after))).image?.meta?.cgReferences).toHaveLength(3);
    expect(cgReferencesChanged(updated,{...after,cgBackground:'off'})).toBe(true);
  });
  it('rejects malformed reference dimensions before attempting a cloud request',async()=>{
    const book=sample();
    const asset=book.characters[0].basePortrait!;
    asset.dataUrl=PNG_B;
    asset.meta!.identityFingerprint=portraitSourceFingerprint(asset);
    await expect(run(book)).rejects.toThrow('参考图尺寸');
  });
});
