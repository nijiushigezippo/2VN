import React,{useEffect,useState} from 'react';
import {ArrowDown,ArrowUp,GripVertical,Plus,Undo2} from 'lucide-react';
import type {RecentProject} from '@shared/bookshelf';
import {bySeriesOrder,volumeTitle} from '@shared/shelf-series';
import {Landscape,usePoster} from './WidePoster';

function Cover({row}:{row:RecentProject}){
  const {ref,url}=usePoster(row.id);
  return <span ref={ref} className="volume-art"><Landscape title={row.title} url={url}/></span>;
}
export function SeriesOrder({rows,active,disabled,store,add,remove,guard}:{
  rows:RecentProject[];active:string;disabled:boolean;store:(ids:string[])=>void;
  add:()=>void;remove:()=>void;guard:(v:boolean)=>void;
}){
  const sorted=[...rows].sort(bySeriesOrder);
  const ids=sorted.map(b=>b.id);
  const [order,set]=useState<string[]>();
  const [drag,setDrag]=useState('');
  const [over,hover]=useState('');
  const list=order?.length===rows.length && order.every(id=>ids.includes(id)) ? order : ids;
  const dirty=list.some((id,i)=>id!==ids[i]);
  useEffect(()=>{guard(dirty);return ()=>guard(false);},[dirty,guard]);
  function move(id:string,to:number){
    const start=list.indexOf(id);
    if(disabled || start<0 || start===to || to<0 || to>=list.length)return;
    const next=list.slice();
    next.splice(start,1);next.splice(to,0,id);
    set(next);
  }
  return <section className="series-order">
    <div className="series-row"><span className="series-hint">拖动作品调整阅读顺序，已关联的立绘和阅读进度将保留。</span>
      <button className="btn" disabled={disabled||dirty} onClick={add}><Plus size={15}/> 添加续集</button></div>
    <ol className="volume-list">{list.map((id,i)=>{
      const row=rows.find(b=>b.id===id)!;
      return <li key={id} draggable={!disabled && list.length>1} aria-current={id===active}
        className={drag===id?'lifting':over===id?(list.indexOf(drag)<i?'insert-after':'insert-before'):''}
        onDragStart={e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',id);setDrag(id);}}
        onDragOver={e=>{if(drag){e.preventDefault();e.dataTransfer.dropEffect='move';hover(id);}}}
        onDragEnd={()=>{setDrag('');hover('');}} onDrop={e=>{e.preventDefault();if(drag)move(drag,i);setDrag('');hover('');}}>
        <GripVertical size={17} className="volume-grip"/>
        <span className="volume-index">{String(i+1).padStart(2,'0')}</span>
        <Cover row={row}/>
        <div className="volume-meta"><strong>{volumeTitle(row)}</strong>
          <small>{[row.chapter,row.progress===100?'已读完':row.progress||row.started?'已读 '+row.progress+'%':'尚未开始'].filter(Boolean).join('  ·  ')}</small>
        </div>
        {id===active && <span className="volume-now">当前作品</span>}
        <div className="volume-move">
          <button disabled={disabled || !i} aria-label={'上移'+row.title} onClick={()=>move(id,i-1)}><ArrowUp size={16}/></button>
          <button disabled={disabled || i===list.length-1} aria-label={'下移'+row.title} onClick={()=>move(id,i+1)}><ArrowDown size={16}/></button>
        </div>
      </li>;
    })}</ol>
    <div className="series-row">
      <button className="btn btn-ghost" disabled={disabled||dirty} onClick={remove}>移出系列</button>
      <div className="volume-actions">
        {dirty && <button className="btn btn-ghost" disabled={disabled} onClick={()=>set(undefined)}><Undo2 size={15}/> 撤销</button>}
        <button className="btn btn-accent" disabled={disabled||!dirty} onClick={()=>store(list)}>保存顺序</button>
      </div>
    </div>
  </section>;
}
