import React, { useEffect, useRef, useState } from 'react';
import { Check, Clapperboard, FolderOpen, Trash2, Image as Picture, LayoutGrid, Maximize, Minimize,
  Pause, Play, Plus, ChevronRight, ChevronLeft, SlidersHorizontal } from 'lucide-react';
import type { Project } from '@shared/schema';
import { ShelfScenery, useShelfPreview, type Preview } from './ShelfScenery';
import { ArtDialog } from './ArtCard';
import { Brand } from './Brand';
import { defaultShelfLook, readShelfLook, saveShelfLook, type ShelfLook } from '../shelf-look';

export function useShelfLook(){
  const [look,setLook]=useState(readShelfLook);
  function change(patch:Partial<ShelfLook>) {
    const next={...look,...patch};
    setLook(next);
    saveShelfLook(next);
  }
  return {look,change};
}

export type Appearance=ReturnType<typeof useShelfLook>;

export function ShelfAppearanceControls({look,change}:Appearance) {
  return <>
    {([['blur','磨砂强度',0,36,'px'],['density','面板不透明度',20,90,'%']] as const).map(([key,name,min,max,unit])=>
      <label key={key}>{name}<input aria-label={name} type="range" min={min} max={max} value={look[key]} onChange={e=>change({[key]:Number(e.target.value)})}/>
        <output>{look[key]} {unit}</output></label>)}
    <label>合并同系列作品<input type="checkbox" role="switch" checked={look.groupSeries}
      onChange={e=>change({groupSeries:e.currentTarget.checked})}/></label>
  </>;
}

export function ShelfHeader({toolbar,busy,canOpenFile,open,add,mode,look,change,settings,configure,home}:Appearance & {
  toolbar:React.ReactNode; busy:boolean; canOpenFile:boolean;
  open():void; add():void; mode(grid:boolean):void; settings:boolean; configure(show:boolean):void; home():void;
}) {
  const [full,setFull]=useState(!!document.fullscreenElement);
  const header=useRef<HTMLElement>(null);
  useEffect(()=>{
    const bar=header.current;
    const scroller=bar?.closest('main');
    if(!bar || !scroller)return;
    const update=()=>bar.classList.toggle('is-scrolled',scroller.scrollTop>8);
    update();
    scroller.addEventListener('scroll',update,{passive:true});
    return ()=>scroller.removeEventListener('scroll',update);
  },[]);
  useEffect(()=>{
    const sync=()=>setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[]);
  return <>
    <header className="workspace-topbar cinema-head" ref={header}>
      <button className="cinema-brand" aria-label="我的书架" onClick={home}>
        <Brand/>
      </button>
      <div className="cinema-mode" role="group" aria-label="书库布局">
        <button aria-pressed={!look.grid} onClick={()=>mode(false)}><Clapperboard size={16}/>沉浸</button>
        <button aria-pressed={look.grid} onClick={()=>mode(true)}><LayoutGrid size={16}/>网格</button>
      </div>
      <div className="cinema-tools">
        {toolbar}
        <button title="打开项目" aria-label="打开项目" onClick={open} disabled={busy||!canOpenFile}><FolderOpen size={18}/></button>
        <button className="cinema-add" title="导入小说" aria-label="导入小说" onClick={add} disabled={busy}><Plus size={17}/><span>导入小说</span></button>
        <button title="外观设置" aria-label="外观设置" onClick={()=>configure(true)}><SlidersHorizontal size={18}/></button>
        {document.fullscreenEnabled && <button className="cinema-full" title={full?'退出全屏':'全屏'} aria-label={full?'退出全屏':'全屏'}
          onClick={()=>void (full?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>{})}>
          {full?<Minimize size={17}/>:<Maximize size={17}/>}</button>}
      </div>
    </header>
    {settings && <ArtDialog title="书库与工作台外观" close={()=>configure(false)}>
      <div className="cinema-settings">
        <label>背景缓慢缩放<input type="checkbox" checked={!look.paused} onChange={()=>change({paused:!look.paused})}/></label>
        <p>在封面停留 0.25 秒，或按 ← → 切换作品。系统开启减少动态效果时，缩放和淡入会停用。</p>
        <ShelfAppearanceControls look={look} change={change}/>
        <button className="btn" onClick={()=>change({...defaultShelfLook,grid:look.grid})}>恢复默认参数</button>
      </div>
    </ArtDialog>}
  </>;
}

export function ShelfNavigation({remove,removeHint,index,count,step,paused,pause,choose}:{
  remove?:()=>void; removeHint:string; index:number; count:number; step(n:number):void; paused:boolean; pause():void; choose():void;
}) {
  const motion=paused?'开启背景动效':'暂停背景动效';
  const pad=(n:number)=>String(n).padStart(2,'0');
  return <div className="cinema-nav">
    <button className="cinema-delete" title={removeHint} aria-label="删除作品" aria-haspopup="dialog"
      disabled={!remove} onClick={remove}><Trash2 size={16}/></button>
    <button title="书库预览画面" aria-label="书库预览画面" disabled={!count} onClick={choose}><Picture size={17}/></button>
    <button title={motion} aria-label={motion} onClick={pause}>{paused?<Play size={13} fill="currentColor"/>:<Pause size={13} fill="currentColor"/>}</button>
    <span><b>{pad(index+1)}</b> / {pad(count)}</span>
    <button disabled={count<2} title="上一部" aria-label="上一部" onClick={()=>step(-1)}><ChevronLeft size={18}/></button>
    <button disabled={count<2} title="下一部" aria-label="下一部" onClick={()=>step(1)}><ChevronRight size={18}/></button>
  </div>;
}

export function FramePicker({title,bookId,project,preview,pin,pick,close}:{
  title:string; bookId:string; project:Project|null; preview?:Preview; pin:string; pick(id:string):void; close():void;
}) {
  const chosen=preview?.choices.some(c=>c.id===pin)?pin:'';
  const [draft,setDraft]=useState(chosen);
  const timer=useRef<number>();
  const cancel=()=>window.clearTimeout(timer.current);
  useEffect(()=>cancel,[]);
  const inspect=(id:string)=>{
    cancel();
    timer.current=window.setTimeout(()=>setDraft(id),180);
  };
  const sample=useShelfPreview(draft===chosen?undefined:bookId,project,draft,bookId);
  return <ArtDialog title="书库预览画面" close={close}>
    <div className="cinema-picker">
      <p>《{title}》{preview?.fullPreview
        ? '可选全书已确认的特写和场景封面。自动选择会跟随阅读进度，未读到特写时先展示第一张。'
        : '仅显示已解锁的特写和场景封面。'}</p>
      {!preview ? <p>正在读取画面…</p> : <>
        {!!preview.choices.length && <div className="cinema-sample">
          <ShelfScenery preview={draft===chosen?preview:sample} paused/>
        </div>}
        <div className="cinema-options">
          {[{id:'',label:'自动选择最近的特写'},...preview.choices].map(({id,label})=>
            <button key={id} aria-pressed={id===chosen} onPointerEnter={()=>inspect(id)} onPointerLeave={cancel}
              onFocus={()=>inspect(id)} onClick={()=>pick(id)}>{label}{id===chosen && <Check size={17}/>}</button>)}
        </div>
        {!preview.choices.length && <p>暂无可用画面，书库将显示纯色渐变。</p>}
      </>}
    </div>
  </ArtDialog>;
}
