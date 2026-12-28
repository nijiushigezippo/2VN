import { expect, it } from 'vitest';
import { approvedStyle, baseProject, PNG_A } from '../helpers/visual-fixture';
import { SceneSchema, type Project } from '../../src/shared/schema';
import { groundedArrivals, resolvePresentationBackground, withTimelineScan } from '../../src/shared/presentation-scene';
import { missingSettings, repairTimeline, inspectTimeline } from '../../src/shared/scene-timeline';
import { readerCoverage } from '../../src/shared/reader-coverage';
import { smartRepair } from '../../src/shared/smart-repair';
import { applySceneReview, inspectBackgrounds } from '../../src/shared/scene-audit';
import { hasApprovedReadingPlan } from '../../src/shared/reading-flow';
import { validateProject } from '../../src/shared/project-utils';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';

function book(lines:string[]) {
  const p=approvedStyle(baseProject(lines.join('\n')));
  p.readingMode='continuous';
  p.continuousArt='all';
  p.analysisHistory=[{chunkStartIdx:0,chunkEndIdx:lines.length,timestamp:'',success:true,errorMessage:null,sceneDisposition:'scenes'}];
  p.storyState={facts:[],identities:[],windows:[],conflicts:[]};
  p.readingPlan={...p.readingPlan,status:'approved',approvedAt:new Date().toISOString(),startIdx:0,endIdx:lines.length,
    styleVersion:p.visualStyle.version,backgroundRuleVersion:4};
  return p;
}
function event(p:Project,i:number,quote:string) {
  const part=p.novel.paragraphs[i];
  p.storyState!.facts.push({id:'fact-'+i,version:1,kind:'event',certainty:'explicit',frames:['current'],
    evidence:{paragraphId:part.id,quote},revealOffset:part.start+part.text.indexOf(quote)+quote.length});
}
function add(p:Project,i:number,end:number,location:string,quote:string) {
  const s=SceneSchema.parse({id:'scene-'+i,location,narrativeFrame:'current',settingRole:'establish',
    paragraphStartIdx:i,paragraphEndIdx:end,evidenceRefs:[{paragraphId:'p-'+i,quote}],
    promptStatus:'approved',image:{dataUrl:PNG_A}});
  p.scenes.push(s);
  return s;
}
function report(p:Project) {
  const scan=readerCoverage(p,0);
  let next=scan.next();
  while(!next.done) next=scan.next();
  return next.value;
}

it('restores a known residence only after indoor evidence, then separates night and dawn',()=>{
  const p=book(['我们住在她家的知青点。','我们走到溪边。','回到屯子里一看，大家都走了。','她从床底翻出东西。',
    '村民都去了林场。','我们点着火把连夜进了山。深山老林里没有路。','东方出现了曙光，大森林中的风很凉。',
    '我们停了下来。','她说：“那里是山谷。”','我们走进山谷。','太阳升起。']);
  add(p,0,4,'知青点','我们住在她家的知青点');
  add(p,1,2,'溪边','我们走到溪边');
  add(p,9,11,'山谷','我们走进山谷');
  event(p,2,'回到屯子里一看');
  event(p,5,'点着火把连夜进了山');
  const at=(b:Project,i:number)=>resolvePresentationBackground(b,i,b.novel.paragraphs[i].start).scene?.location;
  expect(at(p,3)).toBeUndefined();
  expect(at(p,4)).toBe('知青点');
  const fixed=repairTimeline(p,0,11);
  expect(at(fixed,2)).toBe('溪边');
  expect(at(fixed,3)).toBe('屯子');
  expect(at(fixed,4)).toBe('知青点');
  expect(at(fixed,6)).toBe('深山老林');
  expect(at(fixed,7)).toBe('大森林');
  expect(at(fixed,9)).toBe('大森林');
  expect(at(fixed,10)).toBe('山谷');
  expect(at(fixed,4)).toBe('知青点');
  expect(fixed.readingProgress).toBe(p.readingProgress);
  expect(inspectTimeline(fixed).recoveries).toHaveLength(0);
  expect(fixed.scenes.some(s=>s.location==='林场')).toBe(false);
});

