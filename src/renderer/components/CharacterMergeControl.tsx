import React, { useState } from 'react';
import type { Character } from '@shared/schema';
import type { MergeChoice } from '@shared/character-identity';
import { characterPortraitDescription } from '@shared/reading-quality';
import { ArtDialog } from './ArtCard';

export function CharacterMergeControl({ characters, disabled, onMerge }: {
  characters: Character[];
  disabled: boolean;
  onMerge: (choice: MergeChoice) => Promise<boolean>;
}) {
  const [merging, setMerging] = useState(false);
  const locked = React.useRef(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [designId, setDesign] = useState('');
  const [prompt, setPrompt] = useState('');
  const [portraitId, setPortrait] = useState('');
  const selected = characters.filter(c => ids.includes(c.id));
  if (characters.length < 2) return null;
  function design(c?: Character) {
    setDesign(c?.id ?? '');
    setPrompt(c ? c.artDraft ?? characterPortraitDescription(c.visualDesign) : '');
  }
  function toggle(c: Character) {
    const next = ids.includes(c.id) ? selected.filter(item => item !== c) : [...selected, c];
    setIds(next.map(item => item.id));
    if (!name || selected.some(item => item.name === name) && !next.some(item => item.name === name)) setName(next[0]?.name ?? '');
    if (!next.some(item => item.id === designId)) design(next[0]);
    if (!next.some(item => item.id === portraitId)) setPortrait(next.find(item => item.basePortrait)?.id ?? '');
  }
  const photos = selected.filter(c => c.basePortrait);
  const close = () => { if (locked.current) return; setError(''); setOpen(false); setIds([]); setName(''); design(); setPortrait(''); };
  return <>
    <button type="button" className="btn btn-ghost" disabled={disabled} onClick={() => setOpen(true)}>合并重复角色</button>
    {open && <ArtDialog title="合并重复角色" close={close} locked={merging}>
      {merging && <div className="merge-progress" role="status"><span className="spinner"/>合并中，正在更新全书角色引用…</div>}
      <fieldset className="merge-fields" disabled={merging} aria-busy={merging}>
      <p>选择同一人物的两条或更多记录。合并后原称呼保留为别名，其他图片进入历史版本。此操作无法拆分，建议先保存项目副本。</p>
      <div className="merge-list">{characters.map((c, i) =>
        <label key={c.id}><input type="checkbox" checked={ids.includes(c.id)} disabled={disabled} onChange={() => toggle(c)}/>
          {i + 1}. {c.name} {c.aliases.length > 0 && '（' + c.aliases.join('、') + '）'}</label>)}</div>
      {selected.length >= 2 && <>
        <div className="art-actions">{selected.map(c => <button key={c.id} className="btn btn-ghost btn-mini"
          onClick={() => setName(c.name)}>{c.name}</button>)}</div>
        <label className="reading-edit-item">保留角色名称（可自定义）
          <input value={name} maxLength={100} onChange={e => setName(e.target.value)}/></label>
        <label className="reading-edit-item">使用哪份角色设计
          <select value={designId} onChange={e => design(selected.find(c => c.id === e.target.value))}>
            {selected.map(c => <option key={c.id} value={c.id}>{characters.indexOf(c) + 1}. {c.name}</option>)}
          </select></label>
        <label className="reading-edit-item">立绘提示词（可修改）
          <textarea rows={3} value={prompt} onChange={e => setPrompt(e.target.value)}/></label>
        <p>保留立绘 · {photos.length ? '与设计分开选择' : '暂无立绘'}</p>
        <div className="art-versions">{photos.map(c => <label key={c.id} className="merge-photo">
          <img loading="lazy" alt={c.name} src={c.basePortrait!.dataUrl}/>
          <input type="radio" name="merge-image" checked={portraitId === c.id} onChange={() => setPortrait(c.id)}/>
          {characters.indexOf(c) + 1}. {c.name}
          <details><summary>生成时的提示词</summary>{c.basePortrait?.meta?.prompt || '未记录'}</details>
        </label>)}</div>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="art-actions"><span>已选择 {selected.length} 位</span>
        <button className="btn btn-accent" disabled={disabled || selected.length < 2 || !name.trim() ||
          !selected.some(c => c.id === designId) || (photos.length > 0 && !photos.some(c => c.id === portraitId))}
          onClick={async () => {
            if (locked.current || !window.confirm('将所选记录合并为「' + name.trim() + '」并更新全书引用？')) return;
            locked.current = true;
            setMerging(true);
            setError('');
            let success = false;
            try {
              success = await onMerge({ ids, name, designId, prompt, portraitId: portraitId || undefined });
            } catch (err) { setError(err instanceof Error ? err.message : '合并失败。'); }
            finally { locked.current = false; setMerging(false); }
            if (success) close();
          }}>{merging ? '合并中…' : '确认合并角色'}</button></div>
      </fieldset>
    </ArtDialog>}
  </>;
}
