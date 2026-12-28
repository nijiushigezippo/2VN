import React, { useEffect, useId, useRef, useState } from 'react';
import { requestPreview } from '../thumbnails';

const queue: (()=>Promise<void>)[]=[];
let active=0;
function pump(){
  while(active<2 && queue.length){
    active++;
    void queue.shift()!().finally(()=>{active--;pump()});
  }
}

// Keep originals out of the shelf model. A visible card owns only its reduced preview.
export function usePoster(id:string, source?:string){
  const ref=useRef<HTMLElement>(null);
  const [url,setUrl]=useState<string>();
  useEffect(()=>{
    let canceled=false, objectURL:string|undefined;
    setUrl(undefined);
    if(source)return requestPreview(source,960,setUrl);
    if(!ref.current||!window.inkscene?.readPoster||!(/^[a-f0-9]{32}$/.test(id)))return;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      queue.push(async()=>{
        if(canceled)return;
        try{
          const res=await window.inkscene!.readPoster!(id);
          if(canceled||!res.ok||!res.data)return;
          const bitmap=await createImageBitmap(new Blob([new Uint8Array(res.data)]));
          const canvas=document.createElement('canvas');
          canvas.width=Math.min(1280,bitmap.width);canvas.height=Math.max(1,Math.round(canvas.width*9/16));
          const scale=Math.max(canvas.width/bitmap.width,canvas.height/bitmap.height);
          const w=bitmap.width*scale,h=bitmap.height*scale;
          canvas.getContext('2d')?.drawImage(bitmap,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
          bitmap.close();
          const thumb=await new Promise<Blob|null>(done=>canvas.toBlob(done,'image/jpeg',0.87));
          if(thumb&&!canceled){objectURL=URL.createObjectURL(thumb);setUrl(objectURL)}
        }catch{ /* An unavailable file keeps the local landscape. */ }
      });
      pump();
    },{rootMargin:'180px'});
    observer.observe(ref.current);
    return ()=>{canceled=true;observer.disconnect();if(objectURL)URL.revokeObjectURL(objectURL)};
  },[id,source]);
  return {ref,url};
}

const skies=[
 ['#426c79','#e7ceb2','#274e55','#ffefd2'],
 ['#303c59','#ae99a4','#263046','#fbecdc'],
 ['#7b594d','#edc394','#573c32','#ffebc9'],
 ['#2e5654','#bdc7aa','#153d40','#fff5d6'],
 ['#576982','#d7dedb','#21394d','#fff8de']
];
export function Landscape({title,url}:{title:string;url?:string}){
  const seed=Array.from(title).reduce((n,c)=>(Math.imul(n,31)+c.codePointAt(0)!)>>>0,0);
  const [top,sky,ink,sun]=skies[seed%skies.length];
  const id='sky'+useId().replaceAll(':','');
  const [broken,fail]=useState<string>();
  const x=665+seed%154;
  const wave=(i:number,n:number)=>Math.sin(i*1.79+n*8.7+seed);
  const ridges=Array.from({length:4},(_,n)=>{
    const path=Array.from({length:101},(_,i)=>[i*10,275+n*49+wave(i/15,n)*55+wave(i/5,n)*20+wave(i,n)*7].join(','));
    return <polygon key={n} points={path.join(' ')+' 1000,570 0,570'} fill={ink} opacity={.23+n*.21}/>;
  });
  return url&&broken!==url ? <img className="wide-art" alt="" src={url} decoding="async" onError={()=>fail(url)}/> :
    <svg className="wide-art" aria-hidden="true" viewBox="0 0 1000 560" preserveAspectRatio="xMidYMid slice">
      <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor={top}/><stop offset=".56" stopColor={sky}/><stop offset="1" stopColor={ink}/></linearGradient></defs>
      <rect width="1000" height="560" fill={'url(#'+id+')'}/>
      <circle cx={x} cy="173" r="73" fill={sun} opacity=".1"/><circle cx={x} cy="173" r="55" fill={sun}/>
      {ridges}
      <g fill={ink}><path d="M580 120q17 0 22 10q7-14 27-15l-26 21Z"/><path d="M550 149q10-2 16 4q5-9 16-10l-16 15Z"/></g>
      <path fill={ink} d="M0 290 110 375 216 420 350 483 600 540 850 492 1000 401V560H0Z"/>
      {Array.from({length:32},(_,i)=>{
        const a=i*12,h=55+wave(i,2)*32;
        return <path key={i} fill={ink} d="M0 0l-14 50 6-2-13 29 7-2-13 28h54L14 75l7 2-13-29 6 2Z"
          transform={'translate('+a+' '+(343+a*.42-h)+') scale('+h/82+')'}/>;
      })}
    </svg>;
}
