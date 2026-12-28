import React, { useEffect, useState } from 'react';
import { CheckCircle2, Image as Landscape, Images, UserRound, Wrench } from 'lucide-react';
import { spoilerEnabled } from '@shared/spoiler-protection';
import { smartRepair, repairSummary } from '@shared/smart-repair';
import { REVIEW_BATCH_SIZE } from '@shared/scene-audit';
import type { Project } from '@shared/schema';
import type { RepairPlan } from '@shared/repair-plan';
import { ArtDialog } from './ArtCard';

const groups=[
  ['portrait','角色立绘',UserRound],['background','场景背景',Landscape],['illustration','特写与插画',Images]
] as const;
export type RepairSteps={done:number;total:number;stopping:boolean};

function Summary({plan,book,disabled,text,images,onStart}:{
  plan:RepairPlan;book:Project;disabled:boolean;text:boolean;images:boolean;onStart:(plan:RepairPlan)=>void;
}) {
  const stats=repairSummary(plan);
  const {resume,expansion,beats}=plan.smart!;
  const review=stats.uncertain;
  const recovered=plan.timeline.recoveries.filter(s=>plan.ids.has(s.id));
  const needText=!!(review || plan.prompts.size || plan.checks.size);
  const missing=[needText&&!text?'文本':'',plan.ids.size&&!images?'图像':''].filter(Boolean).join('和');
  const gaps=plan.timeline.issues.filter(i=>i.kind==='gap' || i.kind==='seam');
  const ready=!!(review || plan.ids.size || plan.fixTimeline);
  const local=plan.fixTimeline && !review && !plan.ids.size;
  const previous=new Map(book.repairJob?.failures.map(f=>[f.id,f.reason]));
  const hint=disabled?'请暂停自动生成并等待当前任务结束':missing?'请先在设置中配置'+missing+'服务':
    local?'仅在本地恢复场景关联':!ready?stats.manual.length?'有素材需要手动确认':'当前范围无需自动修复':
    (plan.ids.size?'最多生成 '+plan.ids.size+' 张图片':'仅复核场景')+' · 模型调用可能计费';
  return <>
    <div className="smart-heading"><div>阅读画面完整度<small>{stats.valid} / {stats.total} 项可用 · 第 {plan.start+1}–{plan.end} 段</small></div>
      <strong>{stats.percentage===null ? review?'待核对':'—' : stats.percentage+'%'}</strong>
    </div>
    <progress aria-label="阅读画面完整度" max={stats.total || 1} value={stats.valid}/>
    <div className="smart-rows">{groups.map(([kind,title,Icon])=>{
      const count=stats.tasks.filter(r=>r.kind===kind).length;
      return <div key={kind}><Icon size={17}/>{title}
        <span className={count?'due':''}>{count ? '待补 '+count+' 张' : '无需补图'}</span></div>;
    })}</div>
    <p className="smart-note">{resume?'优先继续上次未完成的任务。本次不新增镜头，可在「重新规划特写」单独补选。':expansion?'上次复核发现了新背景，尚未提交作画。':''}
      {!!recovered.length && '其中 '+recovered.length+' 处为原文补景，已计入上限。'}
      {review>0 && '自动核对 '+review+' 处地点，新增补图另行确认。'}
      {plan.ids.size>0 && '自动补齐提示词并生成缺图。'}保留已有图片和手工稿。</p>
      {plan.references && plan.illustrations>0 && <p className="muted">会向火山方舟发送已确认的特写参考图。个人照片不参与自动修复。</p>}
    <details className="smart-detail"><summary>查看修复详情{stats.manual.length>0?' · '+stats.manual.length+' 项需手动确认':''}</summary>
      <div>
        {review>0 && <p>向文本服务发送地点引文及相邻短文，预计 {Math.ceil(review/REVIEW_BATCH_SIZE)} 批。无法确认的地点暂缓。</p>}
        {!spoilerEnabled(book) && recovered.map(s=><section key={s.id}><b>第 {s.paragraphStartIdx+1} 段 · {s.location}</b>
          <small>{s.evidenceRefs[0]?.quote}</small></section>)}
        {!!gaps.length && <p>扫描时有 {gaps.length} 处地点衔接待核对。完整度只统计已识别的素材，逐页覆盖见「场景关联」。</p>}
        {plan.fixTimeline && <p>本地恢复 {plan.timeline.fixes} 处场景关联。</p>}
        {!!plan.smart?.keyGaps && <p>识别到 {plan.smart.keyGaps} 处重点剧情缺图。超出预算或已有保留稿的镜头可在「重新规划特写」查看。</p>}
        {beats>0 && <p>按作品密度补选 {beats} 张特写，已计入本次上限。</p>}
        <p>补写提示词 {plan.prompts.size} 项，复核已有提示词 {plan.checks.size} 项。优先复用兼容背景。</p>
        {!plan.valid && <p>本次只处理列出的素材，不替代阅读计划确认。</p>}
        {spoilerEnabled(book) ? <p>防剧透已开启，素材名称、原文和具体原因已隐藏。</p> :
          [...stats.tasks,...stats.manual].map(row=><section key={row.id}><b>{row.name}</b>
          <small>{previous.get(row.id) || row.reason}</small></section>)}
      </div>
    </details>
    <footer><small>{hint}</small>
      <button className="btn btn-accent" disabled={disabled || !!missing || !ready}
        onClick={()=>onStart(plan)}>{resume?'继续修复':expansion?'确认追加补图':'开始智能修复'}</button></footer>
  </>;
}

