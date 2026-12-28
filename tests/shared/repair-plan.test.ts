import { it, expect } from 'vitest';
import { approvedBaseProject, approvedScene, freshDesignProposal, DESIGN } from '../helpers/visual-fixture';
import { applyGalleryPrompt, sceneRepairs } from '../../src/shared/scene-repair';
import { approveReadingPlan, readingReviewFingerprint, getReadingAssetQueue, selectReadingCharacters } from '../../src/shared/reading-flow';
import { applyRepairPortrait, repairSchedule, scanRepairPlan, remainingRepairs } from '../../src/shared/repair-plan';
import { CharacterSchema, SceneSchema } from '../../src/shared/schema';

function sample() {
  const book=approvedScene(approvedBaseProject(Array.from({length:60},(_,i)=>'第'+i+'段。').join('\n')));
  book.readingMode='instant';
  book.readingPlan={...book.readingPlan,status:'draft',startIdx:0,endIdx:60,paused:true};
  book.scenes.push(SceneSchema.parse({id:'scene-2',paragraphStartIdx:45,paragraphEndIdx:46,type:'illustration',
    closeup:true,evidenceRefs:[{paragraphId:'p-45',quote:'第45段。'}],promptRepairFailed:true}));
  return approveReadingPlan(book);
}
it('does not expand the default repair scope and leaves the original pause and exhausted items intact',()=>{
  const book=sample();
  const near=scanRepairPlan(book,'reading');
  expect([...near.ids]).toEqual(['scene-1']);
  expect(near.project.scenes[1].promptRepairFailed).toBe(true);
  const all=scanRepairPlan(book,'approved');
  expect(all.prompts.has('scene-2')).toBe(true);
  expect(all.ids.size).toBe(2);
  expect(all.illustrations).toBe(1);
  expect(all.project.scenes[1].promptRepairFailed).toBeUndefined();
  expect(remainingRepairs(book,all.ids)).toBe(2);
  expect(book.readingPlan.paused).toBe(true);
  expect(book.scenes[1].promptRepairFailed).toBe(true);
  expect(all.project.readingMode).toBe('instant');
});
it('protects drafts and permits inspection without reading authorization',()=>{
  const book=sample();
  book.scenes[0].artDraft='用户手稿';
  book.scenes[1].promptStatus='rejected';
  expect(scanRepairPlan(book,'approved').ids.size).toBe(0);
  expect(scanRepairPlan({...book,readingMode:'text'},'reading').ids.size).toBe(0);
  expect(scanRepairPlan({...book,readingPlan:{...book.readingPlan,status:'draft'}},'approved').items).toHaveLength(3);
});

function withMention(index = 0) {
  const book = sample();
  book.characters.push(CharacterSchema.parse({id:'char-mention', name:'小贩'}));
  book.storyState = {facts:[], conflicts:[], windows:[], identities:[{
    characterId:'char-mention', presence:'mentioned', provisional:true, appearance:[],
    evidence:{paragraphId:'p-'+index, quote:'第'+index+'段。'}
  }]};
  return book;
}

it('lists a missing mention only within the selected range and requires opt-in', () => {
  const book = withMention(42);
  expect(scanRepairPlan(book,'reading').mentioned.size).toBe(0);
  expect(scanRepairPlan(book,'approved').ids.has('char-mention')).toBe(false);
  const plan = scanRepairPlan(book,'approved',true);
  expect(plan.mentioned.get('char-mention')).toBe(43);
  expect(plan.prompts.has('char-mention')).toBe(true);
  expect(plan.portraits).toBe(1);
  expect(scanRepairPlan(book,'approved',false).ids.has('char-mention')).toBe(false);
  expect(book.characters.at(-1)?.visualDesign.version).toBe(0);
});

it('requires a successful review and only schedules the gallery portrait during an explicit batch', () => {
  const plan = scanRepairPlan(withMention(),'approved',true);
  const book = plan.project;
  const proposal = freshDesignProposal(book,'char-mention',DESIGN);
  expect(()=>applyRepairPortrait(book,plan,{proposal,sourceReviewed:false})).toThrow(/核对/);
  expect(repairSchedule(book,plan).some(row=>row.target.id==='char-mention')).toBe(false);
  const next = applyRepairPortrait(book,plan,{proposal,sourceReviewed:true});
  expect(next.readingPlan.designVersions['char-mention']).toBeUndefined();
  expect(next.storyState?.identities[0].presence).toBe('mentioned');
  expect(selectReadingCharacters(next,0,60).some(c=>c.id==='char-mention')).toBe(false);
  expect(getReadingAssetQueue(next).some(t=>t.id==='char-mention')).toBe(false);
  expect(repairSchedule(next,plan).some(row=>row.target.id==='char-mention')).toBe(true);
  const again = scanRepairPlan(next,'approved',true);
  expect(again.ids.has('char-mention')).toBe(true);
  expect(again.prompts.has('char-mention')).toBe(false);
  next.characters.at(-1)!.artDraft = '并发编辑';
  expect(repairSchedule(next,plan).some(row=>row.target.id==='char-mention')).toBe(false);
});

