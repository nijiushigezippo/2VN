import { describe, expect, it } from 'vitest';
import { approvedBaseProject, approvedScene } from '../helpers/visual-fixture';
import { approveReadingPlan, getReadingAssetQueue, selectReadingCharacters } from '../../src/shared/reading-flow';
import { portraitPriorities, idlePortraits, pageSpeech, portraitDemand, removeIdlePortraits, resolvePageSpeech } from '../../src/shared/portrait-demand';
import { bootstrapWorldBible } from '../../src/shared/worldbible';
import { scanRepairPlan } from '../../src/shared/repair-plan';
import { CharacterSchema, DialogueLineSchema, type Project } from '../../src/shared/schema';
import type { NovelPresentationSegment } from '../../src/shared/novel-presentation';

function sample(text = '林溪站在窗前。\n一阵风吹过。') {
  const book = approvedScene(approvedBaseProject(text));
  book.characters[0].basePortrait!.meta!.approvalMode = 'reading-plan';
  book.readingPlan = {...book.readingPlan,startIdx:0,endIdx:book.novel.paragraphs.length,status:'draft'};
  return approveReadingPlan(book);
}
const missing = (book:Project) => ({...book,characters:book.characters.map(c=>({...c,basePortrait:null}))});
const portraits = (book:Project) => getReadingAssetQueue(book).filter(t=>t.type==='character').map(t=>t.id);

