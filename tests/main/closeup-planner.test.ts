import { describe,expect,it } from 'vitest';
import { closeupBudget, planCloseups, attachCloseups, closeupRhythm } from '../../src/shared/closeup-plan';
import { compileAutoCloseups, proposeCloseups, closeupConflict, repairScenePrompt } from '../../src/main/layered-analysis';
import { SceneSchema, TextProviderConfigSchema } from '../../src/shared/schema';
import { scanRepairPlan } from '../../src/shared/repair-plan';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { approvedStyle, baseProject, PNG_A } from '../helpers/visual-fixture';

const config=TextProviderConfigSchema.parse({baseUrl:'http://127.0.0.1:8000/v1',model:'mock'});
const response=(value:unknown)=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const ref=(i:number,quote:string)=>({paragraphId:'p-'+i,quote});
const subjects=['铜钥匙','血迹','照片','玫瑰','门锁','脚印','戒指','信封','剑锋','车票','纸条','手帕'];
const sentence=(i:number)=>'她在木桌上发现一件物品，是一枚'+subjects[i%subjects.length]+'。';
const body=Array.from({length:12},(_,i)=>sentence(i)+'很久都没有人说话。'.repeat(116));
function story() {
  const book=approvedStyle(baseProject(body.join('\n')));
  book.visualStyle.genre='悬疑推理';
  return book;
}

