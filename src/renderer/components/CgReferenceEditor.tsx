import React, { useState } from 'react';
import type { Project, Scene, CgRole } from '@shared/schema';
import { castForShot, defaultRole, shotPeople } from '@shared/cg-cast';
import { cgPlan, cgReferencesChanged } from '@shared/cg-references';
import { PreviewImage, type ArtActions } from './ArtCard';

export function CgReferenceEditor({book,scene,actions,disabled,photos,setPhotos}:{
  book: Project; scene: Scene; actions: ArtActions; disabled: boolean;
  photos:string[]; setPhotos:(value:string[])=>void;
}) {
  const [open,setOpen]=useState(false);
  const enabled=actions.cgEnabled;
  const protectedMode=actions.editor?.protected;
  const changed=cgReferencesChanged(book,scene);
  const plan=cgPlan(book,scene,photos);
  const roles=castForShot(book,scene);
  const people=shotPeople(book,scene);
  const settings=scene.cgCastManual ? '手动选角' : scene.cgCast ? '导演选角' : '原文匹配';
  const apply=(patch:Parameters<NonNullable<ArtActions['updateShot']>>[1])=>{
    if (actions.updateShot?.(scene,patch)) setPhotos([]);
  };
  const save=(cgCast:CgRole[])=>apply({cgCast,cgCastManual:true});
  const edit=(id:string,fields:Partial<CgRole>)=>save(roles.map(r=>r.characterId===id?{...r,...fields}:r));
  const env=plan.refs.find(r=>r.stamp.kind==='background');
  return <section className="cg-references">
    <button type="button" className="cg-ref-title" aria-expanded={open} onClick={()=>{
      if (!open && protectedMode && !window.confirm('参考设置会显示候选角色、地点和参考图，可能涉及未读剧情。仅本次展开？')) return;
      if (open) setPhotos([]);
      setOpen(!open);
    }}>
      <strong>画面参考</strong>
      <span>{enabled ? changed ? '参考已更新' : plan.refs.length ? plan.refs.length+' 张参考图' : '仅文字' : '未开启'} {open?'▴':'▾'}</span>
    </button>
    {open && <>
      {!enabled && <p className="reading-source-line">可先保存选角。请在设置中选择火山方舟 · Seedream 5.0 Flash 并开启特写参考，其他模式仍使用文字。</p>}
      {scene.image && <p className="reading-source-line">当前图片 · {scene.image.meta?.cgReferences?.length
        ? '使用了 '+scene.image.meta.cgReferences.length+' 张参考图' : '没有参考图记录'}。下方为下次生成的设置。</p>}
      {changed && <p className="reading-source-line">参考或选角已变化，重新生成并采用后才会替换原图。</p>}
      <div className="cg-ref-row"><b>{settings} · {roles.length} 人</b>
        <button className="link-button" disabled={disabled} onClick={()=>apply({cgCast:undefined,cgCastManual:undefined,cgBackground:undefined})}>重新匹配原文</button></div>
      <p className="reading-source-line">优先参考主角，最多三人。动作和站位仅补充本镜头，修改会随作品保存。</p>
      {roles.map(role=>{
        const id=role.characterId;
        const actor=book.characters.find(c=>c.id===id)!;
        const choice=plan.actors.find(a=>a.role.characterId===id);
        const ref=choice?.number ? plan.refs[choice.number-1] : null;
        const name=people.find(p=>p.id===id)!.name;
        return <div className="cg-actor" key={id}>
          <div className="cg-ref-row">
            {ref && <PreviewImage image={ref.asset} portrait name={name} size={100}/>}
            <div className="cg-ref-label"><b>{name}</b><small>{!choice?'超过参考上限':choice.number?'图 '+choice.number:choice.reason}</small></div>
            <select aria-label={name+'重要性'} value={role.importance} disabled={disabled}
              onChange={e=>edit(id,{importance:e.target.value==='primary'?'primary':'supporting'})}>
              <option value="primary">主角</option><option value="supporting">配角</option>
            </select>
            <button type="button" disabled={disabled} className="link-button" onClick={()=>save(roles.filter(r=>r!==role))}>移除</button>
          </div>
          <div className="cg-ref-row">
            <input aria-label={name+'动作'} placeholder="动作与对象" maxLength={100} disabled={disabled} value={role.action} onChange={e=>edit(id,{action:e.target.value})}/>
            <input aria-label={name+'位置'} placeholder="相对位置" maxLength={60} disabled={disabled} value={role.position} onChange={e=>edit(id,{position:e.target.value})}/>
          </div>
          {enabled && choice && actor.readingRole?.photo && <label className="checkbox-inline">
            <input type="checkbox" disabled={disabled} checked={photos.includes(id)}
              onChange={e=>setPhotos(e.target.checked ? [...photos,id] : photos.filter(x=>x!==id))}/>
            仅这一次使用个人照片，上传前再次确认
          </label>}
        </div>;
      })}
      <div className="cg-ref-row">
        <select aria-label="添加出镜角色" value="" disabled={disabled || roles.length>=8}
          onChange={e=>{if(e.target.value)save([...roles,defaultRole(e.target.value)]);}}>
          <option value="">＋ 添加角色</option>
          {people.filter(c=>!roles.some(r=>r.characterId===c.id)).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button type="button" className="link-button" disabled={disabled} onClick={()=>save([])}>不参考人物</button>
      </div>
      <div className="cg-ref-row">
        {env && <PreviewImage image={env.asset} portrait={false} name="环境参考" size={120}/>}
        <span>背景</span>
        <select aria-label="参考背景" value={scene.cgBackground ?? ''} disabled={disabled}
          onChange={e=>apply({cgBackground:e.target.value || undefined})}>
          <option value="">自动 · {scene.cgBackground ? '按时间线' : plan.background?.location || '未匹配'}</option>
          <option value="off">不参考背景</option>
          {book.scenes.filter(s=>s.type==='background' && s.paragraphStartIdx<=scene.paragraphStartIdx)
            .map(s=><option key={s.id} value={s.id}>{s.location || s.id} · 第 {s.paragraphStartIdx+1} 段</option>)}
        </select>
      </div>
      {plan.background && !env && <p className="reading-source-line">该背景尚未确认、为导入图片或含后续剧情，本次不使用。</p>}
      <small>{enabled ? '参考图将发送至火山方舟，缺图时按现有参考和提示词生成。' : '当前不会发送参考图。'}</small>
    </>}
  </section>;
}
