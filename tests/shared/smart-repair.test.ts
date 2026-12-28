import {it,expect,vi,afterEach} from 'vitest';
import {approvedScene,approvedStyle,baseProject,PNG_A,withCharacter} from '../helpers/visual-fixture';
import {SceneSchema, validateProjectImport, type Project} from '../../src/shared/schema';
import {smartRepair, repairSummary, galleryRepair} from '../../src/shared/smart-repair';
import {executeRepair,repairRecord,type Batch} from '../../src/renderer/repair-runner';
import {validateProject} from '../../src/shared/project-utils';

function sample() {
  const p=approvedScene(approvedStyle(baseProject('我走进江南小巷。\n水声渐弱。\n木屋的炉火映亮桌面。\n一道光。\n'+
    Array.from({length:48},(_,i)=>i===42?'后来他们到了山顶。':'风停了。').join('\n'))));
  p.scenes[0].evidenceRefs=[{paragraphId:'p-0',quote:'走进江南小巷'}];
  p.scenes[0].presentCharacters=[];
  for (const [i,location] of [[2,'木屋'],[46,'山顶']] as const) p.scenes.push(SceneSchema.parse({
    id:'scene-'+i,paragraphStartIdx:i,paragraphEndIdx:i+1,narrativeFrame:'current',settingRole:'establish',
    location,evidenceRefs:[{paragraphId:'p-'+i,quote:p.novel.paragraphs[i].text}]
  }));
  p.readingMode='continuous';
  p.continuousArt='all';
  return p;
}
it('calculates reading completeness from visible roles and necessary artwork, independent of gallery totals',()=>{
  const p=withCharacter(sample());
  p.scenes[0].image={dataUrl:PNG_A};
  p.scenes.push({...p.scenes[1],id:'scene-9',narrativeFrame:'mentioned'});
  const previous=JSON.stringify(p);
  const plan=smartRepair(p);
  expect(repairSummary(plan)).toMatchObject({valid:1,total:2,percentage:50,uncertain:1});
  expect([...plan.ids]).toEqual(['scene-46']);
  expect(JSON.stringify(p)).toBe(previous);
  expect(galleryRepair(p,'background',true,false).ids.has('scene-9')).toBe(true);
  expect(galleryRepair(p,'portrait',true,false).backgrounds).toBe(0);
});
it('stays inside the instant reading window and avoids premature 100 percent',()=>{
  const p=sample();p.readingMode='instant';
  p.scenes[0].image={dataUrl:PNG_A};
  const plan=smartRepair(p);
  expect(plan.end).toBeLessThan(46);
  expect(plan.ids.size).toBe(0);
  expect(repairSummary(plan)).toMatchObject({percentage:null,total:1,uncertain:1});
  p.readingMode='production';
  expect(smartRepair(p).ids.has('scene-46')).toBe(true);
});
it('preserves hand edits and rejected prompts while reporting missing required items',()=>{
  const p=sample(); p.scenes[0].artDraft='保留原稿';p.scenes[2].promptStatus='rejected';
  const plan=smartRepair(p);
  expect(plan.ids.size).toBe(0);
  expect(repairSummary(plan).manual).toHaveLength(2);
});
afterEach(()=>vi.unstubAllGlobals());
it('limits model decisions and generation to separate authorized sets across a checkpoint', async()=>{
  const p=sample();p.scenes.pop();
  const plan=smartRepair(p);
  const run:Batch={plan,paused:false,stop:false,failures:new Map(),stage:'',editOnly:false};
  const api=vi.fn(async (_project:Project,ids:string[])=>{
    expect(ids).toEqual(['scene-2']);
    return {ok:true,data:{skipped:0,decisions:[{id:'scene-2',location:'木屋',verdict:'place',evidence:p.scenes[1].evidenceRefs[0]}]}};
  });
  vi.stubGlobal('window',{inkscene:{reviewSceneSettings:api}});
  let current=plan.project;
  const image=vi.fn(async()=>true);
  await executeRepair(run,{current:()=>current,exclusive:fn=>fn(),commit:next=>{current=next;},image,progress(){}});
  expect(api).toHaveBeenCalledTimes(1);
  expect(image).toHaveBeenCalledTimes(1);
  expect(image.mock.calls[0]).toMatchObject([{id:'scene-1'}]);
  expect(current.scenes[1].image).toBeNull();
  current.scenes[0].image={dataUrl:PNG_A};
  const persisted={...current,repairJob:repairRecord(current,run,true)};
  const restored=validateProject(validateProjectImport(JSON.parse(JSON.stringify(persisted))));
  const more=smartRepair(restored);
  expect(more.smart?.expansion).toBe(true);
  expect([...more.ids]).toEqual(['scene-2']);
  expect(more.smart?.reviewIds).toEqual([]);
});
it('resumes authorized items only and records interrupted review without saving errors verbatim', async()=>{
  const p=sample();
  const plan=smartRepair(p);
  const run:Batch={plan,paused:false,stop:false,failures:new Map(),stage:'',editOnly:false};
  vi.stubGlobal('window',{inkscene:{reviewSceneSettings:async()=>({ok:false,error:'401 raw-secret'})}});
  const image=vi.fn(async()=>true);
  await executeRepair(run,{current:()=>plan.project,exclusive:fn=>fn(),commit(){},image,progress(){}});
  const record=repairRecord(plan.project,run,true);
  expect(record.state).toBe('stopped');
  expect(JSON.stringify(record)).not.toContain('raw-secret');
  expect(image).not.toHaveBeenCalled();
  const next=smartRepair({...plan.project,repairJob:{...record,remaining:['scene-46']}});
  expect(next.smart?.resume).toBe(true);
  expect(next.smart?.reviewIds).toEqual(['scene-2']);
  expect([...next.ids]).toEqual(['scene-46']);
});