describe('closeup selection and grounding',()=>{
  it('ranks valid late candidates even after an invalid prefix and spreads more than three through a window',()=>{
    const b=story();
    const rows=body.map((_,i)=>({start:ref(i,sentence(i)),end:ref(i,sentence(i)),focus:subjects[i],
      visualPrompt:'特写，画面中心是'+subjects[i]}));
    const candidates=compileAutoCloseups(b,{closeups:[{},null,{start:ref(2,'假的')},...rows,...rows]},0,12);
    const result=planCloseups(b,0,12,'smart',candidates,false);
    expect(result.scenes.length).toBeGreaterThan(3);
    expect(result.scenes.at(-1)!.paragraphStartIdx).toBeGreaterThan(9);
    expect(new Set(result.scenes.map(s=>s.id)).size).toBe(result.scenes.length);
    expect(new Set(result.scenes.map(s=>s.paragraphStartIdx)).size).toBe(result.scenes.length);
    expect(result.scenes.every(s=>s.promptStatus!=='approved')).toBe(true);
  });

  it.each([['日常生活',4],['都市言情',6],['历史武侠',8],['玄幻冒险',10],['悬疑推理',11],['恐怖灵异',12]] as const)(
    'budgets by length and genre for %s without forcing empty scenes', (genre,rate)=>{
      const book=baseProject('天很蓝。'.repeat(2500));
      book.visualStyle.genre=genre;
      expect(closeupBudget(book).target).toBe(rate);
      expect(closeupBudget(book,0,1,'sparse').target).toBeLessThan(rate);
      expect(closeupBudget(book,0,1,'rich').target).toBeGreaterThan(rate);
      expect(planCloseups(book,0,1,'smart').scenes).toHaveLength(0);
    });

  it('keeps existing artwork, duplicate paragraphs, and explicitly refused drafts out of the replan',()=>{
    const b=story();
    b.scenes=[SceneSchema.parse({id:'scene-0',type:'illustration',paragraphStartIdx:0,paragraphEndIdx:1,
      closeup:true,image:{dataUrl:PNG_A}}),SceneSchema.parse({id:'scene-1',type:'illustration',paragraphStartIdx:1,
      paragraphEndIdx:2,promptStatus:'rejected'})];
    const planned=planCloseups(b,0,12,'smart');
    expect(planned.scenes.every(s=>s.paragraphStartIdx>1)).toBe(true);
    const next=attachCloseups(b,planned.scenes,'smart');
    expect(next.readingProgress).toBe(b.readingProgress);
    expect(next.scenes[0]).toBe(b.scenes[0]);
    expect(attachCloseups(next,planned.scenes,'rich').scenes).toEqual(next.scenes);
    expect(closeupRhythm(b,planned.scenes).longest).toBeLessThan(closeupRhythm(b).longest);
    const plan=scanRepairPlan(next,'all',true,true,{only:new Set(planned.scenes.map(s=>s.id)),promptsOnly:true});
    expect(plan.prompts.size).toBeGreaterThan(3);
    expect(plan.ids.size).toBe(plan.prompts.size);
    expect(plan.ids.has('scene-0')).toBe(false);
  });

  it('rejects unsupported plot facts and time contradictions before model approval',()=>{
    expect(closeupConflict('男性头部特写','积雪被拂开')).toContain('男性');
    expect(closeupConflict('雪地上残留拖拽痕迹','雪地上有脚印')).toContain('拖拽');
    expect(closeupConflict('夜色中地面结冰','天色大亮')).toContain('白天');
    expect(closeupConflict('俯拍雪地上的脚印','雪地上有脚印')).toBeNull();
  });

  it('reviews a structured draft against the exact reveal, retries once, and withholds future evidence',async()=>{
    const book=approvedStyle(baseProject('她拿出一把钥匙，发现有一行刻痕。后来才知道钥匙属于老王。'));
    const anchor=ref(0,'她拿出一把钥匙，发现有一行刻痕。');
    book.scenes=compileAutoCloseups(book,{closeups:[{start:anchor,end:anchor,focus:'钥匙'}]},0,1);
    const events:string[]=[];
    const draft=await repairScenePrompt(book,book.scenes[0].id,config,'',new AbortController().signal,
      async(_,init)=>{
        const [system,user]=JSON.parse(String(init?.body)).messages.map((r:{content:string})=>r.content);
        expect(user).not.toContain('老王');
        if(system.includes('原文核对员')){
          events.push('review');
          return response({reviews:[{id:book.scenes[0].id,matchesSource:true}]});
        }
        events.push('draft');
        if(events.length===1)return response({visualPrompt:'特写，钥匙上留下可疑的血迹。'});
        expect(user).toContain('血迹');
        return response({visual:{subject:'钥匙',state:'表面带有一行刻痕',framing:'微距特写',composition:'焦点落在刻痕上'}});
      },'batch');
    expect(draft.sourceReviewed).toBe(true);
    expect(events).toEqual(['draft','draft','review']);
    expect(draft.scene.prompt).toContain('微距特写');
  });

  it('blocks an approved insert on earlier pages within its own paragraph',()=>{
    const lead='门外传来阵阵钟声。'.repeat(16);
    const b=baseProject(lead+'她发现钥匙。');
    b.visualStyle.status='approved';
    const anchor=ref(0,'她发现钥匙。');
    const [scene]=compileAutoCloseups(b,{closeups:[{start:anchor,end:anchor,focus:'钥匙'}]},0,1);
    b.scenes=[SceneSchema.parse({...scene,prompt:'钥匙特写',promptStatus:'approved',
      image:{dataUrl:PNG_A,meta:{id:'cg-test',kind:'scene',status:'approved',styleVersion:0,promptVersion:1,designVersion:0}}})];
    expect(resolveVisualPresentation(b,0,0).cg).toHaveLength(0);
    expect(resolveVisualPresentation(b,0,lead.length).cg).toHaveLength(1);
    expect(resolveVisualPresentation(b,0,0).cg).toHaveLength(0);
  });

  it('previews a later chapter without touching the source, and stops on cancellation',async()=>{
    const b=story(),before=JSON.stringify(b);
    let count=0;
    const result=await proposeCloseups(b,'smart',config,'',new AbortController().signal,async(_,init)=>{
      count++;
      const p=JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content).source[0];
      const q={paragraphId:p.id,quote:p.text.split('。')[0]};
      return response({closeups:[{start:q,end:q,visualPrompt:'画面聚焦于发现的物品。'}]});
    });
    expect(count).toBeGreaterThan(1);
    expect(result.scenes.length).toBeGreaterThan(3);
    expect(JSON.stringify(b)).toBe(before);
    await expect(proposeCloseups(b,'smart',config,'',AbortSignal.abort(),async()=>{throw Error('unexpected');})).rejects.toThrow('取消');
  });
});
