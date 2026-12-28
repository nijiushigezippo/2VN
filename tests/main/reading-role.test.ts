import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { it,expect } from 'vitest';
import { approvedBaseProject, approvedScene, PNG_B } from '../helpers/visual-fixture';
import { forModels,roleText } from '../../src/shared/reading-role';
import { validateProject } from '../../src/shared/project-utils';
import { inheritSeries,sequelOf } from '../../src/shared/series';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { LiveAssetCache } from '../../src/main/renpy/live-assets';
import { applyReadingPreparation,getPreparationContext,getReadingAssetQueue,approveReadingPlan } from '../../src/shared/reading-flow';

function example() {
  const p=approvedScene(approvedBaseProject('林溪站在窗前。\n林溪说：“你来啦。”\n林溪转过身。'));
  p.characters[0].readingRole={name:'叶小雨',narration:true,speech:true,carry:false,photo:{dataUrl:PNG_B}};
  p.series={id:'3029942b-62ce-407b-94e5-98806d18189d',volume:1,title:'样本',cast:[]};
  return p;
}
it('keeps photo and display identity local while preserving the source, original design and series on preparation',()=>{
  const p=example();
  const source=forModels(p);
  expect(source.series).toBeUndefined();
  expect(source.characters[0].readingRole).toBeUndefined();
  expect(JSON.stringify(source)).not.toContain('叶小雨');
  expect(JSON.stringify(source)).not.toContain(PNG_B);
  expect(getPreparationContext(source)).toEqual(getPreparationContext(p));
  const prepared=applyReadingPreparation(p,{projectId:p.id,contextToken:getPreparationContext(source),project:source,startIdx:0,endIdx:3});
  expect(prepared.characters[0].readingRole).toEqual(p.characters[0].readingRole);
  expect(prepared.series).toEqual(p.series);
  expect(validateProject(p).novel).toEqual(source.novel);
  expect(sequelOf(p).cast[0].role).toBeUndefined();
  p.characters[0].readingRole!.carry=true;
  const next={...source,series:sequelOf(p),characters:[{...source.characters[0],basePortrait:null}]};
  expect(inheritSeries(next).characters[0].readingRole?.name).toBe('叶小雨');
});
it('keeps the original page boundaries and swaps the live portrait and caption on revision',async()=>{
  const p=example();
  const {units}=createLiveStory(p);
  const original=forModels(p);
  expect(units).toEqual(createLiveStory(original).units);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'role-live-'));
  try {
    const cache=new LiveAssetCache(dir,()=>({width:1,height:1}),units);
    const first=await cache.forUnit(p,units[0],1);
    expect(first.displayText).toBe('叶小雨站在窗前。');
    const intro=units.find(u=>u.paragraphIndex===1 && u.segmentIndex===0)!;
    expect((await cache.forUnit(p,intro,1)).displayText).toBe('叶小雨说：');
    const page=units.find(u=>u.paragraphIndex===1 && u.segmentIndex===1)!;
    const role=await cache.forUnit(p,page,1);
    expect(role.speaker).toBe('叶小雨');
    expect(role.portrait?.file).toBeTruthy();
    const back=await cache.forUnit(original,page,2);
    expect(back.speaker).toBe('林溪');
    expect(back.displayText).toBeUndefined();
    expect(back.portrait?.file).not.toBe(role.portrait?.file);
    expect(p.characters[0].name).toBe('林溪');
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
it('does not rewrite ambiguous names or opt-out narration',()=>{
  const p=example();
  const text=p.novel.paragraphs[0].text;
  p.characters[0].readingRole!.narration=false;
  expect(roleText(p,0,0,text.length)).toBe(text);
  const ambiguous={...p,characters:[{...p.characters[0],readingRole:{...p.characters[0].readingRole!,narration:true}},{...p.characters[0],id:'char-b'}]};
  expect(roleText(ambiguous,0,0,text.length)).toBe(text);
});
it('queues the frequent speaker first, prioritizes an active page, and skips an existing personal photo',()=>{
  const p=approvedScene(approvedBaseProject('林溪来了。王明来了。\n王明说：“好。”\n林溪说：“到啦。”\n林溪说：“你先走。”\n林溪说：“再见。”'));
  const first={...p.characters[0],basePortrait:null};
  p.characters=[{...first,name:'王明',id:'char-b',aliases:[]},first];
  p.readingPlan={...p.readingPlan,startIdx:0,endIdx:5,status:'draft'};
  const approved=approveReadingPlan(p);
  const queue=(idx:number)=>getReadingAssetQueue(approved,idx).filter(t=>t.type==='character').map(t=>t.id);
  expect(queue(0)).toEqual(['char-a','char-b']);
  expect(queue(1)).toEqual(['char-b','char-a']);
  approved.characters.find(c=>c.id==='char-a')!.readingRole=example().characters[0].readingRole;
  expect(queue(0)).toEqual(['char-b']);
});
