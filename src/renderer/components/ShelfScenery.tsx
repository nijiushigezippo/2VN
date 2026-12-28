import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '@shared/schema';
import { planShelfPreview, type ShelfInfo } from '@shared/shelf-preview';
import { activeBackdrop } from '@shared/poster';
import { sceneAssetIssue } from '@shared/scene-asset-quality';
import { isDemoProject } from '../reading';
import alley from '../assets/alley-preview.png';
import rain from '../assets/alley-cover.png';

export const demoCover=rain;
const blank:ShelfInfo={excerpt:'',selected:'',choices:[],x:.5,y:.5};
export type Preview = ShelfInfo & {source?:string|Blob};
export function readShelfPins():Record<string,string> {
  try { return JSON.parse(localStorage.getItem('inkscene-shelf-pins') || '{}') ?? {}; }
  catch { return {}; }
}
const intro:Preview={excerpt:'雨后的清晨，空气里弥漫着泥土与青草的气息。',selected:'alley',
  choices:[{id:'alley',label:'林溪 · 雨巷初遇'},{id:'cover',label:'场景封面'}],x:.68,y:.34,source:alley};

function fromActive(project:Project,pin:string):Preview {
  const {info,image,cover}=planShelfPreview(project,pin);
  if(image && !sceneAssetIssue(project,image)) return {...info,source:image.dataUrl};
  const fallback=cover && !sceneAssetIssue(project,cover) ? cover : null;
  return {...info,selected:fallback?'cover':'',source:fallback?.dataUrl};
}

// Re-evaluate the chosen artwork against the recovered book's spoiler policy.
export function storyArtwork(book: Project, key: string) {
  const pin = readShelfPins()[key];
  const frame = fromActive(book, typeof pin === 'string' ? pin : '');
  return typeof frame.source === 'string' ? frame.source : activeBackdrop(book);
}

// A shelf instance owns a small LRU. Neither images nor excerpts are written to preferences.
async function loadRecent(id:string, pin:string):Promise<Preview> {
  const reply=await window.inkscene?.readShelfPreview?.(id,pin);
  if(!reply?.ok || !reply.data) return blank;
  const {bytes,...info}=reply.data;
  if(!bytes) return info;
  const original=new Blob([new Uint8Array(bytes)]);
  const img=await createImageBitmap(original);
  try {
    const scale=Math.min(1,1920/Math.max(img.width,img.height));
    if(scale===1 && original.size<4*1024*1024) return {...info,source:original};
    const canvas=new OffscreenCanvas(Math.max(1,Math.round(img.width*scale)),Math.max(1,Math.round(img.height*scale)));
    const ctx=canvas.getContext('2d');
    if(!ctx) return info;
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    return {...info,source:await canvas.convertToBlob({type:'image/jpeg',quality:.91})};
  } finally { img.close(); }
}

// Keep within the desktop worker limit even during key repeat. Drop superseded requests before I/O.
const queue:(()=>Promise<void>)[]=[];
let running=0;
function pump(){
  while(running<2 && queue.length) {
    running++;
    void queue.shift()!().finally(()=>{ running--; pump(); });
  }
}

export function useShelfPreview(id:string|undefined, active:Project|null, pin:string, revision:unknown):Preview|undefined {
  const recent=useMemo(()=>new Map<string,Preview>(),[revision]);
  const [result,setResult]=useState<{key:string; preview:Preview; revision:unknown}>();
  const key=id+'|'+pin;
  const local=useMemo(()=>{
    if(id==='active' && active) return fromActive(active,pin);
    if(id==='demo') return pin==='cover'?{...intro,source:rain,selected:pin}:intro;
    if(!id) return blank;
  },[id,active,pin]);
  useEffect(()=>{
    if(local || !id) return;
    let cancelled=false;
    queue.push(async()=>{
      if(cancelled)return;
      const preview=recent.get(key) ?? await loadRecent(id,pin).catch(()=>blank);
      if(cancelled)return;
      recent.delete(key);
      if(preview!==blank)recent.set(key,preview);
      if(recent.size>4)recent.delete(recent.keys().next().value!);
      setResult({key,preview,revision});
    });
    pump();
    return ()=>{cancelled=true};
  },[local,key,id,pin,recent,revision]);
  return local ?? (result?.key===key && result.revision===revision?result.preview:undefined);
}

type Layer = {seq:number; url?:string; x:number; y:number; tag:string};

// Keep the shelf artwork at rest behind forms. Never open another project for decoration.
export function WorkspaceScenery({project,pinKey,previous,onPreview}:{
  project:Project|null; pinKey:string; previous?:Preview; onPreview(frame:Preview):void;
}) {
  const pin=useMemo(()=>readShelfPins()[pinKey],[pinKey]);
  const id=project ? (isDemoProject(project)?'demo':'active') : undefined;
  const local=useShelfPreview(id,project,typeof pin==='string'?pin:'',null);
  useEffect(()=>{if(project && local)onPreview(local)},[local,project,onPreview]);
  const frame=project?local:previous;
  return <div className="workspace-scenery" aria-hidden="true">
    {frame?.source && <ShelfScenery preview={frame} paused/>}
  </div>;
}

function Surface({layer}:{layer:Layer}) {
  return <div className="shelf-exposure" data-frame={layer.tag}>
    {layer.url && <img alt="" draggable={false} src={layer.url} style={{
      objectPosition:layer.x+'% '+layer.y+'%', transformOrigin:layer.x+'% '+layer.y+'%'
    }}/>}
  </div>;
}

export function ShelfScenery({preview,paused}:{preview?:Preview;paused:boolean}) {
  const [layers,setLayers]=useState<Layer[]>([]);
  const urls=useRef(new Set<string>());
  const sequence=useRef(0);
  const source=preview?.source;
  const ready=!!preview;
  const x=preview?.x,y=preview?.y,tag=preview?.selected;
  useEffect(()=>{
    if(!ready) return;
    let cancelled=false;
    const blob=source instanceof Blob ? URL.createObjectURL(source) : undefined;
    const url=blob ?? (typeof source==='string'?source:undefined);
    const img=new Image();
    if(url) img.src=url;
    (url?img.decode().then(()=>true,()=>false):Promise.resolve(false)).then(ok=>{
      if(cancelled || !ok) { if(blob) URL.revokeObjectURL(blob); }
      if(cancelled) return;
      if(ok && blob) urls.current.add(blob);
      const next={seq:++sequence.current,url:ok?url:undefined,x:100*(x??.5),y:100*(y??.5),tag:tag??''};
      const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
      setLayers(old=>reduce?[next]:[...old.slice(-4),next]);
    });
    return ()=>{cancelled=true};
  },[ready,source,x,y,tag]);
  useEffect(()=>{
    for (const url of urls.current) if(!layers.some(layer=>layer.url===url)) {
      urls.current.delete(url);
      URL.revokeObjectURL(url);
    }
    if(layers.length<2) return;
    const timer=setTimeout(()=>setLayers(current=>current===layers ? current.slice(-1) : current),960);
    return ()=>clearTimeout(timer);
  },[layers]);
  useEffect(()=>()=>{
    urls.current.forEach(url=>URL.revokeObjectURL(url));
    urls.current.clear();
  },[]);
  return <div className={'shelf-scenery'+(paused?' paused':'')} aria-hidden="true">
    {layers.map(layer=><Surface key={layer.seq} layer={layer}/>)}
  </div>;
}
