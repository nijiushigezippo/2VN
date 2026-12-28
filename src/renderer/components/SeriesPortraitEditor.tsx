import React,{useEffect,useRef,useState} from 'react';
import {ImageUp,History,Sparkles,Scan,Maximize2,ArrowRight,ChevronDown,Ellipsis,UserRound,Save} from 'lucide-react';
import {artHistory,artPrompt,prepareArt,adoptArt} from '@shared/art-workbench';
import {characterPortraitDescription} from '@shared/reading-quality';
import {refOf,sameName,type ActorEntry,type CastGroup,type SeriesChange} from '@shared/series-library';
import type {VisualAsset} from '@shared/schema';
import {getAssetDisplayDataUrl} from '@shared/portrait-cutout';
import {ArtDialog,PreviewImage} from './ArtCard';
import {useSeriesConfirm} from './SeriesConfirm';
import {photoSource,removeBackground} from './role-photo';
import {desk,detail,rowId,type Detail} from './series-desk-client';

type Cursor={start:number;end:number;direction:HTMLTextAreaElement['selectionDirection'];scroll?:number};
export type DraftView={group:string;source:string;selected:string[];cursor?:Cursor};
const cursorOf=(field:HTMLTextAreaElement|null):Cursor|undefined=>field ? {
  start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,scroll:field.scrollTop
}:undefined;

