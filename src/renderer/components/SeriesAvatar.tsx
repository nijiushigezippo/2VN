import React,{useEffect,useRef,useState} from 'react';
import {refOf,type ActorEntry} from '@shared/series-library';
import {desk} from './series-desk-client';

// Frame the top of a cutout in the small circular list icon. The full-size
// preview, the stored portrait and thumbnails outside the library stay intact.
export function frameAvatar({currentTarget:img}:React.SyntheticEvent<HTMLImageElement>){
  img.style.transform='';
  img.style.objectFit='';
  const {naturalWidth:w,naturalHeight:h}=img;
  if(!w||!h)return;
  const canvas=document.createElement('canvas');
  const scale=96/Math.max(w,h);
  const width=canvas.width=Math.max(1,Math.round(w*scale));
  const height=canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  let pixels:Uint8ClampedArray;
  try{
    ctx.drawImage(img,0,0,width,height);
    pixels=ctx.getImageData(0,0,width,height).data;
  }catch{return;}
  let top=height,bottom=0,left=width,right=0;
  for(let y=0;y<height;y++){
    let start=width,end=-1;
    for(let x=0;x<width;x++){
      if(pixels[(y*width+x)*4+3]<128)continue;
      start=Math.min(start,x);end=x;
    }
    if(end-start<2)continue;
    top=Math.min(top,y);bottom=y+1;
    left=Math.min(left,start);right=Math.max(right,end+1);
  }
  const body=bottom-top;
  if(body<6 || (right-left>=width-1 && body>=height-1))return;
  const side=Math.max(.38*body,Math.min(.84*body,(right-left)*.78));
  const x=(left+right-side)/2, y=top-side*.08;
  img.style.objectFit='fill';
  img.style.transform=`translate(${-100*x/side}%,${-100*y/side}%) scale(${width/side},${height/side})`;
}

// Two visible rows at a time. Retain the miniature only, never the original.
const queue:(()=>Promise<void>)[]=[];
let running=0;
function pump(){
  while(running<2 && queue.length){
    running++;
    void queue.shift()!().finally(()=>{running--;pump();});
  }
}
export function SeriesAvatar({series,row}:{series:string;row:ActorEntry}){
  const ref=useRef<HTMLSpanElement>(null);
  const [url,show]=useState('');
  useEffect(()=>{
    let cancelled=false;
    show('');
    if(!row.hasImage)return;
    const observer=new IntersectionObserver(([entry])=>{
      if(!entry.isIntersecting)return;
      observer.disconnect();
      queue.push(async()=>{
        if(cancelled)return;
        try{
          const result=await desk({series,op:'thumb',ref:refOf(row)});
          if(cancelled || !result.bytes)return;
          const image=await createImageBitmap(new Blob([new Uint8Array(result.bytes)]));
          const canvas=document.createElement('canvas');
          const scale=Math.min(1,192/Math.max(image.width,image.height));
          canvas.width=Math.max(1,Math.round(image.width*scale));
          canvas.height=Math.max(1,Math.round(image.height*scale));
          try{canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);}
          finally{image.close();}
          if(!cancelled)show(canvas.toDataURL());
        }catch{/* A missing preview does not block editing. */}
      });
      pump();
    },{rootMargin:'60px'});
    observer.observe(ref.current!);
    return ()=>{cancelled=true;observer.disconnect();};
  },[series,row]);
  return <span ref={ref}>{url?<img alt="" onLoad={frameAvatar} src={url}/>:row.name.slice(0,1)}</span>;
}
