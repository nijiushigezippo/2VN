import React, { useMemo, useState } from 'react';
import { Aperture } from 'lucide-react';
import type { Project, Scene } from '@shared/schema';
import { eventGrade, eventLabels, reasonLabels, stageLabels } from '@shared/key-events';
import { eventCoverage, attachCloseups, beatLabels, closeupRhythm, planCloseups, type Density } from '@shared/closeup-plan';
import { scanRepairPlan, type RepairPlan } from '@shared/repair-plan';
import { ArtDialog } from './ArtCard';

export type ProposeBeats = (source:Project,density:Density)=>Promise<{
  scenes:Scene[];failed:number;batches:number
} | null>;

export function CloseupPlanner({book,disabled,text,images,onStart,propose}:{
  book:Project; disabled:boolean; text:boolean; images:boolean; onStart:(book:Project,plan:RepairPlan)=>void; propose:ProposeBeats
}) {
  const [open,setOpen]=useState(false);
  const [density,setDensity]=useState<Density>(book.closeupDensity ?? 'smart');
  const [drawing,setDrawing]=useState(images);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [ai,setAi]=useState<{scenes:Scene[];failed:number;batches:number;source:Project}>();
  const [skip,setSkip]=useState<Set<string>>(new Set());
  const local=useMemo(()=>open ? planCloseups(book,0,book.novel.paragraphs.length,density) : null,[open,book,density]);
  const coverage=useMemo(()=>local && eventCoverage(book,local.events),[local,book]);
  const current=ai?.source.scenes===book.scenes && ai.source.novel===book.novel ? ai : undefined;
  const rows=current?.scenes ?? local?.scenes ?? [];
  const selected=rows.filter(s=>!skip.has(s.id));
  const rhythm=open ? closeupRhythm(book,selected,density) : null;
  const count=book.scenes.filter(s=>s.closeup).length;
  const close=()=>{if(!pending)setOpen(false);};
  async function analyze() {
    setPending(true);setError('');
    try {
      const result=await propose(book,density);
      if(result){setAi({...result,source:book});setSkip(new Set());}
      else setError('未获得新方案，已保留本地候选。');
    } catch {setError('分析未完成，请检查文本服务。');}
    finally {setPending(false);}
  }
  function submit() {
    const extended=attachCloseups(book,selected,density);
    const plan=scanRepairPlan(extended,'all',true,true,{only:new Set(selected.map(s=>s.id)),promptsOnly:!drawing});
    if(plan.ids.size!==selected.length){setError('存在未通过预检的候选，请重新扫描或确认全书风格。');return;}
    close();onStart(book,plan);
  }
  return <div className="closeup-tools">
    <span>自动特写 {count} 张 · 已有画面和手工稿会保留</span>
    <button className="btn btn-ghost" disabled={disabled}
      onClick={()=>{setAi(undefined);setSkip(new Set());setError('');setDrawing(images);setOpen(true);}}>
      <Aperture size={15}/>重新规划特写</button>
    {open && local && <ArtDialog title="重新规划特写" close={close} locked={pending}>
      <div className="repair-center">
        <div className="repair-title"><h3>{book.name}</h3><b>已选新增 {selected.length} 张</b></div>
        <p>全文 {local.budget.length.toLocaleString()} 字符 · 当前 {count} 张 · 建议全书约 {local.budget.low}–{local.budget.high} 张</p>
        <div className="beat-density" role="group" aria-label="特写密度">
          {(['sparse','smart','rich'] as const).map((mode,i)=><button key={mode} disabled={pending} className="btn"
            aria-pressed={mode===density} onClick={()=>{setDensity(mode);setSkip(new Set());setAi(undefined);setError('');}}>
            {['精简','智能推荐','丰富'][i]}</button>)}
        </div>
        {rhythm && <div className="beat-chart">
          <div aria-label="从开篇到结尾的特写分布">{rhythm.bars.map((bar,i)=><span key={i}
            title={'全文 '+Math.floor(i*100/16)+'% – '+Math.ceil((i+1)*100/16)+'% · 已有 '+bar.existing+' 张，新增 '+bar.added+' 张'}>
            <i style={{height:Math.min(5,bar.added)*6}}/><b style={{height:Math.min(5,bar.existing)*6}}/>
          </span>)}</div>
          <small>开篇 → 结尾　灰色为已有，绿色为新增 · 最长间隔约 {rhythm.longest.toLocaleString()} 字符</small>
        </div>}
        {coverage && <details className="repair-list">
          <summary>本地识别的重点剧情 · 可用图片 {coverage.ready}/{coverage.total} · 已规划 {coverage.planned}</summary>
          <p>按 A、S 级原文事件核对，含预算外和保留稿。可用表示图片通过审核及版本检查，不代表已阅读。</p>
          <div>{coverage.gaps.slice(0,40).map(s=><section key={s.id+s.evidenceRefs[0].quote}>
            <b>第 {s.paragraphStartIdx+1} 段 · {eventGrade(s.closeupBeat!.score)} · {s.closeupFocus}</b>
            <small>{s.evidenceRefs[0].quote}</small>
          </section>)}</div>
          {coverage.gaps.length>40 && <small>仅列出前 40 处缺图。</small>}
          <p>本次本地筛选 · {Object.entries(local.reasons).map(([key,n])=>reasonLabels[key]+' '+n).join('，') || '无跳过项'}</p>
          {(book.closeupWindows??[]).filter(w=>w.reasons && Object.keys(w.reasons).length).slice(-10).map(w=>
            <p key={w.start+'-'+w.end}>上次分析第 {w.start+1}–{w.end} 段 · {Object.entries(w.reasons!).map(([key,n])=>
              (reasonLabels[key]||key)+' '+n).join('，')}</p>)}
          {book.scenes.filter(s=>s.closeupBeat?.issue).slice(0,20).map(s=>
            <p key={s.id}>第 {s.paragraphStartIdx+1} 段 · {s.closeupBeat!.issue}</p>)}
        </details>}
        <p>本地筛选免费。AI 选镜会分批发送全文至当前文本服务，可能计费，完成后可再挑选。</p>
        {pending ? <button className="btn btn-ghost" onClick={()=>void window.inkscene.cancelRequests()}>正在选镜 · 取消</button> :
          <button className="btn btn-ghost" disabled={disabled || !text} onClick={analyze}>用 AI 补选全文镜头</button>}
        {current && <p>已分析 {current.batches} 批，{current.failed} 批未返回有效结构。已合并本地候选并去重。</p>}
        <details className="repair-list" open={rows.length<=8}>
          <summary>候选镜头 · {rows.length} 张（展开含剧情，可取消勾选）</summary>
          <div>{rows.map(s=><section key={s.id}>
            <label><input type="checkbox" checked={!skip.has(s.id)} disabled={pending} onChange={e=>{
              const next=new Set(skip); if(e.target.checked)next.delete(s.id);else next.add(s.id);setSkip(next);
            }}/> 第 {s.paragraphStartIdx+1} 段 · {s.closeupFocus || s.summary}</label>
            <span>{s.closeupBeat?.event ? [eventGrade(s.closeupBeat.score),eventLabels[s.closeupBeat.event.category],
              stageLabels[s.closeupBeat.event.stage]].join(' · ') : s.closeupBeat && beatLabels[s.closeupBeat.kind]}</span>
            <small>{s.evidenceRefs[0]?.quote}</small>
          </section>)}</div>
        </details>
        <label><input type="checkbox" checked={drawing} disabled={!images || pending}
          onChange={e=>setDrawing(e.target.checked)}/>原文复核通过后自动生成图片</label>
        <p>{drawing?'本次最多新增 '+selected.length+' 张图片。':'只生成并复核提示词，完成后暂停自动作画。'}
          仅对所选镜头提交请求，文本、图片及重试可能计费。保留原图、阅读进度及其他素材。</p>
        {(!text || book.visualStyle.status!=='approved') && <p>请先配置文本服务并确认全书风格。</p>}
        {error && <p role="alert">{error}</p>}
        <div className="art-actions"><button className="btn btn-ghost" disabled={pending} onClick={close}>取消</button>
          <button className="btn btn-accent" disabled={disabled || pending || !selected.length || !text || book.visualStyle.status!=='approved'}
            onClick={submit}>{drawing?'确认补齐特写':'仅补提示词'}</button></div>
      </div>
    </ArtDialog>}
  </div>;
}