it.each(['他没有回到村子。','他把包扔进了村子。','他问：“回到村子？”','听说他回到村子。','他打算回到村子。',
  '如果他回到村子，我们就走。','他梦见他回到村子。','他回到村子附近。','他回到村子，随后又回到村子。'])(
  'vetoes an unsupported or ambiguous event even if labeled explicit: %s',text=>{
    const p=book([text,'天黑了。']);
    event(p,0,text.includes('回到村子')?'回到村子':'进了村子');
    expect(groundedArrivals(p)).toEqual([]);
  });

it('keeps one-click charges scoped, repeatable, paused on recovery and safe on old jobs',()=>{
  const p=book(['天色渐晚。','他终于回到村子。','村里很静。','远处有人。']);
  event(p,1,'回到村子');
  expect(missingSettings(p,0,1)).toEqual([]);
  const plan=smartRepair(p);
  expect(plan.backgrounds).toBe(1);
  const s=plan.project.scenes[0];
  expect(plan.prompts.has(s.id)).toBe(true);
  expect(p.scenes).toEqual([]);
  const next=validateProject(JSON.parse(JSON.stringify(plan.project)));
  expect(hasApprovedReadingPlan(next)).toBe(true);
  expect(next.readingPlan.deferredSceneIds).toContain(s.id);
  expect(inspectTimeline(next).recoveries).toHaveLength(0);
  expect(smartRepair(next).backgrounds).toBe(1);
  expect(groundedArrivals({...p,storyState:{...p.storyState!,facts:[]}})).toEqual([]);
  p.storyState!.facts[0].revealOffset++;
  expect(missingSettings(p,0,4)).toEqual([]);
  p.storyState!.facts[0].revealOffset--;
  p.readingMode='text';
  expect(missingSettings(p,0,4)).toEqual([]);
});

it('does not charge for a proposed local setting until independently reviewed and confirmed',()=>{
  const p=book(['风停了。','石屋里的墙面潮湿。',...Array(10).fill('一切安静。')]);
  const plan=smartRepair(p);
  const s=plan.project.scenes.find(s=>s.coverageReview)!;
  expect(plan.smart?.reviewIds).toContain(s.id);
  expect(plan.ids.has(s.id)).toBe(false);
  expect(inspectBackgrounds(plan.project).pending).toContain(s);
  const decision={id:s.id,location:s.location,evidence:s.evidenceRefs[0]};
  const declined=applySceneReview(plan.project,[{...decision,verdict:'mention'}]);
  expect(smartRepair(declined).smart?.reviewIds).toEqual([]);
  expect(resolvePresentationBackground(declined,4).scene).toBeNull();
  const accepted=applySceneReview(plan.project,[{...decision,verdict:'place'}]);
  expect(hasApprovedReadingPlan(accepted)).toBe(true);
  expect(smartRepair(accepted).ids.has(s.id)).toBe(true);
});

it('keeps an active conversation past eight paragraphs and stops at an explicit move',()=>{
  const p=book(['我走进书房。',...Array(14).fill('“还在吗？”'),'我走进医院。','一片安静。']);
  add(p,0,1,'书房','我走进书房');
  expect(resolvePresentationBackground(p,13).scene?.location).toBe('书房');
  expect(resolvePresentationBackground(p,16).scene).toBeNull();
  expect(resolveVisualPresentation(p,12,p.novel.paragraphs[12].start).background.candidates.length).toBeGreaterThan(0);
});

it('counts live pages including the trailing gap, excludes darkness, releases the scan after errors',()=>{
  const p=book([...Array(11).fill('天很冷。'),'灯光熄灭。','没有人说话。','灯亮了。',...Array(9).fill('雨停了。')]);
  expect(()=>withTimelineScan(p,()=>{throw Error('stop');})).toThrow('stop');
  const stats=report(p);
  expect(stats.gaps.length).toBe(2);
  expect(stats.excluded).toBeGreaterThan(0);
  expect(stats.total).toBe(stats.covered+stats.missing+stats.excluded);
  expect(stats.gaps.at(-1)?.end).toBe(p.novel.paragraphs.length);
});
