import { applySceneReview, REVIEW_BATCH_SIZE } from '@shared/scene-audit';
import { hasApprovedReadingPlan, requiredReadingBackgrounds } from '@shared/reading-flow';
import type { Project, ImageTarget } from '@shared/schema';
import { canRepairRow, applyRepairPortrait, applyRepairScene, repairRow, repairSchedule, usablePicture,
  type RepairPlan } from '@shared/repair-plan';
import { isTransientGenerationError } from './reading';

export type Batch = {
  plan: RepairPlan; paused: boolean; editOnly: boolean; stop: boolean;
  failures: Map<string,string>; stage: string;
  reviewLeft?:string[]; extra?:string[]; unresolved?:number;
  completedSteps?:number; totalSteps?:number;
};

export function repairRecord(book: Project, run: Batch, done = false): NonNullable<Project['repairJob']> {
  const ids = [...run.plan.ids];
  const completed = new Set([...book.characters,...book.scenes]
    .filter(row=>run.plan.ids.has(row.id) && usablePicture(book,row)).map(row=>row.id));
  const remaining = ids.filter(id=>!completed.has(id));
  const reviewRemaining=run.reviewLeft ?? run.plan.smart?.reviewIds ?? [];
  return { ids, remaining, state: !done ? 'running' : !remaining.length && !reviewRemaining.length ? 'complete' : run.stop ? 'stopped' : 'partial',
    ...(run.plan.smart ? {smart:true,reviewRemaining,extraBackgrounds:run.extra ?? run.plan.smart.extra} : {}),
    scope:run.plan.scope, manual:run.plan.includeManual, verify:run.plan.verify,
    failures:Array.from(run.failures,([id,reason])=>({id,reason})).filter(f=>!completed.has(f.id)),
    updatedAt:new Date().toISOString() };
}

// Persist categories, not raw provider messages (they can contain secrets or novel text).
export function failureReason(message: string, image: boolean) {
  if (/401|403|密钥|授权失败/.test(message)) return '请检查服务密钥及权限';
  if (/429|限流/.test(message)) return '服务限流，请稍后续修';
  if (isTransientGenerationError(message)) return '服务暂时不可用，请检查连接后续修';
  if (/抠像/.test(message)) return '请检查本地抠像环境';
  if (/变化|变更|过期/.test(message)) return '内容已变化，请重新扫描';
  return image ? '图片生成或可用性检查失败，请查看后台任务' : '提示词未通过生成或原文复核，请检查素材详情';
}

type Driver = {
  current(): Project | null;
  commit(book: Project): void;
  exclusive<T>(task:()=>Promise<T>): Promise<T>;
  image(target: ImageTarget): Promise<boolean>;
  progress(stage:string): void;
};

