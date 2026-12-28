import { spoilerEnabled } from '@shared/spoiler-protection';
import { inspectBackgrounds, REVIEW_BATCH_SIZE, type SceneReviewResult, type SettingDecision } from '@shared/scene-audit';
import React, { useMemo, useState } from 'react';
import { galleryRepair } from '@shared/smart-repair';

import type { Project } from '@shared/schema';
import { scanRepairPlan, type RepairPlan, type RepairScope } from '@shared/repair-plan';
import { ArtDialog } from './ArtCard';

const kinds = {portrait:'角色立绘',background:'场景背景',illustration:'特写与插画'};
const labels = {complete:'可用',prompt:'补提示词',image:'待补图',manual:'需确认',outside:'未选择'};

export type ReviewActions = {
  review: (book:Project)=>Promise<SceneReviewResult|null>;
  apply: (book:Project, decisions:SettingDecision[])=>boolean;
};

function BackgroundReview({book,actions,disabled,text}:{book:Project;actions:ReviewActions;disabled:boolean;text:boolean}) {
  const stats=useMemo(()=>inspectBackgrounds(book),[book]);
  const [preview,setPreview]=useState<{source:Project;result:SceneReviewResult}>();
  const [omit,setOmit]=useState(new Set<string>());
  const [notice,setNotice]=useState('');
  const result=preview?.source.scenes===book.scenes && preview?.source.novel===book.novel ? preview.result : null;
  const selected=result?.decisions.filter(d=>!omit.has(d.id)) ?? [];
  const pending=stats.pending.length;
  async function review() {
    setNotice('');
    const response=await actions.review(book);
    if (!response) {setNotice('复核未完成或作品已变化。未修改时间线。');return;}
    setOmit(new Set());
    setPreview({source:book,result:response});
  }
  return <div className="repair-mentions">
    <b>全书场景复核</b>
    <small>阅读需要 {stats.required.size} 处背景，缺图 {stats.missing} 处。另有 {pending} 处待核对，{stats.duplicates.size} 条重复记录已合并调度。</small>
    {!result && pending>0 && <>
      <small>仅向文本模型发送全书待核对地点的引文及相邻短文，预计 {Math.ceil(pending/REVIEW_BATCH_SIZE)} 批，可能计费。先预览再应用，不生成图片。</small>
      <button className="btn" disabled={disabled || !text} onClick={review}>用 AI 复核全书场景</button>
      {!text && <small>请先配置文本服务。</small>}
    </>}
    {result && <>
      <small>建议新增 {result.decisions.filter(d=>d.verdict==='place').length} 处转场，保留 {result.skipped} 处待核对。取消勾选可跳过单项。</small>
      <div className="setting-results">{result.decisions.map(d=><label key={d.id}>
        <input type="checkbox" checked={!omit.has(d.id)} onChange={()=>{const next=new Set(omit);
          if(next.has(d.id))next.delete(d.id);else next.add(d.id);setOmit(next);}}/>
        <span>第 {Number(d.evidence.paragraphId.slice(2))+1} 段 · {!spoilerEnabled(book) && d.location} · {d.verdict==='place'?'实际地点':'仅提及'}
          {!spoilerEnabled(book) && <small>{d.evidence.quote}</small>}</span>
      </label>)}</div>
      <button className="btn" disabled={disabled || !selected.length} onClick={()=>{
        if(actions.apply(book,selected)) {
          setNotice('已应用 '+selected.length+' 条复核结果。请核对补图数量，完成后保存作品。');
          setPreview(undefined);
        } else setNotice('作品已变化，请重新复核。');
      }}>应用场景复核（不作画）</button>
      <button className="btn btn-ghost" onClick={()=>setPreview(undefined)}>放弃结果</button>
    </>}
    {notice && <small role="status">{notice}</small>}
  </div>;
}


type Kind=keyof typeof kinds;
export function GalleryRepair({book,kind,disabled,images,text,actions,onStart}:{
  book:Project;kind:Kind;disabled:boolean;images:boolean;text:boolean;actions:ReviewActions;
  onStart:(source:Project,plan:RepairPlan)=>void;
}) {
  const [open,setOpen]=useState(false);
  const [optional,setOptional]=useState(false);
  const [verify,setVerify]=useState(false);
  const plan=useMemo(()=>open?galleryRepair(book,kind,optional,verify):null,[open,book,kind,optional,verify]);
  const local=useMemo(()=>open && kind==='background'?scanRepairPlan(book,'all',false,false):null,[open,book,kind]);
  const close=()=>setOpen(false);
  const title=kind==='background'?'场景复核与补图':kind==='portrait'?'批量补齐立绘':'批量补齐插画';
  const needText=!!plan && !!(plan.prompts.size || plan.checks.size);
  return <>
    <button className="btn btn-ghost" onClick={()=>{setOptional(false);setVerify(false);setOpen(true);}}>{title}</button>
    {plan && <ArtDialog title={title} close={close}>
      <div className="repair-center">
        {kind==='background' && <BackgroundReview book={book} actions={actions} disabled={disabled} text={text}/>}
        {local?.fixTimeline && <button className="btn btn-ghost" disabled={disabled}
          onClick={()=>{close();onStart(book,{...local,ids:new Set()});}}>只修复时间线（本地）</button>}
        <div className="repair-mentions">
          <label><input type="checkbox" checked={optional} onChange={e=>setOptional(e.target.checked)}/>
            {kind==='portrait'?'包含仅被提及及未安排出场的角色':kind==='background'?'包含未用于转场及手工创建的背景':'包含手工创建的插画'}</label>
          <label><input type="checkbox" checked={verify} onChange={e=>setVerify(e.target.checked)}/>再次核对已有提示词</label>
        </div>
        <p>全书 {kinds[kind]} · 最多补图 {plan.ids.size} 张。保留已有图和手工稿。</p>
        <details className="repair-list"><summary>查看素材</summary><div>
          {plan.items.filter(r=>r.kind===kind && !r.usable).map((r,i)=><section key={r.id}><b>{spoilerEnabled(book) ? '素材 '+(i+1) : r.name}</b>
            <span>{labels[r.action]}</span>{!spoilerEnabled(book) && <small>{r.reason}</small>}</section>)}
        </div></details>
        <div className="art-actions"><small>{disabled?'等待当前任务结束':!images || needText&&!text?'请先配置所需模型':'模型调用可能计费'}</small>
          <button className="btn btn-accent" disabled={disabled || !plan.ids.size || !images || needText&&!text}
            onClick={()=>{close();onStart(book,plan);}}>开始批量补图</button></div>
      </div>
    </ArtDialog>}
  </>;
}