describe('portrait demand', () => {
  it('counts confirmed names in scope and promotes frequent voices without displacing the current speaker',()=>{
    const p=sample('林溪来到窗前。\n小溪和小溪。\n小溪回家。');
    p.characters[0].resolvedAliases=['小溪'];
    const use=portraitDemand(p,0,2).get('char-a')!;
    expect(use.occurrences).toBe(3);
    const map=new Map([['early',{...use,pages:[1],speeches:1}],['main',{...use,pages:[2,3,4],speeches:3}]]);
    const scores=portraitPriorities(map,0);
    expect(scores.get('main')!).toBeGreaterThan(scores.get('early')!);
    expect(portraitPriorities(map,1).get('early')).toBe(101);
  });
  it('preserves the visual design while suppressing cast-only images and automatic repair', () => {
    const book=missing(sample());
    expect(selectReadingCharacters(book,0,2)).toHaveLength(1);
    expect(book.readingPlan.designVersions['char-a']).toBeDefined();
    expect(portraits(book)).toEqual([]);
    const repair = scanRepairPlan(book,'all');
    expect(repair.items.find(r=>r.id==='char-a')).toMatchObject({deferred:true,missing:true});
    expect(repair.portraits).toBe(0);
    expect(scanRepairPlan(book,'all',false,true,{idle:true}).portraits).toBe(1);
  });
  it('enqueues one line only when it enters the authorized window and honors mode changes',()=>{
    const p=missing(sample('林溪来到窗前。\n' + '风吹过。\n'.repeat(25) + '林溪说：“有人来了。”'));
    const instant = {...p,readingMode:'instant' as const};
    expect(portraits(instant)).toEqual([]);
    expect(portraits({...instant,readingProgress:{...instant.readingProgress,paragraphIdx:24}})).toEqual(['char-a']);
    expect(portraits({...p,readingMode:'continuous',continuousArt:'all'})).toEqual(['char-a']);
    expect(portraits({...p,readingMode:'production'})).toEqual(['char-a']);
    expect(portraits({...p,readingMode:'text'})).toEqual([]);
    expect(getReadingAssetQueue(p,0,10).some(t=>t.type==='character')).toBe(false);
  });
  it('re-evaluates after late dialogue analysis even for a previously mentioned speaker',()=>{
    let p:Project = missing(sample('名单里有林溪。\n在宿舍里，林溪悲痛欲绝的说：我们分手吧。'));
    p.storyState={windows:[],conflicts:[],facts:[],identities:[{characterId:'char-a',presence:'mentioned',
      provisional:false,appearance:[],evidence:{paragraphId:'p-0',quote:'名单里有林溪。'}}]};
    expect(portraits(p)).toEqual([]);
    const part=p.novel.paragraphs[1], cut=part.text.indexOf('我');
    const line=DialogueLineSchema.parse({paragraphId:part.id,isNarration:true,speakerId:null,speakerName:null,emotion:null,segments:[
      {type:'narration',start:0,end:cut,speakerId:null,speakerName:null,emotion:null},
      {type:'dialogue',start:cut,end:part.text.length,speakerId:'char-a',speakerName:'林溪',emotion:null}
    ]});
    const updated={...p,dialogueLines:[line]};
    expect(portraitDemand(updated).get('char-a')?.pages).toEqual([1]);
    expect(selectReadingCharacters(updated,0,2)).toHaveLength(1);
    expect(portraits(updated)).toEqual(['char-a']);
    expect(scanRepairPlan(updated,'all').ids.has('char-a')).toBe(true);
    expect(portraits({...updated,dialogueLines:[]})).toEqual([]);
  });
  it('does not show a hidden appearance, even when a speaker has valid dialogue',()=>{
    const book=missing(sample('林溪说：“天快亮了。”\n她戴着一枚胸针。'));
    book.characters[0].appearanceFacts=[{description:'一枚胸针',evidenceParagraphIds:['p-1']}];
    expect(portraits(book)).toEqual([]);
    expect(portraitDemand(book).get('char-a')?.hidden).toBe(1);
  });
  it('does not attribute two voices or a thought to one person',()=>{
    const a:NovelPresentationSegment={id:'s',paragraphId:'p-0',type:'dialogue',start:0,end:2,
      speakerId:'char-a',speakerName:'甲',emotion:null};
    const b={...a,start:2,end:5,speakerId:'char-b',speakerName:'乙'};
    expect(pageSpeech([a,b],0,5)).toMatchObject({mixed:false,fallback:true,speech:undefined});
    expect(pageSpeech([a,{...b,type:'inner_monologue'}],0,5).speech).toBeUndefined();
    expect(pageSpeech([a,{...b,type:'narration',speakerId:null,speakerName:null}],0,5).speech).toBe(a);
  });
  it('never looks ahead for a name inside the speech or rewinds an already revealed name on a continuation',()=>{
    const book=sample('房间很静。\n有人说：我叫林溪。请进。');
    const p=book.novel.paragraphs[1];
    const start=p.text.indexOf('我叫'), later=p.text.indexOf('请进');
    book.storyState={windows:[],conflicts:[],facts:[],identities:[{characterId:'char-a',presence:'present',
      provisional:false,appearance:[],evidence:{paragraphId:p.id,quote:'我叫林溪。'}}]};
    book.worldBible=bootstrapWorldBible(book);
    const parts:NovelPresentationSegment[]=[
      {id:'a',paragraphId:p.id,type:'narration',start:0,end:start,speakerId:null,speakerName:null,emotion:null},
      {id:'b',paragraphId:p.id,type:'dialogue',start,end:p.text.length,speakerId:'char-a',speakerName:'林溪',emotion:null}
    ];
    expect(resolvePageSpeech(book,p,parts,p.start,p.start+start).speech).toBeUndefined();
    expect(resolvePageSpeech(book,p,parts,p.start,p.end).actor).toBeUndefined();
    expect(resolvePageSpeech(book,p,parts,p.start+later,p.end).actor?.id).toBe('char-a');
  });
  it('marks duplicate names without merging solely by name or copying an image',()=>{
    const book=sample();
    book.characters=[...book.characters,CharacterSchema.parse({id:'char-b',name:'林溪'})];
    expect([...portraitDemand(book).values()].every(r=>r.duplicate)).toBe(true);
    expect(book.characters[1].basePortrait).toBeNull();
  });
  it('revalidates each cleanup selection and protects manually adopted and dependent assets',()=>{
    const p=sample(), c=p.characters[0];
    expect(idlePortraits(p)).toEqual([c]);
    const clean=removeIdlePortraits(p,[c]);
    expect(clean.characters[0].basePortrait).toBeNull();
    expect(clean.characters[0].visualDesign).toBe(c.visualDesign);
    expect(clean.readingProgress).toBe(p.readingProgress);
    expect(portraits(clean)).toEqual([]);
    expect(c.basePortrait).not.toBeNull();
    expect(()=>removeIdlePortraits({...p,characters:[{...c}]},[c])).toThrow();
    c.basePortrait!.meta!.approvalMode='manual';
    expect(idlePortraits(p)).toEqual([]);
    c.basePortrait!.meta!.approvalMode='reading-plan';
    c.expressionPortraits={...c.expressionPortraits, [Object.keys(c.expressionPortraits)[0] ?? 'happy']:c.basePortrait};
    expect(idlePortraits(p)).toEqual([]);
  });
});