export function RepairCenter({references,book,disabled,text,images,onStart,progress,onStop,steps,report}:{
  references?:boolean; book:Project; disabled:boolean; text:boolean; images:boolean; onStart:(source:Project,plan:RepairPlan)=>void;
  progress?:string;onStop:()=>void;steps?:RepairSteps;report?:string;
}) {
  const [open,setOpen]=useState(false);
  const [started,setStarted]=useState(false);
  const [rescan,setRescan]=useState(false);
  const [scan,setScan]=useState<{source:Project;plan:RepairPlan}|null>(null);
  const [error,setError]=useState('');
  const finished=started&&!progress&&!!report;
  useEffect(()=>{
    if(!open || progress || finished) return;
    setError('');
    // Allow the dialog to paint before scanning a long novel.
    const timer=setTimeout(()=>{
      try {setScan({source:book,plan:smartRepair(rescan ? {...book,repairJob:undefined} : book,references)});}
      catch {setError('无法读取当前素材，请检查作品并重新打开修复窗口。');}
    },35);
    return ()=>clearTimeout(timer);
  },[open,progress,finished,book,rescan,references]);
  const close=()=>{setOpen(false);setScan(null);setStarted(false);setRescan(false);};
  const done=steps?.done ?? 0,total=steps?.total ?? 0;
  return <>
    <button className="btn btn-ghost" onClick={()=>{setStarted(!!progress);setOpen(true);}}>
      <Wrench size={15} aria-hidden/> {progress?'修复进度':'一键修复'}</button>
    {open && <ArtDialog title={progress?'正在修复':finished?'修复结果':'一键修复'} close={close}>
      <div className="smart-repair">
        <div className="smart-book">{book.name}</div>
        {progress ? <>
          <div className="smart-heading">处理进度<strong>{total?Math.floor(done/total*100)+'%':'准备中'}</strong></div>
          <progress aria-label="处理进度" max={total || 1} value={done}/>
          <p role="status">{progress}</p>
          <p className="smart-note">关闭窗口后仍会继续处理。暂停会等待当前请求结束。</p>
          <footer><button className="btn btn-ghost" disabled={steps?.stopping} onClick={onStop}>暂停修复</button>
            <button className="btn btn-accent" onClick={close}>后台运行</button></footer>
        </> : finished ? <>
          <p role="status">{report}</p>
          <footer><CheckCircle2 size={18} aria-hidden/>
            {book.repairJob?.extraBackgrounds?.length || book.repairJob?.remaining.length || book.repairJob?.reviewRemaining?.length ?
              <button className="btn btn-accent" onClick={()=>{setScan(null);setStarted(false);}}>查看待处理项</button> :
              <button className="btn btn-accent" onClick={close}>完成</button>}</footer>
        </> : error ? <p role="alert">{error}</p> : scan?.source===book ?
          <>
          {scan.plan.smart?.resume && !!scan.plan.timeline.recoveries.length &&
            <p className="smart-note">上次任务未包含新发现的场景。
              <button className="link-button" onClick={()=>{setScan(null);setRescan(true);}}>按当前阅读范围重新扫描</button></p>}
          <Summary plan={scan.plan} book={book} disabled={disabled} text={text} images={images}
            onStart={plan=>{setRescan(false);setStarted(true);onStart(book,plan);}}/></> : <p role="status">正在检查阅读画面…</p>}
      </div>
    </ArtDialog>}
  </>;
}