it('skips missing evidence, future appearances, protected drafts, existing pictures and rejected designs', () => {
  const book = withMention();
  const character = book.characters.at(-1)!;
  const missing = () => scanRepairPlan(book,'reading',true).ids.has(character.id);
  const evidence = book.storyState!.identities[0].evidence;
  evidence.quote = '原文里不存在';
  expect(missing()).toBe(false);
  evidence.quote = '第0段。';
  book.storyState!.identities.push({...book.storyState!.identities[0],presence:'present',
    evidence:{paragraphId:'p-42',quote:'第42段。'}});
  expect(missing()).toBe(false);
  book.storyState!.identities.pop();
  expect(missing()).toBe(true);
  character.basePortrait = book.characters[0].basePortrait;
  expect(missing()).toBe(false);
  character.basePortrait = null;
  character.artDraft = '';
  expect(missing()).toBe(false);
  character.artDraft = undefined;
  character.visualDesign.status = 'rejected';
  expect(missing()).toBe(false);
});

function withLocation(index = 0) {
  const book = sample();
  book.scenes[0].evidenceRefs = [{paragraphId:'p-0',quote:'第0段。'}];
  const scene = SceneSchema.parse({
    id: 'scene-3', type: 'background', location: '会议室', narrativeFrame: 'current',
    paragraphStartIdx: index, paragraphEndIdx: index + 1,
    evidenceRefs: [{ paragraphId: 'p-' + index, quote: '第' + index + '段。' }]
  });
  book.scenes.push(scene);
  return { book, scene };
}

it('scans non-transition locations with exact evidence only in confirmed scope', () => {
  const {book,scene} = withLocation(42);
  expect(scanRepairPlan(book,'reading').gallery.size).toBe(0);
  const plan = scanRepairPlan(book,'approved');
  expect(plan.locations).toEqual(['会议室']);
  expect(plan.prompts.has(scene.id)).toBe(true);
  expect(scanRepairPlan(book,'approved',true,false).ids.has(scene.id)).toBe(false);
  expect(sceneRepairs(plan.project).includes(scene)).toBe(false);
  expect(getReadingAssetQueue(plan.project).some(t => t.id === scene.id)).toBe(false);
  expect(repairSchedule(plan.project,plan).some(t => t.target.id === scene.id)).toBe(false);
});

it('binds gallery image generation to the exact source review without authorizing a transition', () => {
  const {book,scene} = withLocation();
  const plan = scanRepairPlan(book,'approved');
  const draft = {...scene, prompt:book.scenes[0].prompt, environment:book.scenes[0].environment, promptVersion:1};
  const preview = {...book, scenes:book.scenes.map(s=>s===scene ? draft : s)};
  const fingerprint = readingReviewFingerprint(preview,'environment',scene.id)!;
  expect(fingerprint).toBeTruthy();
  const result = {scene:draft, sourceReviewed:true, environmentReview:fingerprint};
  expect(()=>applyGalleryPrompt(plan.project,scene,{...result,environmentReview:'old'})).toThrow(/不一致/);
  expect(()=>applyGalleryPrompt(plan.project,scene,{...result,repairFailed:true})).toThrow(/未通过/);
  const updated = applyGalleryPrompt(plan.project,scene,result);
  expect(updated.readingPlan).toBe(plan.project.readingPlan);
  expect(updated.readingPlan.sceneVersions[scene.id]).toBeUndefined();
  expect(repairSchedule(updated,plan).some(t=>t.target.id===scene.id)).toBe(true);
  expect(getReadingAssetQueue(updated).some(t=>t.id===scene.id)).toBe(false);
  const resumed = scanRepairPlan(updated,'approved');
  expect(resumed.prompts.has(scene.id)).toBe(false);
  expect(resumed.gallery.has(scene.id)).toBe(true);
  updated.scenes.at(-1)!.artDraft = '用户修改';
  expect(repairSchedule(updated,plan).some(t=>t.target.id===scene.id)).toBe(false);
});

