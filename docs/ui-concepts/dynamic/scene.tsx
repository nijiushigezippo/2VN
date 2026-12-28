import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Art } from '../glass/demo';
import { readFrame, type Frame } from './library';

type Layer = { frame: Frame; url?: string; key: number };
let serial = 0;
function release(layer: Layer) {
  if (layer.url?.startsWith('blob:')) URL.revokeObjectURL(layer.url);
}

function LayerImage({ layer }: { layer: Layer }) {
  const {frame, url} = layer;
  useEffect(() => () => release(layer), [layer]);
  if (url) return <img src={url} draggable={false} alt="" style={{objectPosition: frame.x+'% '+frame.y+'%'}}/>;
  return frame.tile != null ? <Art cover={frame.tile}/> : null;
}

// The currently painted layer stays visible until its successor decodes and fully fades in.
// Cancelling an obsolete hover also invalidates any outstanding asynchronous file read.
export function Scenery({frame, fallback, paused, thumbnail = false}: {
  frame?:Frame; fallback?:Frame; paused?:boolean; thumbnail?:boolean;
}) {
  const [layers,setLayers]=useState<Layer[]>([]);
  const root=useRef<HTMLDivElement>(null);
  const [inView,setInView]=useState(!thumbnail);
  useEffect(()=>{
    if(!thumbnail || !root.current) return;
    const watch=new IntersectionObserver(([entry])=>setInView(entry.isIntersecting), {rootMargin:'140px'});
    watch.observe(root.current);
    return ()=>watch.disconnect();
  },[thumbnail]);
  useEffect(() => {
    if (!frame || !inView) { setLayers([]); return; }
    let cancelled=false;
    async function prepare(shot: Frame, retry: boolean) {
      const layer:Layer={frame:shot,key:++serial};
      try {
        if (shot.source) {
          if (typeof shot.source === 'string') layer.url=shot.source;
          else {
            const blob=await readFrame(shot);
            if(cancelled) return;
            layer.url=URL.createObjectURL(blob);
          }
          const picture=new Image();
          picture.src=layer.url;
          await picture.decode();
        }
      } catch {
        release(layer);
        if (cancelled) return;
        if (retry && fallback && fallback !== shot) return prepare(fallback,false);
        layer.url=undefined;
      }
      if (cancelled) { release(layer); return; }
      const instant=thumbnail || matchMedia('(prefers-reduced-motion: reduce)').matches;
      setLayers(previous => instant ? [layer] : [...previous.slice(-4),layer]);
    }
    void prepare(frame,true);
    return ()=>{cancelled=true};
  },[frame,fallback,thumbnail,inView]);
  // Also retire old layers when animation events are suppressed by the browser.
  const top=layers.at(-1);
  useEffect(()=>{
    if(!top || layers.length===1) return;
    const timer=setTimeout(()=>setLayers([top]),980);
    return ()=>clearTimeout(timer);
  },[top,layers.length]);
  return <div ref={root} className={thumbnail?'miniature':'scenery' + (paused?' paused':'')} aria-hidden="true">
    {layers.map(layer=><div className="exposure" data-scene={layer.frame.tag} key={layer.key}>
      <div className="photograph" style={{'--x':layer.frame.x+'%','--y':layer.frame.y+'%'} as CSSProperties}>
        <LayerImage layer={layer}/>
      </div>
    </div>)}
  </div>;
}
