import React,{useEffect,useMemo,useState} from 'react';
import {refOf,type CastGroup,type SeriesChange,type ActorEntry,sameName} from '@shared/series-library';
import {detail,rowId} from './series-desk-client';
import {PreviewImage} from './ArtCard';
import type {VisualAsset} from '@shared/schema';

type Pair={from:ActorEntry;to:ActorEntry;linked:boolean};
export function seriesPairs(groups:CastGroup[],all:ActorEntry[]){
  const pairs:Pair[]=[];
  // Already linked characters can share a look without rechecking names.
  // Unlinked pairs are proposals only, never silently preselected.

  for(const group of groups){
    const from=group.entries.find(e=>!e.independent && !e.manual && e.hasImage && e.prompt.trim());
    if(!from)continue;
    for(const to of all){
      if(from.book===to.book || to.independent || to.manual)continue;
      if(group.key===to.key){pairs.push({from,to,linked:true});continue;}
      if(to.linked || !sameName(from,to) || group.entries.some(e=>e.book===to.book))continue;
      const earliest:ActorEntry|undefined=all.find(e=>e.name===from.name && e.hasImage && !e.manual && !e.independent);
      if(earliest!==from || to.name!==from.name ||
        [from.book,to.book].some(id=>all.filter(e=>e.book===id && sameName(e,from)).length!==1))continue;
      pairs.push({from,to,linked:false});
    }
  }
  return pairs.sort((a,b)=>Number(b.linked)-Number(a.linked));
}

export function SeriesBatch({series,groups,rows,name,busy,run,commit,mark}:{
  rows:ActorEntry[];series:string;groups:CastGroup[];name:(id:string)=>string;busy:boolean;
  run:(label:string,task:()=>Promise<void>)=>Promise<void>;
  commit:(changes:SeriesChange[])=>Promise<void>;mark:(dirty:boolean)=>void;
}){
  const pairs=useMemo(()=>seriesPairs(groups,rows),[groups,rows]);
  const [selected,select]=useState(new Set<number>());
  const [sample,compare]=useState<{i:number;images:(VisualAsset|null)[]}>();
  const [review,show]=useState(false);
  const picked=pairs.filter((_,i)=>selected.has(i));
  useEffect(()=>{mark(selected.size>0);return ()=>mark(false);},[mark,selected]);
  async function submit(){
    const updates=new Map<string,SeriesChange>();
    for(const pair of picked){
      const key=rowId(pair.from);
      if(!updates.has(key)){
        const {actor}=await detail(series,pair.from);
        if(!actor.basePortrait)throw Error('来源立绘已失效。');
        updates.set(key,{key:pair.from.key,mode:'look',source:refOf(pair.from),prompt:pair.from.prompt,
          image:actor.basePortrait,targets:[]});
      }
      updates.get(key)!.targets.push(refOf(pair.to));
    }
    await commit([...updates.values()]);
  }
  return <section className="batch-panel">
    <div className="series-row">
      <strong>{review?'确认同步':'批量同步'} · {new Set(picked.map(p=>p.from.key)).size} 位角色</strong>
      {!review && <button className="btn" disabled={busy||!pairs.length} onClick={()=>select(new Set(
        pairs.flatMap((p,i)=>p.linked?[i]:[])))}>仅全选已关联</button>}
    </div>
    <p>使用阅读顺序中首个可用的统一立绘。手工稿、独立造型和个人形象请单独核对。未关联的同名候选必须逐项确认。</p>
    <div className="batch-list">
    {!pairs.length && <p>没有可同步的角色。可返回角色编辑，手动关联其他作品的角色。</p>}
    {pairs.map(({from,to,linked},i)=>review&&!selected.has(i)?null:
      <div key={i}>
        <div className="cast-pair">
          <label><input type="checkbox" disabled={busy||review} checked={selected.has(i)}
            onChange={()=>{const copy=new Set(selected);if(!copy.delete(i))copy.add(i);select(copy);}}/>
            <strong>{from.name}</strong><small>{linked?'已关联':'确认同一人'}</small></label>
          <span>{name(from.book)} → {name(to.book)} · {to.name}</span>
          <button disabled={busy} onClick={()=>sample?.i===i?compare(undefined):
            void run('正在读取对比图…',async()=>{
              const images=await Promise.all([from,to].map(r=>detail(series,r).then(d=>d.actor.basePortrait)));
              compare({i,images});
            })}>{sample?.i===i?'收起':'对比立绘'}</button>
        </div>
        {sample?.i===i && <div className="pair-images">{sample.images.map((image,j)=>
          <div key={j}>{image?<PreviewImage portrait name={j?to.name:from.name} image={image}/>:<span>暂无立绘</span>}
          <small>{name(j?to.book:from.book)}</small></div>)}</div>}
      </div>)}
    </div>
    <div className="cast-actions">
      {review && <button className="btn" disabled={busy} onClick={()=>show(false)}>返回核对</button>}
      <button disabled={busy||!picked.length} className="btn btn-accent"
        onClick={()=>review?void run('正在准备角色立绘…',submit):show(true)}>{review?'确认更新':'核对所选'} {picked.length} 组</button>
    </div>
  </section>;
}
