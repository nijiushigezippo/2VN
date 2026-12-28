import { describe, expect, it } from 'vitest';
import { planCloseups, attachCloseups, eventCoverage } from '../../src/shared/closeup-plan';
import { compileAutoCloseups, repairScenePrompt } from '../../src/main/layered-analysis';
import { ProjectSchema, SceneSchema, TextProviderConfigSchema } from '../../src/shared/schema';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { approvedStyle, baseProject, PNG_A } from '../helpers/visual-fixture';
import { eventPage } from '../../src/shared/key-events';
import { performanceBeat } from '../../src/shared/cinematic';
import { renpySourceReadingEnds } from '../../src/shared/reading-pages';
import { applyRepairScene } from '../../src/shared/repair-plan';
import { smartRepair } from '../../src/shared/smart-repair';

const arc = [
  '匠人扎了个白纸糊裱的纸女人，又给纸人画上了眉眼，远看跟活人一样。',
  '他把纸人放在里屋的炕上，用被子把纸人盖了，心里想，等人来了就推说媳妇病了。',
  '又过了好几天。','客人执意要见她。',
  '他冲进了里屋，往床上一看，一张女人的大白脸，两眼睁着，直勾勾地盯着天花板——是个纸扎的女人！'
];
function sample(lines=arc) {
  const b=approvedStyle(baseProject([...lines,'院子里很安静。'.repeat(395)].join('\n')));
  b.visualStyle.genre='悬疑';
  b.readingPlan={...b.readingPlan,status:'approved',styleVersion:b.visualStyle.version,approvedAt:new Date().toISOString(),
    startIdx:0,endIdx:b.novel.paragraphs.length};
  return b;
}

