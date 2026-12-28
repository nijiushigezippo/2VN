import React, { useState } from 'react';
import { cameraFor, cameraView } from '@shared/cinematic';
import type { Camera, Scene } from '@shared/schema';

type Props = {
  scene: Scene;
  disabled: boolean;
  save(id: string, url: string, camera?: Camera): boolean;
};

const bound = (n: number) => Math.max(0, Math.min(1, n));
const pct = (n: number) => (100 * n) + '%';
const labels = { auto: '自动避让', left: '左侧', right: '右侧', top: '上方', bottom: '下方' };

export function CameraEditor({ scene, disabled, save }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Camera>();
  const [ratio, setRatio] = useState(16 / 9);
  const [message, setMessage] = useState('');
  const source = scene.image!.dataUrl;
  const frame = draft ?? cameraFor(scene);
  const { x, y, w, h, side } = cameraView(frame, ratio);
  function adjust(patch: Partial<Camera>) {
    setMessage('');
    setDraft({ ...frame, ...patch });
  }
  function apply(camera?: Camera) {
    if (!save(scene.id, source, camera)) return setMessage('未能应用，请重新打开插画。');
    setDraft(undefined);
    setMessage(camera ? '已应用取景，原图保持不变。' : '已恢复默认取景。');
  }
  return <details className="cine-editor" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>电影化取景 · {scene.image?.camera ? '自定义' : '自动'}</summary>
    {open && <>
      <div className="cine-panes">
        <div>
          <p>在原图上点选焦点</p>
          <div className="cine-source">
            <img src={source} alt="原图焦点" draggable={false} onLoad={e => {
              const img = e.currentTarget;
              setRatio(img.naturalWidth / img.naturalHeight);
            }} onClick={e => {
              const r = e.currentTarget.getBoundingClientRect();
              adjust({ focusX: bound((e.clientX - r.left) / r.width), focusY: bound((e.clientY - r.top) / r.height), text: 'auto' });
            }}/>
            <i style={{ left: pct(frame.focusX), top: pct(frame.focusY) }}/>
          </div>
        </div>
        <div>
          <p>阅读预览 · 正文在{labels[side]}</p>
          <div className={'cine-preview cine-' + side}>
            <img src={source} alt="取景预览" style={{ left:pct(x), top:pct(y), width:pct(w), height:pct(h) }}/>
            <span>{scene.evidenceRefs[0]?.quote || '正文显示位置'}</span>
          </div>
        </div>
      </div>
      <div className="cine-inputs">
        {(['focusX','focusY','zoom'] as const).map(field =>
          <label key={field}>{field === 'zoom' ? '倍率 ' + frame.zoom.toFixed(1) + '×' :
            (field === 'focusX' ? '横向 ' : '纵向 ') + Math.round(frame[field]*100) + '%'}
            <input type="range" min={field === 'zoom' ? 1 : 0} max={field === 'zoom' ? 5 : 1}
              step={field === 'zoom' ? .1 : .001} value={frame[field]} disabled={field === 'zoom' && frame.fit === 'contain'}
              onChange={e => adjust({ [field]: e.target.valueAsNumber, ...(field === 'zoom' ? {fit:'cover' as const} : {}) })}/>
          </label>)}
      </div>
      <div className="art-actions">
        <label>画面 <select value={frame.fit} onChange={e => adjust({fit:e.target.value as Camera['fit'], zoom:1})}>
          <option value="auto">自动适配</option><option value="cover">铺满画面</option><option value="contain">保留全图</option>
        </select></label>
        <label>正文 <select value={frame.text} onChange={e => adjust({text:e.target.value as Camera['text']})}>
          {Object.entries(labels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <button className="btn btn-ghost" disabled={disabled} onClick={() => apply()}>恢复默认取景</button>
        <button className="btn btn-primary" disabled={disabled || !draft} onClick={() => apply(frame)}>应用取景</button>
      </div>
      <div role="status">{message || (draft ? '取景尚未应用' : '仅调整阅读画面，不会重绘图片。')}</div>
    </>}
  </details>;
}