type Props={
  group:CastGroup;series:string;rows:ActorEntry[];name:(id:string)=>string;busy:boolean;partial:boolean;
  mark:(dirty:boolean)=>void;fail:(message:string)=>void;
  run:(label:string,task:()=>Promise<void>)=>Promise<void>;
  resume?:DraftView;
  apply:(changes:SeriesChange[],view?:DraftView)=>Promise<void>;
};
const title=(r:ActorEntry)=>r.independent?'独立造型':r.hasDraft?'已存提示词草稿':r.manual?'手工或个人造型':r.hasImage?'已有立绘':'尚未生成';
export function SeriesPortraitEditor({series,group,rows,name,busy,run,apply,fail,mark,partial,resume}:Props){
  // Only stable IDs cross the save/re-index boundary. Always use fresh file stamps.
  const restored=resume?.group===group.key && group.entries.find(r=>rowId(r)===resume.source);
  const [source,pick]=useState(restored || group.first);
  const [value,load]=useState<Detail>();
  const [prompt,write]=useState(source.prompt);
  const inline=useRef<HTMLTextAreaElement>(null);
  const large=useRef<HTMLTextAreaElement>(null);
  const [expanded,expand]=useState(false);
  const {ask,confirmation}=useSeriesConfirm();
  const waiting=!!confirmation || busy;
  const cursor=useRef(restored ? resume?.cursor : undefined);
  const [alias,rename]=useState(source.aliases.join('、'));
  const [proposal,preview]=useState<VisualAsset>();
  const [history,showHistory]=useState(false);
  const [zoom,enlarge]=useState(false);
  const [review,confirming]=useState(false);
  const [more,choose]=useState('');
  const [extras,include]=useState<ActorEntry[]>([]);
  const [reasons,suggest]=useState(new Map<string,string>());
  const targets=[...group.entries,...extras];
  const [selected,check]=useState(()=>new Set(group.entries.filter(r=>
    restored ? resume!.selected.includes(rowId(r)) : !r.independent&&!r.manual).map(rowId)));
  const options=rows.filter(r=>!r.linked && r.key!==group.key && !targets.some(t=>t.book===r.book));
  const candidates=options.filter(c=>group.entries.some(e=>sameName(c,e)));
  const chosen=targets.filter(t=>selected.has(rowId(t)));
  const [compare,inspect]=useState<Detail>();
  const dirty=!!proposal || prompt!==source.prompt || alias!==source.aliases.join('、') || extras.length>0;
  // The dialog has mounted by the time this effect runs. Portrait loading
  // never participates in focus, selection or IME composition.
  useEffect(()=>{
    const field=expanded?large.current:inline.current;
    const at=cursor.current;
    if(waiting || !at || !field)return;
    cursor.current=undefined;
    field.focus({preventScroll:true});
    field.setSelectionRange(at.start,at.end,at.direction);
    if(!expanded)field.scrollTop=at.scroll ?? field.scrollHeight;
  },[expanded,review,waiting]);
  function toggleEditor(open:boolean){
    cursor.current=cursorOf(open?inline.current:large.current);
    expand(open);
  }
  useEffect(()=>{mark(dirty);return ()=>mark(false);},[mark,dirty]);
  useEffect(()=>{
    let stop=false;
    load(undefined);
    void detail(series,source).then(data=>{if(!stop)load(data);},e=>{if(!stop)fail(e.message);});
    return ()=>{stop=true;};
  },[series,source,fail]);
  const original=value?.actor.basePortrait;
  const image=proposal ?? original;
  const ready=!busy && !!value;
  const aliases=alias!==source.aliases.join('、') ? [...new Set(alias.split(/[、，,\n]/).map(n=>n.trim()).filter(Boolean))] : undefined;
  const base={source:refOf(source),key:group.key};
  function single(row:ActorEntry,mode:SeriesChange['mode']){
    const view=mode==='draft' ? {group:group.key,source:rowId(source),selected:[...selected],cursor:cursorOf(inline.current)} : undefined;
    const action=mode==='unlink'?'解除关联':mode==='independent'?'设为独立造型':mode==='draft'?'保存草稿':'恢复统一造型';
    const description=mode==='unlink'?'解除身份关联并保留当前立绘':mode==='independent'?'设为独立造型，后续默认不同步':mode==='draft'?'仅保存本作品的提示词草稿，不替换立绘':'关联为同一人并保留当前立绘';
    const request=()=>ask(action,'《'+name(row.book)+'》'+row.name+'将'+description+'。',action,()=>{
      void apply([{...base,targets:[refOf(row)],mode,prompt:mode==='draft'?prompt:undefined}],view);
    });
    if(dirty && mode!=='draft')ask('放弃造型编辑','放弃本次未应用的造型编辑吗？','继续',request);
    else request();
  }
  function add(r:ActorEntry){
    include([...extras,r]);choose('');
    check(new Set([...selected,rowId(r)]));
  }
  function changeSource(row:ActorEntry){
    const change=()=>{
      load(undefined);pick(row);write(row.prompt);rename(row.aliases.join('、'));preview(undefined);
      include([]);choose('');showHistory(false);suggest(new Map());fail('');
    };
    if(dirty)ask('切换造型来源','放弃本次编辑并切换到《'+name(row.book)+'》的造型吗？','放弃并切换',change);
    else change();
  }
  function aiMatch(){
    ask('核对角色身份','将所选角色与候选人的姓名、外貌资料和少量原文片段交给已配置的文本模型核对。可能产生文本费用，结果只作建议。','确认核对',()=>
      run('正在核对角色身份…',async()=>{
        const found=new Map<string,string>();
        const sorted=[...candidates,...options.filter(r=>!candidates.includes(r))];
        for(let i=0;i<sorted.length;i+=35){
          const set=[source,...sorted.slice(i,i+35)];
          const result=await desk({op:'match',series,items:set.map(r=>({
            name:[r.name,...r.aliases].join('、').slice(0,100),facts:r.facts,context:r.context
          }))});
          for(const pair of result.matches??[])found.set(rowId(set[pair.b]),pair.reason);
        }
        suggest(found);
        if(!found.size)fail('未找到证据充分的同一人，仍可手动指定。');
      }));
  }
  function generate(){
    if(!value)return;
    ask('生成角色立绘','生成一张新的角色立绘可能产生图片服务费用，确认应用前不会替换原图。','确认生成',()=>
      run('正在生成对比立绘…',async()=>{
        const {book,actor}=value;
        const target={type:'character' as const,id:actor.id,kind:'base' as const};
        const snapshot=prepareArt(book,target,prompt);
        const result=await window.inkscene.generateImage(snapshot,target,{requestId:crypto.randomUUID(),fresh:true});
        if(!result.ok)throw Error(result.error);
        const checked=adoptArt(book,target,{original:actor,prompt,result:result.data});
        preview(checked.characters.find(c=>c.id===actor.id)!.basePortrait!);
      }));
  }
  function retry(){
    if(!value)return;
    // Cancel and failure restore the existing selection. Only a new result
    // moves the caret, after the dialog and the read-only state have cleared.
    cursor.current=cursorOf(inline.current);
    ask('重写立绘提示词','使用文本模型为「'+source.name+'」重写提示词，可能产生文本费用，不会生成图片。'+
      (modified?'成功后会替换当前未保存的提示词。':''),'确认重写',()=>
      run('正在生成角色提示词…',async()=>{
        const response=await window.inkscene.proposeCharacterDesign(value.book,source.actor);
        if(!response.ok)throw Error(response.error);
        const text=characterPortraitDescription(response.data.design);
        if(!text)throw Error('没有可用的立绘描述。');
        if(text!==prompt)cursor.current={start:text.length,end:text.length,direction:'none'};
        write(text);
      }));
  }
  function upload(){
    void run('正在读取本地图片…',async()=>{
      const res=await window.inkscene.pickImage();
      if(!res.ok)throw Error(res.error);
      if(res.data)preview({dataUrl:res.data.dataUrl});
    });
  }
  function cutout(){
    if(!image)return;
    void run('正在本机抠图…',async()=>{
      const canvas=await removeBackground(await photoSource(image.dataUrl));
      preview({dataUrl:canvas.toDataURL('image/png')});
    });
  }
  const same=!!image && original?.dataUrl===image.dataUrl;
  const aliasOnly=!proposal && !image && !!aliases;
  const draftsOnly=!image && !aliasOnly;
  const canApply=ready && chosen.length>0 && (!!prompt.trim() || aliasOnly) && !partial;
  const list=(
    <div className="cast-targets">
    {targets.map(row=><div className="cast-target" key={rowId(row)}>
      <label><input type="checkbox" disabled={busy} checked={selected.has(rowId(row))}
        onChange={()=>{const copy=new Set(selected);if(!copy.delete(rowId(row)))copy.add(rowId(row));check(copy);}}/>
        <span>{name(row.book)}
          {(review || row.name!==source.name || extras.includes(row) || row.independent || row.manual || row.hasDraft || !row.hasImage) &&
            <small>{row.name} · {extras.includes(row)?'需确认身份':title(row)}</small>}
        </span>
      </label>
      {!review && <details>
        <summary aria-label={name(row.book)+' · 更多'} title="更多操作"><Ellipsis size={17}/></summary>
        <div>
        <button disabled={busy} onClick={()=>void run('正在载入立绘…',async()=>inspect(await detail(series,row)))}>查看造型</button>
        {extras.includes(row)?<>
          <button disabled={busy} onClick={()=>single(row,'independent')}>同一人，保留独立造型</button>
          <button disabled={busy} onClick={()=>include(extras.filter(r=>r!==row))}>移除候选</button>
        </>:<>
          {row!==source && <button disabled={busy} onClick={()=>changeSource(row)}>使用此作品为来源</button>}
          <button disabled={busy} onClick={()=>single(row,row.independent?'link':'independent')}>{row.independent?'恢复统一造型':'设为独立造型'}</button>
          {(row.linked||group.entries.length>1) && <button disabled={busy} onClick={()=>single(row,'unlink')}>解除关联</button>}
        </>}
        </div>
      </details>}
    </div>)}
    </div>
  );
  const modified=prompt!==source.prompt;
  const promptProps={
    value:prompt,onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>write(e.currentTarget.value),
    readOnly:busy,maxLength:12000,placeholder:'填写外貌、服饰、姿态等角色特征'
  };
  const state=modified?'未保存':source.hasDraft?'已存草稿':'';
  return <>
    <section className="cast-canvas" aria-label="立绘预览">
      <div className="cast-canvas-top">
        <div className="cast-source">
          {group.entries.length>1 ? <>
            <select disabled={busy||review} aria-label="造型来源" title="切换造型来源" value={rowId(source)} onChange={e=>changeSource(group.entries.find(r=>rowId(r)===e.target.value)!)}>
              {group.entries.map(r=><option key={rowId(r)} value={rowId(r)}>来源 · {name(r.book)}{r.name!==source.name?' · '+r.name:''}</option>)}
            </select>
            <ChevronDown size={14}/>
          </>:<span>来源 · {name(source.book)}</span>}
        </div>
        {image && <button aria-label="放大立绘" title="放大立绘" onClick={()=>enlarge(true)}><Maximize2 size={16}/></button>}
      </div>
      <div className={'cast-exhibit'+(!same&&original&&proposal?' paired':'')}>
        {!same&&original&&proposal && <div><PreviewImage portrait image={original} name="原图" size={500}/><small>原图</small></div>}
        {image?<div><PreviewImage portrait image={image} name={source.name} size={820}/>{proposal && <small>待应用</small>}</div>:
          <span className="cast-empty"><UserRound size={44} strokeWidth={1.25}/>{value?'尚无立绘':'正在载入…'}</span>}
      </div>
      {!review && <div className="cast-image-tools" role="group" aria-label="立绘操作">
        <button aria-label={original?'重新生成':'生成立绘'} title={original?'重新生成':'生成立绘'} disabled={!ready||!prompt.trim()} onClick={generate}>
          <Sparkles size={16}/><span>{original?'重新生成':'生成立绘'}</span>
        </button>
        <button aria-label="上传图片" title="上传图片" disabled={!ready} onClick={upload}><ImageUp size={16}/><span>上传图片</span></button>
        <button aria-label="抠图" title="抠图" disabled={!ready||!image} onClick={cutout}><Scan size={16}/><span>抠图</span></button>
        <button aria-label="历史版本" title="历史版本" disabled={!ready} onClick={()=>showHistory(true)}><History size={16}/></button>
      </div>}
    </section>
    <section className="cast-edit">
      <div className="cast-info">
        <h3>{review?'确认同步 · ':''}{source.name}</h3>
        <small>出场 {group.count} 段　·　{group.speech} 句对白　·　{group.entries.length} 部作品</small>
        {proposal && !review && <button disabled={busy} onClick={()=>preview(undefined)}>放弃新图</button>}
      </div>
      <div className="cast-options">
      {review?<><p>{draftsOnly?'仅保存提示词草稿，保留现有图片及角色关联。':'更新勾选作品中的角色'+(aliasOnly?'别名':'立绘与提示词')+'。同名候选将关联为同一人，选中的独立造型将改为统一造型。'}</p>
        {list}
        {extras.length>0 && <p className="cast-alert">请核对角色身份。同名的警察、医生等可能是不同人物。</p>}
        <p>原图进入历史版本。此次同步不调用生图。可恢复上次更新。</p>
      </>:<>
        <div className="cast-label cast-prompt-bar">
          <strong>立绘提示词</strong>
          <small aria-live="polite" data-modified={modified}>{state}</small>
          <button disabled={!ready} onClick={retry}><Sparkles size={13}/> AI 重写</button>
          <button aria-label="放大编辑提示词" title="放大编辑提示词" disabled={busy} onClick={()=>toggleEditor(true)}><Maximize2 size={14}/></button>
        </div>
        <textarea ref={inline} aria-label="立绘提示词" {...promptProps}/>
        <div className="cast-label cast-scope"><strong>关联作品</strong>
          {chosen.length<targets.length && <button disabled={busy} onClick={()=>check(new Set(targets.map(rowId)))}>全选</button>}
        </div>
        {list}
        <details className="cast-more">
          <summary>{options.length?'别名与其他关联':'角色别名'}<ChevronDown size={15}/></summary>
          <input aria-label="角色别名" disabled={!ready} placeholder="多个别名以顿号分隔" value={alias} onChange={e=>rename(e.target.value)}/>
          <small>修改后仅替换勾选角色的已确认别名，保留原文名字。</small>
          {options.length>0 && <div className="cast-link">
            <div className="cast-label"><strong>关联其他作品的角色</strong><button disabled={busy} onClick={aiMatch}>AI 核对</button></div>
            {options.filter(o=>reasons.has(rowId(o))||candidates.includes(o)).map(o=>
              <button className="cast-suggestion" disabled={busy} key={rowId(o)} onClick={()=>add(o)}>
                ＋ {name(o.book)} · {o.name}<small>{reasons.get(rowId(o)) ?? '同名候选，请核对身份'}</small></button>)}
            <div className="cast-tools"><select value={more} disabled={busy} aria-label="手动选择角色" onChange={e=>choose(e.target.value)}>
              <option value="">手动选择其他角色</option>
              {options.map(o=><option key={rowId(o)} value={rowId(o)}>{name(o.book)} · {o.name}</option>)}
            </select><button disabled={busy||!more} onClick={()=>add(options.find(o=>rowId(o)===more)!)}>添加</button></div>
          </div>}
        </details>
      </>}
      </div>
      <div className="cast-actions">
        {review ? <button className="btn" disabled={busy} onClick={()=>confirming(false)}>返回</button> :
          <button className="btn btn-ghost" aria-label="仅存提示词草稿" title={'仅在《'+name(source.book)+'》保存提示词草稿'}
            disabled={busy||!prompt.trim()||!!proposal||!!extras.length||alias!==source.aliases.join('、')} onClick={()=>single(source,'draft')}>
            <Save size={15}/>存草稿
          </button>}
        <button className="btn btn-accent" disabled={!canApply} onClick={()=>{
          if(!review){cursor.current=cursorOf(inline.current);confirming(true);return;}
          void apply([{...base,targets:chosen.map(refOf),mode:draftsOnly?'draft':aliasOnly?'link':'look',image:image??undefined,prompt,aliases}]);
        }}>{review?'确认更新 '+chosen.length+' 部作品':(draftsOnly?'同步草稿 · ':'应用到系列 · ')+chosen.length}<ArrowRight size={14}/></button>
      </div>
    </section>
    {confirmation}
    {expanded && <ArtDialog title={source.name+' · 编辑立绘提示词'} close={()=>toggleEditor(false)}>
      <div className="cast-prompt-large">
        <div className="cast-row-info"><span>{name(source.book)}</span><span>{state}　{prompt.length} / 12000</span></div>
        <textarea ref={large} aria-label="完整立绘提示词" {...promptProps}/>
        <div className="cast-row-info">
          <small>修改会带回角色库，保存草稿或应用后生效。</small>
          <button className="btn btn-accent" onClick={()=>toggleEditor(false)}>完成编辑</button>
        </div>
      </div>
    </ArtDialog>}
    {history && value && <ArtDialog title="历史版本" close={()=>showHistory(false)}>
      {!artHistory(value.actor).length && <p>暂无历史立绘</p>}
      <div className="cast-history">{artHistory(value.actor).map((art,i)=>
        <button key={i} disabled={art.meta?.status==='rejected'||!!art.meta?.reveal} onClick={()=>{
          preview(art);write(art.meta?.sourcePrompt??artPrompt(value.actor));showHistory(false);
        }}><PreviewImage image={art} name={source.name} portrait/>预览版本 {i+1}</button>)}</div>
    </ArtDialog>}
    {(zoom||compare) && <ArtDialog title={compare?.actor.name??source.name} close={()=>{enlarge(false);inspect(undefined);}}>
      {(compare?compare.actor.basePortrait:image)?<img className="cast-zoom" alt="立绘大图"
        src={getAssetDisplayDataUrl((compare?compare.actor.basePortrait:image)!)}/>:<p>尚无立绘</p>}
    </ArtDialog>}
  </>;
}
