import React, { useState } from 'react';
import type { Project } from '@shared/schema';
import { ANALYSIS_RANGE_MAX_PARAGRAPHS, validateReadingWindow } from '@shared/reading-flow';
import { activeWorld } from '@shared/worldbible';

export function ProjectTools({ project, onAnalyze, onOpenWorld, disabled, processingImages }: {
  project: Project;
  onAnalyze: (start: number, end: number) => void;
  onOpenWorld: () => void;
  disabled: boolean;
  processingImages: boolean;
}) {
  const { paragraphs, chapters } = project.novel;
  const [start, setStart] = useState(project.readingProgress.paragraphIdx + 1);
  const [end, setEnd] = useState(Math.min(paragraphs.length, start + 49));
  const world = activeWorld(project);
  let problem = '';
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end > paragraphs.length)
    problem = '请选择第 1 至 ' + paragraphs.length + ' 段中的有效范围。';
  else {
    try { validateReadingWindow(project, start - 1, end, ANALYSIS_RANGE_MAX_PARAGRAPHS); }
    catch (error) { problem = (error as Error).message; }
  }
  const history = project.storyState?.windows ?? [];
  return <details className="project-tools">
    <summary>更多操作<span>{world ? '人物与地点已索引 · ' + world.scannedParagraphs + ' 段' :
      project.worldBible?.enabled === false ? '全书设定库已停用' : '全书设定库、指定范围分析与历史'}</span></summary>
    <div className="tool-buttons">
      <button className="btn" onClick={onOpenWorld}>全书设定库</button>
    </div>
    <p className="muted">全书准备时在本机整理人物和地点。进入设定库可核对人物身份、地点关联和原文证据。</p>
    <details>
      <summary>指定范围分析</summary>
      <div className="range-tools">
        {chapters.length > 0 && <label className="form-item">按章节填入
          <select value="" onChange={e => {
            const chapter = chapters.find(c => c.id === e.target.value);
            if (chapter) { setStart(chapter.paragraphStartIdx + 1); setEnd(chapter.paragraphEndIdx); }
          }}>
            <option value="">选择章节</option>
            {chapters.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </label>}
        <label className="form-item">起始段落<input type="number" min={1} max={paragraphs.length}
          value={start || ''} onChange={e => setStart(Number(e.target.value))}/></label>
        <label className="form-item">结束段落（含）<input type="number" min={1} max={paragraphs.length}
          value={end || ''} onChange={e => setEnd(Number(e.target.value))}/></label>
        <button className="btn btn-accent" disabled={!!problem || disabled || processingImages}
          onClick={() => {
            if (window.confirm('重新分析第 ' + start + ' 至 ' + end + ' 段？会调用文本模型，完成后需重新确认阅读计划。'))
              onAnalyze(start - 1, end);
          }}>开始分析</button>
      </div>
      <p className="muted">{problem || (processingImages ? '画面正在生成，请等本轮结束或暂停自动作画后再分析。' :
        '单次最多 200 段、24,000 字。全书计划按相交的分析窗口重新核对。')}</p>
      {!problem && <details><summary>预览所选原文</summary>
        <div className="novel-preview">{paragraphs.slice(start - 1, end).map(p => <p key={p.id}>{p.text}</p>)}</div>
      </details>}
    </details>
    <details><summary>分析历史</summary>
      {!history.length && !project.analysisHistory.length && <p className="muted">暂无分析记录</p>}
      {history.slice().reverse().map(w => <p key={w.start + '-' + w.end}>第 {w.start + 1}–{w.end} 段 · {w.reports.length} 项处理记录</p>)}
      {project.analysisHistory.slice().reverse().map((h, i) => <p key={i}>
        {new Date(h.timestamp).toLocaleString()} · 第 {h.chunkStartIdx + 1}–{h.chunkEndIdx} 段 · {h.success ? '完成' : h.errorMessage || '未完成'}
      </p>)}
    </details>
  </details>;
}
