import React, { useState } from 'react';
import type { SceneEvidenceRef } from '@shared/schema';
import type { VisualFactInput } from '@shared/background-presentation';
import { AdvancedDetails } from '../ui';

export function BackgroundRevealReview({ refs, saved, pending, onReview }: {
  refs: SceneEvidenceRef[];
  saved: boolean;
  pending: boolean;
  onReview: (facts: VisualFactInput[], pending: boolean) => boolean;
}) {
  const [checked, setChecked] = useState<number[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const save = (defer: boolean) => {
    const facts = defer ? [] : checked.map(index => ({
      description: refs[index].quote.slice(0, 400),
      evidenceParagraphIds: [refs[index].paragraphId],
      evidenceRefs: refs[index].quote.length <= 400 ? [refs[index]] : undefined
    }));
    if (onReview(facts, defer)) setMessage(defer ? '已暂缓展示此图。' : '揭露依据已保存。');
  };

  return <AdvancedDetails summary="背景画面揭露审核">
    <p className="muted">{pending ? '此图已暂缓展示。' : saved ? '此图已有人工核对的揭露依据。' : '默认等场景全部证据揭露。'}</p>
    <p>对照上方实际图片，选择支持画面中可辨认地点、布局和物件的原文。</p>
    {refs.map((ref, index) => <label key={`${ref.paragraphId}:${index}`} className="reader-status-line checkbox-line">
      <input type="checkbox" checked={checked.includes(index)} onChange={event => {
        setChecked(current => event.target.checked ? [...current, index] : current.filter(item => item !== index));
        setConfirmed(false);
      }} />
      <span>第 {Number(ref.paragraphId.slice(2)) + 1} 段　{ref.quote}</span>
    </label>)}
    <label className="reader-status-line checkbox-line">
      <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      所选原文已经覆盖图中所有可辨认的剧情细节
    </label>
    <div className="portrait-actions">
      <button className="btn btn-accent" disabled={!confirmed || !checked.length || checked.length > 64}
        onClick={() => save(false)}>保存揭露依据</button>
      <button className="btn" onClick={() => save(true)}>暂缓展示此图</button>
    </div>
    {message && <p role="status">{message}</p>}
  </AdvancedDetails>;
}
