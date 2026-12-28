import { it,expect,vi } from 'vitest';
import { approvedBaseProject, PNG_A } from '../helpers/visual-fixture';
import { SceneSchema } from '../../src/shared/schema';
import { compileSceneTimeline, resolvePresentationBackground, timelineAt } from '../../src/shared/presentation-scene';
import { inspectBackgrounds,applySceneReview } from '../../src/shared/scene-audit';
import { getReadingAssetSchedule,hasApprovedReadingPlan,requiredReadingBackgrounds } from '../../src/shared/reading-flow';
import { reviewSceneSettings } from '../../src/main/scene-review';
import { scanRepairPlan } from '../../src/shared/repair-plan';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { sceneRepairs } from '../../src/shared/scene-repair';
import { validateProject } from '../../src/shared/project-utils';

function sample(text:string,location:string,quote=text) {
  const p=approvedBaseProject(['他走进书房。','天黑了。',text,'三人继续交谈。',...Array(13).fill('四周很静。')].join('\n'));
  p.readingMode='continuous';
  p.continuousArt='all';
  p.scenes=[['书房','他走进书房'],[location,quote]].map(([place,anchor],n)=>SceneSchema.parse({
    type:'background',location:place,narrativeFrame:'current',settingRole:'establish',
    paragraphStartIdx:n*2,paragraphEndIdx:n*2+2,id:'scene-'+n,
    evidenceRefs:[{paragraphId:'p-'+n*2,quote:anchor}],
    ...(n?{}:{promptStatus:'approved',image:{dataUrl:PNG_A}})
  }));
  return p;
}
it.each([
  ['他扛着锄头，就去了山北的坟地。','山北的坟地'],
  ['他们终于到达了边境的山口。','山口'],
  ['我和他都住在她家的知青点。','知青点'],
  ['我进了一家饭馆想吃点东西。','饭馆'],
  ['三人扎进了沟里的密林。','密林'],
  ['下面是一条很长的地下暗河。','地下暗河']
])('uses the evidence boundary, not the beginning of a page: %s',(text,place)=>{
  const p=sample(text,place),part=p.novel.paragraphs[2],tl=compileSceneTimeline(p);
  expect(timelineAt(tl,part.start)?.sceneId).toBe('scene-0');
  expect(timelineAt(tl,part.end)?.sceneId).toBe('scene-1');
  expect(requiredReadingBackgrounds(p,0,4)).toHaveLength(2);
  const state=resolveVisualPresentation(p,3,p.novel.paragraphs[3].start);
  expect(state.background.scope.scene?.location).toBe(place);
  expect(state.background.candidates).toEqual([]);
  expect(resolvePresentationBackground(p,15).scene).toBeNull();
});
it.each(['他没有去了书院','她打算去书院','他把书扔进了书院','他问：“到了书院吗？”','她想起了书院','她听说他到了书院','他看到了书院的照片'])(
  'does not switch on %s',text=>{
    const p=sample(text,'书院','书院');
    expect(requiredReadingBackgrounds(p,0,4)).toHaveLength(1);
    expect(inspectBackgrounds(p).pending).toHaveLength(0);
  });