export async function executeRepair(run: Batch, driver: Driver) {
  const {plan} = run;
  const approvedRows = new Map([...plan.project.characters,...plan.project.scenes].map(r=>[r.id,r]));
  const live = (id:string) => {
    const book = driver.current();
    const row = book && repairRow(book,id);
    if (!book || !row || row !== approvedRows.get(id) || !canRepairRow(book,plan,row))
      throw new Error('素材已变更');
    return book;
  };
  const tasks = [...plan.prompts,...plan.checks];
  const reviews=plan.smart?.reviewIds ?? [];
  run.totalSteps=reviews.length+tasks.length+(plan.promptsOnly?0:plan.ids.size);
  run.completedSteps=0;
  run.reviewLeft=reviews.slice();
  const extra=new Set(plan.smart?.extra);
  for(let i=0;i<reviews.length;i+=REVIEW_BATCH_SIZE) {
    if(run.stop || !driver.current()) return;
    const ids=reviews.slice(i,i+REVIEW_BATCH_SIZE);
    driver.progress('核对场景 '+(i+1)+'–'+(i+ids.length)+' / '+reviews.length);
    try {
      await driver.exclusive(async()=>{
        const source=driver.current();
        if(!source || run.stop) return;
        const reply=await window.inkscene.reviewSceneSettings(source,ids);
        const current=driver.current();
        if(!current) return;
        if(!reply.ok) throw new Error(reply.error);
        if(source.scenes!==current.scenes || source.novel!==current.novel ||
          reply.data.decisions.some(d=>!ids.includes(d.id))) throw new Error('场景已变化');
        const next=applySceneReview(current,reply.data.decisions);
        if(plan.valid && !hasApprovedReadingPlan(next)) throw new Error('场景计划已变化');
        const required=new Set(requiredReadingBackgrounds(next,plan.start,plan.end).map(s=>s.id));
        for(const d of reply.data.decisions) {
          if(d.verdict==='place' && required.has(d.id) && !plan.ids.has(d.id)) extra.add(d.id);
        }
        run.unresolved=(run.unresolved ?? 0)+reply.data.skipped;
        run.reviewLeft=reviews.slice(i+ids.length);
        run.extra=[...extra];
        run.completedSteps=i+ids.length;
        driver.commit(next);
      });
    } catch (e) {
      if (!driver.current()) return;
      run.failures.set('scene-review',failureReason(e instanceof Error ? e.message : '',false));
      run.stop=true;
      return;
    }
  }
  let serviceError = '';
  for (const [index,id] of tasks.entries()) {
    if (run.stop || !driver.current()) return;
    run.completedSteps=reviews.length+index;
    const item=plan.items.find(r=>r.id===id);
    driver.progress('核对提示词 '+(index+1)+' / '+tasks.length+' · '+(item?.name ?? id));
    if (serviceError) { run.failures.set(id,serviceError); continue; }
    for (let attempt=0;attempt<2;attempt++) {
      if (run.stop || !driver.current()) return;
      try {
        await driver.exclusive(async()=>{
          if (run.stop) return;
          const book = live(id);
          if (plan.checks.has(id)) {
            const result = await window.inkscene.reviewRepairPrompt(book,id);
            live(id);
            if (!result.ok) throw new Error(result.error);
            if (!result.data) throw new Error('原文核对未通过');
            return;
          }
          const row = approvedRows.get(id)!;
          let next: Project;
          if ('visualDesign' in row) {
            const result = await window.inkscene.retryCharacterPrompt(book,id,true);
            if (!result.ok) throw new Error(result.error);
            if (result.data.proposal.characterId !== id) throw new Error('角色不匹配');
            next = applyRepairPortrait(live(id),plan,result.data);
          } else {
            const result = await window.inkscene.retryScenePrompt(book,id,'batch');
            if (!result.ok) throw new Error(result.error);
            if (result.data.scene.id !== id || live(id).characters !== book.characters) throw new Error('场景已变化');
            next = applyRepairScene(live(id),plan,result.data);
          }
          approvedRows.set(id,repairRow(next,id)!);
          driver.commit(next);
        });
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!attempt && isTransientGenerationError(message)) {
          await new Promise(resolve=>setTimeout(resolve,750));
          continue;
        }
        const reason = failureReason(message,false);
        if (/401|403|429|密钥|限流|ECONNREFUSED/.test(message)) serviceError = reason;
        run.failures.set(id,reason);
        const latest = driver.current();
        if (latest) driver.commit(latest);
        break;
      }
    }
  }
  const book = driver.current();
  if (run.stop || !book || plan.promptsOnly) return;
  const queue = repairSchedule(book,plan).filter(({target})=>!run.failures.has(target.id));
  const scheduled = new Set(queue.map(q=>q.target.id));
  for (const id of plan.ids) if (!scheduled.has(id) && !run.failures.has(id))
    run.failures.set(id,'生图预检未通过，请核对提示词、角色依赖和版本');
  for (const [index,{target}] of queue.entries()) {
    if (run.stop || !driver.current()) return;
    run.completedSteps=reviews.length+tasks.length+index;
    driver.progress('生成画面 '+(index+1)+' / '+queue.length+' · '+(plan.items.find(r=>r.id===target.id)?.name ?? target.id));
    try {
      live(target.id);
      if (!await driver.image(target) && !run.failures.has(target.id))
        run.failures.set(target.id,'图片服务未就绪或任务已中断');
    } catch {
      run.failures.set(target.id,'素材已变化，请重新检查');
    }
    const latest = driver.current();
    if (run.failures.has(target.id) && latest) driver.commit(latest);
  }
}
