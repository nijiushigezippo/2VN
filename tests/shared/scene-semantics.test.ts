import { it, expect } from 'vitest';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { SceneSchema, type Project } from '../../src/shared/schema';
import { compileSceneTimeline, timelineAt } from '../../src/shared/presentation-scene';
import { inspectTimeline, repairTimeline } from '../../src/shared/scene-timeline';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { sourcePlace, placeCues, situatedPlace } from '../../src/shared/scene-semantics';
import { scanRepairPlan } from '../../src/shared/repair-plan';
import { PNG_A, PNG_B } from '../helpers/visual-fixture';

const quote = '她跪在停车场附近的一座桥下';
function picture(id:string, dataUrl=PNG_A) {
  return {dataUrl,meta:{id,kind:'base',status:'approved' as const,styleVersion:0,designVersion:0,
    promptVersion:0,baseId:null,referenceId:null,createdAt:'',prompt:''}};
}
function sample(){
  const p=createProject(['他走进办公室。','警方在停车场找到了车。','十年前，他站在学校门口。',quote+'。',
    '两人相隔很远。','停车场附近的桥下发生了一起车祸。','她跑了过去。','她问：“你认识他吗？”',
    '回到现实，他还在办公室。','他看着桌子。'].join('\n'),'场景校验');
  p.visualStyle.status='approved';
  p.scenes=['办公室','停车场','学校'].map((location,i)=>SceneSchema.parse({
    id:'scene-'+i,paragraphStartIdx:i,paragraphEndIdx:i===2?5:i+1,location,
    narrativeFrame:i===2?'flashback':'current',promptStatus:'approved',
    image:picture('asset-'+i,i===1?PNG_B:PNG_A),
    evidenceRefs:[{paragraphId:'p-'+i,quote:p.novel.paragraphs[i].text.slice(0,-1)}]
  }));
  p.storyState={identities:[],facts:[],conflicts:[],windows:[{start:0,end:10,fingerprint:'test',reports:[{
    stage:'facts',cached:false,status:'degraded',attempts:1,requests:1,elapsedMs:1,estimated:false,inputTokens:0,outputTokens:0,
    locationRejections:[{paragraphId:'p-3',through:'p-7',quote,location:'停车场附近的桥下',code:'location_not_in_quote'}]
  }]}]};
  return p;
}
function at(p:Project,i:number) {return resolveVisualPresentation(p,i,p.novel.paragraphs[i].start);}
it('keeps source text while tolerating only bounded place variants',()=>{
  expect(sourcePlace(quote,'停车场附近的桥下')).toBe('停车场附近的一座桥下');
  expect(sourcePlace('走进破旧的办公室','破旧办公室')).toBe('破旧的办公室');
  for(const name of ['桥上','停车场附近的桥上','另一个停车场','停车场对面的桥下'])
    expect(sourcePlace(quote,name)).toBeUndefined();
});
it('keeps a flashback across a missing scene and selects a revealed nearby outdoor image on cold seek',()=>{
  const p=sample();
  expect(at(p,7).insertFrame).toBe('flashback');
  expect(at(p,7).background.candidates[0]?.scene.location).toBe('停车场');
  expect(at(p,9).background.candidates[0]?.scene.location).toBe('办公室');
  expect(at(p,7).background.candidates[0]?.scene.location).toBe('停车场');
  expect(timelineAt(compileSceneTimeline(p),p.novel.paragraphs[7].start)?.kind).not.toBe('restore');
  expect(at(p,3).background.candidates[0]?.scene.location).not.toBe('停车场');
});
it('recovers a rejected location only once, separately from optional painting, then prioritizes its actual image',()=>{
  const p=sample(), before=JSON.stringify(p);
  expect(inspectTimeline(p).recoveries).toHaveLength(1);
  const plan=scanRepairPlan(p,'all');
  const fixed=repairTimeline(p,0,10), scene=fixed.scenes.at(-1)!;
  expect(scene.location).toBe('停车场附近的一座桥下');
  expect(plan.ids.has(scene.id)).toBe(false);
  expect(scanRepairPlan(p,'all',false,true,{drawRecovered:true}).prompts.has(scene.id)).toBe(true);
  expect(JSON.stringify(p)).toBe(before);
  expect(repairTimeline(validateProject(JSON.parse(JSON.stringify(fixed))),0,10).scenes).toHaveLength(4);
  expect(at(fixed,7).background.candidates[0]?.scene.location).toBe('停车场');
  const painted={...fixed,scenes:fixed.scenes.map(s=>s===scene?{...s,image:picture('exact'),promptStatus:'approved' as const}:s)};
  expect(at(painted,7).background.candidates[0]?.asset.meta?.id).toBe('exact');
});
it('rejects ambiguous, unapproved, indoor or not yet revealed substitutes and does not hold the office',()=>{
  for(const change of ['indoor','missing','ambiguous','future']){
    const p=sample(), s=p.scenes[1];
    if(change==='indoor') s.prompt='室内地下停车场';
    if(change==='missing') s.image!.meta!.status='rejected';
    if(change==='ambiguous') p.scenes.push({...s,id:'scene-88',locationId:'other'});
    if(change==='future') s.evidenceRefs=[{paragraphId:'p-9',quote:p.novel.paragraphs[9].text}];
    expect(at(p,7).background.candidates).toHaveLength(0);
  }
});

it('checks the surrounding clause even when the proposed quote omits the negation',()=>{
  for(const prefix of ['如果','听说','她打算去，但','他并没有','他不想','他准备','他以为她']){
    const text=prefix+'走进办公室';
    expect(situatedPlace(text,text.length,'走进办公室','办公室')).toBe(false);
    expect(placeCues(text,0)).toEqual([]);
  }
  const places=placeCues('她站在桥下。另一边，办公室里灯火通明。她坐在停车场附近的一座桥下。',15);
  expect(places.map(c=>c.place)).toEqual(['桥下','办公室','停车场附近的一座桥下']);
  expect(places[2].near).toBe('停车场');
});
it('ignores speculative speech and refuses to repair a quoted location',()=>{
  const p=sample();
  p.novel=createProject(p.novel.paragraphs.map((part,i)=>i===3?'她问：“如果'+quote+'呢？”':part.text).join('\n'),'引语').novel;
  expect(inspectTimeline(p).recoveries).toHaveLength(0);
  expect(at(p,4).background.candidates[0]?.scene.location).not.toBe('停车场');
});