it('groups same-offset aliases, never charges for both and preserves old approval',()=>{
  const p=sample('下面是一条极大的地下暗河。','地下暗河');
  p.scenes.push({...p.scenes[1],id:'scene-2',location:'极大的地下暗河',evidenceRefs:[{paragraphId:'p-2',quote:'极大的地下暗河。'}]});
  p.scenes.shift();
  p.scenes.unshift(SceneSchema.parse({id:'scene-0',type:'background',location:'序章',narrativeFrame:'mentioned',paragraphStartIdx:0,paragraphEndIdx:1}));
  p.readingPlan={...p.readingPlan,status:'approved',approvedAt:new Date().toISOString(),backgroundRuleVersion:3,startIdx:0,endIdx:4,styleVersion:p.visualStyle.version};
  const audit=inspectBackgrounds(p);
  expect(audit.duplicates.size).toBe(1);
  expect(scanRepairPlan(p,'all').backgrounds).toBe(1);
  expect(p.scenes).toHaveLength(3);
  expect(hasApprovedReadingPlan(p)).toBe(true);
  expect(getReadingAssetSchedule(p)).toEqual([]);
});
it('only adopts verified model decisions on explicit application without requesting any art',async()=>{
  const p=sample('木屋的炉火映亮了桌面。','木屋');
  const request=vi.fn(async (_system:string,data:string)=>{
    const {candidates}=JSON.parse(data);
    expect(candidates.length).toBe(1);
    expect(data).not.toContain('base64');
    return {rows:[{...candidates[0],verdict:'place'},{id:'fake',verdict:'place'}]};
  });
  const result=await reviewSceneSettings(p,{generateJson:request,testConnection:async()=>0},new AbortController().signal);
  expect(result.decisions).toHaveLength(1);
  expect(inspectBackgrounds(p).pending.length).toBe(1);
  expect(()=>applySceneReview(p,[{...result.decisions[0],location:'湖心'}])).toThrow();
  const next=validateProject(JSON.parse(JSON.stringify(applySceneReview(p,result.decisions))));
  expect(resolvePresentationBackground(next,3).scene?.location).toBe('木屋');
  expect(resolvePresentationBackground(p,3).scene?.location).toBe('书房');
  expect(inspectBackgrounds(next).pending).toHaveLength(0);
  expect(sceneRepairs(next)).toEqual([]);
  expect(next.scenes[1].prompt).toBe('');
  expect(next.readingProgress).toEqual(p.readingProgress);
});
it('does not trust fabricated or duplicated answers, or send requests after cancellation',async()=>{
  const p=sample('石窟的回声令人窒息。','石窟');
  const request=vi.fn(async ()=>({rows:[{id:'scene-1',quote:'虚构',verdict:'place'}]}));
  const provider={generateJson:request,testConnection:async()=>0};
  expect((await reviewSceneSettings(p,provider,new AbortController().signal)).decisions).toEqual([]);
  request.mockResolvedValue({rows:Array(2).fill({id:'scene-1',quote:'石窟的回声令人窒息。',verdict:'place'})});
  expect((await reviewSceneSettings(p,provider,new AbortController().signal)).decisions).toEqual([]);
  await expect(reviewSceneSettings(p,provider,AbortSignal.abort())).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not let a passing thought erase a later arrival or approve it without a second look',()=>{
  const p=sample('他想起失物，只好搀扶老人，一同到了山庄居住。','山庄','一同到了山庄居住');
  const s=p.scenes[1];
  s.narrativeFrame='mentioned';
  p.readingPlan={...p.readingPlan,status:'approved',approvedAt:new Date().toISOString(),
    backgroundRuleVersion:4,deferredSceneIds:['scene-0'],startIdx:0,endIdx:4,styleVersion:p.visualStyle.version};
  expect(inspectBackgrounds(p).pending).toEqual([s]);
  expect(hasApprovedReadingPlan(p)).toBe(true);
  const next=applySceneReview(p,[{id:s.id,location:s.location,evidence:s.evidenceRefs[0],verdict:'place'}]);
  expect(resolvePresentationBackground(next,3).scene?.location).toBe('山庄');
  expect(hasApprovedReadingPlan(next)).toBe(true);
  expect(sceneRepairs(next)).toHaveLength(0);
  expect(getReadingAssetSchedule(next)).toHaveLength(0);
  expect(scanRepairPlan(next,'all',false,false,{backgroundsOnly:true}).ids.has(s.id)).toBe(true);
});

it('separates a background-only repair from illustrations and portraits',()=>{
  const p=sample('他们到了山顶。','山顶');
  p.scenes.push(SceneSchema.parse({id:'scene-3',paragraphStartIdx:2,paragraphEndIdx:3,type:'illustration',
    closeup:true,evidenceRefs:[{paragraphId:'p-2',quote:'他们到了山顶'}]}));
  expect(scanRepairPlan(p,'all',false,false).illustrations).toBe(1);
  const plan=scanRepairPlan(p,'all',false,false,{backgroundsOnly:true});
  expect([...plan.ids]).toEqual(['scene-1']);
  expect(plan.illustrations).toBe(0);
});