it('reports protected and ungrounded gallery items without scheduling them', () => {
  const {book,scene} = withLocation();
  for (const change of [{artDraft:'用户修改'}, {promptStatus:'rejected'}, {promptStatus:'edited'},
    {locationAuthority:'manual',narrativeFrame:'mentioned'}, {imageReplacementReviewRequired:true}, {backgroundPromptOverride:true},
    {evidenceRefs:[]}, {type:'illustration',closeup:false}]) {
    book.scenes[2] = SceneSchema.parse({...scene,...change});
    const plan = scanRepairPlan(book,'approved');
    expect(plan.ids.has(scene.id)).toBe(false);
    expect(plan.skipped.join()).toContain('会议室');
  }
});

it('includes separate empty cards for a shared variant without changing normal reading priorities', () => {
  const book = sample();
  book.scenes[0].locationAuthority = 'manual';
  book.scenes[0].locationId = 'loc-alley';
  book.scenes.push({...book.scenes[0], id:'scene-4', paragraphStartIdx:4, paragraphEndIdx:6});
  const active = approveReadingPlan(book);
  const plan = scanRepairPlan(active,'reading');
  expect(plan.backgrounds).toBe(2);
  expect(repairSchedule(plan.project,plan).map(item => item.target.id)).toContain('scene-4');
  expect(getReadingAssetQueue(active,0,20).filter(t=>t.type==='scene')).toHaveLength(1);
});

it('counts every gallery card even when the reading plan is stale or a role lacks consent', () => {
  const b=sample();
  const c=b.characters[0];
  c.basePortrait=null;
  c.assetArchive=[];
  b.scenes[0].prompt='';
  b.scenes[0].promptStatus='unreviewed';
  b.scenes[0].evidenceRefs=[{paragraphId:'p-0',quote:'第0段。'}];
  delete b.readingPlan.designVersions[c.id];
  b.storyState={facts:[],conflicts:[],windows:[],identities:[{
    characterId:c.id,presence:'present',provisional:false,appearance:[],
    evidence:{paragraphId:'p-0',quote:'第0段。'}
  }]};
  expect(scanRepairPlan(b,'all').ids.has(c.id)).toBe(false);
  const scan=scanRepairPlan(b,'all',false,true,{idle:true});
  expect(scan.valid).toBe(false);
  expect(scan.items).toHaveLength(3);
  expect(scan.ids.size).toBe(3);
  expect(scan.prompts.has('scene-1')).toBe(true);
  expect(repairSchedule(scan.project,scan).map(r=>r.target.id)).toContain(c.id);
  expect(scan.project.readingPlan.designVersions[c.id]).toBeUndefined();
  expect(b.readingPlan.paused).toBe(true);
});

it('repairs empty versioned designs, even with no prior failure report', () => {
  const book=withMention();
  book.storyState!.identities[0].presence='present';
  const c=book.characters.at(-1)!;
  c.visualDesign.version=8;
  expect(scanRepairPlan(book,'all').idle).toContain(c.name);
  const plan=scanRepairPlan(book,'all',false,true,{idle:true});
  expect(plan.prompts.has(c.id)).toBe(true);
  expect(repairSchedule(plan.project,plan).some(j=>j.target.id===c.id)).toBe(false);
  c.visualDesign.status='rejected';
  const protectedPlan=scanRepairPlan(book,'all');
  expect(protectedPlan.items.find(i=>i.id===c.id)?.action).toBe('manual');
  expect(protectedPlan.skipped.join()).toContain(c.name);
});

it('includes mentioned inserts, distinguishes hand-created illustrations, and scopes resume by ID',()=>{
  const book=sample();
  const cg=book.scenes[1];
  cg.narrativeFrame='mentioned';
  book.scenes.push({...cg,id:'scene-4',closeup:undefined});
  const standard=scanRepairPlan(book,'all');
  expect(standard.prompts.has(cg.id)).toBe(true);
  expect(standard.manual).toHaveLength(1);
  expect(standard.ids.has('scene-4')).toBe(false);
  const resume=scanRepairPlan(book,'all',true,true,{manual:true,only:new Set(['scene-4'])});
  expect([...resume.ids]).toEqual(['scene-4']);
  expect(resume.items).toHaveLength(4);
  book.scenes[2].artDraft='用户手稿';
  expect(scanRepairPlan(book,'all',true,true,{manual:true}).ids.has('scene-4')).toBe(false);
});

it('does not accept a missing source check as a pass when stricter verification is selected',()=>{
  const book=sample();
  const strict=scanRepairPlan(book,'all',true,true,{verify:true});
  expect(strict.ids.has('scene-1')).toBe(false);
  book.scenes[0].evidenceRefs=[{paragraphId:'p-0',quote:'第0段。'}];
  const checked=scanRepairPlan(book,'all',true,true,{verify:true});
  expect(checked.checks.has('scene-1')).toBe(true);
});
