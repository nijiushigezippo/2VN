import React, { useEffect, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import { summarizeBook } from '@shared/bookshelf';
import { storyArtwork } from './ShelfScenery';
import type { Project } from '@shared/schema';
import type { LiveSession } from '../live-reader';
import { Landscape } from './WidePoster';

export function StoryStage({project,pinKey,session,leaving,leave,paused}:{
  project:Project; pinKey:string; session:LiveSession|null; leaving:boolean; paused:boolean; leave(to:'library'|'reading'):void;
}) {
  const {title,chapter}=summarizeBook(project);
  const [art]=React.useState(()=>storyArtwork(project,pinKey));
  const ready=session?.mounted && !leaving;
  const fullscreen=()=>session && window.inkscene?.liveFullscreen?.(session.sessionId);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const work=root.current?.parentElement?.querySelector<HTMLElement>(':scope > .main');
    if (work) work.inert=true;
    return ()=>{ if(work)work.inert=false; };
  },[]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.repeat||leaving)return;
      if(e.key==='Escape') {e.preventDefault();leave('library');}
      if(e.key==='F11'&&ready){ e.preventDefault();void fullscreen(); }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });
  return <div ref={root} className={'story-stage'+(ready?' mounted':'')} role="region" aria-label="沉浸式阅读">
    <div className="stage-art" style={paused?{animation:'none'}:undefined}><Landscape title={title} url={art}/></div>
    {!ready && <header>
      <button disabled={leaving} onClick={()=>leave('library')}><ChevronLeft size={17}/>作品库</button>
      <span aria-hidden="true"/>
    </header>}
    {!ready && <section role="status">
      {chapter && <small>{title}</small>}
      <h2>{chapter || title}</h2>
      <i aria-hidden="true"/>{leaving?'正在返回':'正在进入故事'}
    </section>}
  </div>;
}
