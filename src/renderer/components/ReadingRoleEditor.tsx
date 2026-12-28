import React,{useEffect,useMemo,useRef,useState} from 'react';
import { ReadingRoleSchema,type Character,type Project } from '@shared/schema';
import type { EditActor } from './Series';
import { photoSource,removeBackground,composePhoto } from './role-photo';

export function ReadingRoleEditor({book,actor,edit,disabled}:{book:Project;actor:Character;edit?:EditActor;disabled:boolean}) {
  const saved=actor.readingRole;
  useEffect(()=>{
    setName(saved?.name ?? '');setPhoto(saved?.photo?.dataUrl);
    setSpeech(saved?.speech ?? true);setNarration(saved?.narration ?? true);
    setCarry(saved?.carry ?? false);setInput(undefined);setSource(undefined);
  },[saved?.name,saved?.photo?.dataUrl,saved?.carry,saved?.narration,saved?.speech]);
  const [name,setName]=useState(saved?.name ?? '');
  const [speech,setSpeech]=useState(saved?.speech ?? true);
  const [narration,setNarration]=useState(saved?.narration ?? true);
  const [carry,setCarry]=useState(saved?.carry ?? false);
  const [photo,setPhoto]=useState(saved?.photo?.dataUrl);
  const [input,setInput]=useState<HTMLCanvasElement>();
  const [source,setSource]=useState<HTMLCanvasElement>();
  const [pose,setPose]=useState([1,0,0]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const task=useRef(0);
  useEffect(()=>()=>{task.current++;},[]);
  const preview=useMemo(()=>input ? composePhoto(input,pose[0],pose[1],pose[2]) : photo,[input,photo,pose]);
  const locked=busy || disabled || !edit;
  async function pick() {
    const id=++task.current;
    setBusy(true);setMessage('');
    try {
      const result=await window.inkscene.pickImage();
      if (!result.ok) throw Error(result.error);
      if (!result.data || task.current!==id) return;
      const raw=await photoSource(result.data.dataUrl);
      if (task.current!==id) return;
      setSource(raw);setInput(raw);setPose([1,0,0]);
      const cut=await removeBackground(raw);
      if (id===task.current) {setInput(cut);setMessage('已在本机去除背景，请预览后应用。');}
    } catch (e) {
      if (id===task.current) setMessage('未完成自动抠图。可使用透明 PNG。'+(e instanceof Error ? e.message : ''));
    } finally { if (id===task.current) setBusy(false); }
  }
  function apply(reset=false) {
    const parsed=ReadingRoleSchema.safeParse({name,speech,narration,carry,photo:preview ? {dataUrl:preview} : undefined});
    if (!reset && !parsed.success) return setMessage('显示名限 24 字，可使用文字、数字、空格、间隔号、短横线或下划线。');
    if (!reset && name.trim() && book.characters.some(other=>other.id!==actor.id &&
      [other.name,other.readingRole?.name,...other.aliases].includes(name.trim()))) return setMessage('这个名字已被其他角色使用。');
    const role=reset || !parsed.success || (!name.trim() && !preview) ? undefined : parsed.data;
    if (edit?.(current=>{
      if (current.id!==book.id || !current.characters.includes(actor)) throw Error('角色已更新，请重新打开编辑。');
      return {...current,characters:current.characters.map(c=>c===actor ? {...c,readingRole:role} : c)};
    })) {
      if (!role) {setName('');setSpeech(true);setNarration(true);setCarry(false);setPhoto(undefined);setSource(undefined);setInput(undefined);}
      setMessage(role?'已应用到阅读窗口，请保存作品。':'已恢复原角色，请保存作品。');
    }
  }
  return <details className="reading-edit-details role-edit">
    <summary>角色扮演{saved ? ' · '+(saved.name || '个人形象') : ''}</summary>
    <p>照片在本机处理，应用后的形象会随作品保存。只有在特写编辑中单独授权后，照片才会随该次请求发送到火山方舟。</p>
    <fieldset disabled={locked}>
      <label>阅读显示名<input maxLength={24} placeholder={actor.name} value={name} onChange={e=>setName(e.target.value)}/></label>
      <div className="series-line">
        <label><input type="checkbox" checked={speech} onChange={e=>setSpeech(e.target.checked)}/> 对白和姓名栏</label>
        <label><input type="checkbox" checked={narration} onChange={e=>setNarration(e.target.checked)}/> 旁白</label>
      </div>
      <div className="series-line">
        {preview && <img alt="个人形象预览" src={preview}/>}
        <div>
          <button className="btn" onClick={pick}>{busy?'正在本地抠图…':'上传个人照片'}</button>
          {source && <button className="link-button" onClick={()=>setInput(source)}>使用原图</button>}
          {preview && <button className="link-button" onClick={()=>{setInput(undefined);setPhoto(undefined);setSource(undefined);}}>移除照片</button>}
        </div>
      </div>
      {input && ['缩放','左右','上下'].map((label,i)=><label key={i}>{label}
        <input type="range" min={i?-40:.5} max={i?40:2.5} step={i?1:.05} value={pose[i]}
          onChange={e=>setPose(pose.map((v,j)=>i===j?Number(e.target.value):v))}/></label>)}
      {book.series && <label><input type="checkbox" checked={carry} onChange={e=>setCarry(e.target.checked)}/> 允许续集继承此形象和显示名</label>}
      <div className="series-line"><button className="btn btn-accent" onClick={()=>apply()}>应用到阅读</button>
        {saved && <button className="btn" onClick={()=>apply(true)}>恢复原角色</button>}</div>
    </fieldset>
    {busy && <button className="link-button" onClick={()=>{task.current++;setBusy(false);setMessage('已停止采用本次处理结果。');}}>取消</button>}
    {message && <small role="status">{message}</small>}
  </details>;
}