describe('event direction',()=>{
  it('links a prop across windows without backdating the payoff',()=>{
    const book=sample();
    const all=planCloseups(book,0,6,'smart');
    expect(all.scenes.map(s=>s.closeupBeat?.event?.stage)).toEqual(['setup','conceal','reveal']);
    expect(all.scenes[1].evidenceRefs[0].quote).not.toContain('媳妇');
    const last=planCloseups(book,4,6,'smart').scenes[0];
    expect(last.closeupBeat?.event?.thread).toBe(all.scenes[0].closeupBeat?.event?.thread);
    expect(last.cgPresentation).toBe('full');
    expect(last.closeupBeat!.score).toBeGreaterThanOrEqual(90);
    const restored=ProjectSchema.parse(attachCloseups(book,all.scenes,'smart'));
    expect(eventCoverage(restored,all.events).planned).toBe(3);
    expect(eventCoverage(restored,all.events).ready).toBe(0);
    expect(planCloseups(restored,0,6,'smart').scenes).toEqual([]);
    expect(smartRepair(book).smart?.beats).toBe(3);
  });
  it('keeps a full arc in the opening window despite competing reactions',()=>{
    const b=sample([...arc,'她忽然发现眼前竟然是个怪物。','他紧紧抱着孩子走了出去。','村里一片寂静。'.repeat(470)]);
    const result=planCloseups(b,0,8,'smart');
    expect(result.budget.target).toBe(4);
    expect(result.scenes.slice(0,3).map(s=>s.paragraphStartIdx)).toEqual([0,1,4]);
  });

  it('keeps the reveal on a tight budget and respects opt-outs',()=>{
    const book=sample();
    const one=planCloseups(book,0,5,'smart');
    expect(one.scenes.map(s=>s.paragraphStartIdx)).toEqual([4]);
    expect(one.reasons.budget).toBeGreaterThan(0);
    book.scenes=[{...one.scenes[0],promptStatus:'rejected'}];
    expect(planCloseups(book,0,6,'smart').scenes.some(s=>s.paragraphStartIdx===4)).toBe(false);
    expect(smartRepair({...book,readingMode:'text'}).smart?.beats).toBe(0);
  });
  it('keeps exact anchors, narrows aliases and records rejection reasons',()=>{
    const book=sample(),ref={paragraphId:'p-4',quote:arc[4]};
    const reasons:Record<string,number>={};
    const selected=compileAutoCloseups(book,{closeups:['纸人','纸船','幽灵'].map(focus=>({start:ref,end:ref,focus}))},0,5,'director',reasons);
    expect(selected.map(s=>s.closeupFocus)).toEqual(['纸扎的女人']);
    expect(reasons.focus).toBe(2);
    expect(compileAutoCloseups(book,{closeups:[{start:{...ref,quote:'是个纸人'},end:ref}]},0,5)).toEqual([]);
  });

  it('supports grounded nominations outside local vocabulary and drops unevidenced labels',()=>{
    const book=sample(['潮汐反转，整座浮岛翻转了过来。']);
    const ref={paragraphId:'p-0',quote:book.novel.paragraphs[0].text};
    const rows=compileAutoCloseups(book,{closeups:['翻转','沉没'].map(action=>({start:ref,end:ref,focus:'浮岛',
      event:{category:'wonder',stage:'reveal',action}}))},0,1);
    expect(rows[0].closeupBeat?.event?.category).toBe('wonder');
    expect(rows[1].closeupBeat?.event).toBeUndefined();
  });

  it('uses earlier references for continuity, blocks early reveals, reviews before authorizing art',async()=>{
    const book=sample();
    const plan=smartRepair(book);
    const target=plan.project.scenes.find(s=>s.paragraphStartIdx===1)!;
    const log:string[]=[];
    const result=await repairScenePrompt(plan.project,target.id,
      TextProviderConfigSchema.parse({model:'mock',baseUrl:'http://127.0.0.1:9/v1'}),'',new AbortController().signal,
      async(_,init)=>{
        const [system,user]=JSON.parse(String(init?.body)).messages.map((r:{content:string})=>r.content);
        expect(user).toContain('白纸糊裱');
        expect(user).not.toContain('天花板');
        const review=system.includes('原文核对员');
        log.push(review?'verify':'write');
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(review?
          {reviews:[{id:target.id,matchesSource:true}]}:
          {visualPrompt:log.length===1?'掀开被子露出纸人的全貌。':'近景，炕上的纸人被被子盖住，只见被子的起伏。'})}}]});
      },'batch');
    expect(log).toEqual(['write','write','verify']);
    const next=applyRepairScene(plan.project,plan,result);
    expect(next.readingPlan.closeupVersions?.[target.id]).toBe(target.promptVersion+1);
    expect(next.scenes.find(s=>s.id===target.id)?.closeupBeat?.reviewed).toBe(true);
    expect(smartRepair(next).items.find(s=>s.id===target.id)?.action).toBe('image');
  });

  it('isolates two moments inside a long paragraph on live, export, lookback and late arrival',()=>{
    const line=arc[0]+'院子里很安静。'.repeat(24)+arc[4];
    const b=sample([line]),p=b.novel.paragraphs[0];
    const planned=planCloseups(b,0,2,'smart');
    expect(planned.scenes).toHaveLength(2);
    const cuts=renpySourceReadingEnds(line);
    const page=eventPage(b,planned.scenes[1]),from=p.start+cuts[page-1];
    expect(page).toBeGreaterThan(0);
    expect(resolveVisualPresentation(b,0,from).cg).toHaveLength(0);
    const next=attachCloseups(b,planned.scenes.map(s=>SceneSchema.parse({...s,prompt:'纸人近景',promptStatus:'approved',
      image:{dataUrl:PNG_A,meta:{id:'cg-'+s.id,kind:'scene',status:'approved',styleVersion:b.visualStyle.version,promptVersion:s.promptVersion}}})),'smart');
    expect(resolveVisualPresentation(next,0,from,{start:from,end:from+1}).cg).toHaveLength(0);
    expect(resolveVisualPresentation(next,0,from).cg.map(s=>performanceBeat(s.scene))).toEqual(['reveal']);
    expect(resolveVisualPresentation(next,0,p.start).cg.map(s=>performanceBeat(s.scene))).toEqual(['clue']);
    expect(eventCoverage(next,planned.events).ready).toBe(2);
    expect(planCloseups(next,0,2,'smart').scenes).toHaveLength(0);
  });

  it('does not create events from speculation, dialogue, comparison or a rejected focus',()=>{
    const b=sample(['如果他扎了个纸人，就能藏在柜子里。','“窗外有风。匠人扎了个纸人。”','他看上去像个纸人，忽然倒下。']);
    expect(planCloseups(b,0,3,'smart').events).toEqual([]);
  });

  it('distinguishes missing details from blackout and restores sight after a fire lights up',()=>{
    const b=sample(['他已经看不见一点遗迹。','巷口的影子在移动。','四周漆黑一片。','脚步声越来越近。','前方腾起一道火墙。','我举起一把钥匙。']);
    expect([1,3,5].map(i=>resolveVisualPresentation(b,i,b.novel.paragraphs[i].start).background.intentionalBlank))
      .toEqual([false,true,false]);
  });
});
