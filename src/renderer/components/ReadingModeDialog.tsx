import { seriesGroups } from './Series';
import { sequelSourceProblem } from '@shared/shelf-series';
import type { RecentProject } from '@shared/bookshelf';
import type { Series } from '@shared/schema';
import React, { useMemo, useState } from 'react';
import type { Project, ReadingMode } from '@shared/schema';
import { modeNames } from '@shared/reading-mode';
import { bookLimits, continuousFullArt, getReadingAssetQueue, getReadingWindow, useProgressiveReading } from '@shared/reading-flow';
import { RadioCards } from '../arc/radio-cards';
import { ArtDialog } from './ArtCard';

const modes = ['instant', 'continuous', 'production'] as const;
const descriptions = {
  instant: ['先准备开头，随阅读进度分析后文并作画。', '适合试读'],
  continuous: ['边读边分析全文，优先准备当前画面，再补齐后文。', '长篇推荐'],
  production: ['先理解全文，再分批准备素材，确认数量后作画。', '适合整书制作']
};
const preference = 'inkscene.preferredReadingMode';

export function ReadingModeDialog({ references, books=[], sourceId:selected, seriesTitle:title, onSeriesChange, book, importing, close, choose, configured, images, large, unified }: {
  sourceId:string; seriesTitle:string; onSeriesChange(sourceId:string, title:string):void;
  references?:boolean; books?:RecentProject[]; book: Project; importing: boolean; close(): void; choose(mode: ReadingMode, automatic: boolean, fullImages?: boolean, series?:Series): void;
  configured: boolean; images: boolean; large: boolean; unified?:boolean;
}) {
  const groups = seriesGroups(books);
  const stale = selected && selected !== 'new' && !groups.some(group => group.at(-1)?.id === selected);
  const problem = selected && selected !== 'new' ? sequelSourceProblem(books, books.find(b=>b.id===selected)) : '';
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  async function submit(mode:ReadingMode, auto:boolean, full=false) {
    if (loading) return;
    if (!importing || !selected) return choose(mode,auto,full);
    if (selected==='new') {
      if (!title.trim()) return setError('请填写系列名称。');
      return choose(mode,auto,full,{id:crypto.randomUUID(),volume:1,title:title.trim(),cast:[]});
    }
    if (problem || stale) return setError(problem || '请重新选择系列。');
    setLoading(true);
    try {
      const result=await window.inkscene.seriesSource(selected);
      if (!result.ok) return setError(result.error);
      choose(mode,auto,full,result.data);
    } catch { setError('读取前卷失败，请重新打开前卷并保存。'); }
    finally { setLoading(false); }
  }
  const saved = modes.find(key => key === localStorage.getItem(preference));
  const [mode, setMode] = useState<typeof modes[number]>(!importing && book.readingMode !== 'text'
    ? book.readingMode ?? 'instant' : saved ?? 'continuous');
  const [remember, setRemember] = useState(!!saved);
  const [auto, setAuto] = useState(false);
  const [fullImages, setFullImages] = useState(importing || book.readingMode !== 'continuous' || continuousFullArt(book));
  const continuous = mode === 'continuous';
  const sameMode = !importing && mode === (book.readingMode ?? 'instant');
  const adjusting = sameMode && continuous;
  const preview = useMemo(() => {
    if (!continuous || !fullImages || book.readingPlan.status !== 'approved') return null;
    try {
      return getReadingAssetQueue({ ...book, readingMode: 'continuous', continuousArt: 'all' },undefined,undefined,references).length;
    } catch { return null; }
  }, [book, continuous, fullImages,references]);
  const batches = useMemo(() => {
    if(unified && !book.storyState?.bookPreparation) return null;
    if (book.storyState?.bookPreparation) return book.storyState.bookPreparation.totalWindows;
    const pace = useProgressiveReading(book) ? large ? 'large' : 'balanced' : undefined;
    let start = 0, count = 0;
    while (start < book.novel.paragraphs.length) {
      const next = getReadingWindow(book, start, bookLimits(start, pace)).endIdx;
      if (next <= start) break;
      start = next;
      count++;
    }
    return count;
  }, [book, large, unified]);
  const production = mode === 'production';
  return <ArtDialog title={importing ? '选择阅读模式' : '切换阅读模式'} locked={loading} close={()=>{if (!loading) close();}}>
    <div className="mode-picker">
      <p className="mode-book">{book.name}　·　{book.novel.fullText.length.toLocaleString()} 字　·　{book.novel.chapters.length} 章　·　{batches===null ? '全文编排，分批制作' : '预计 '+batches+' 批'}</p>
      {unified && <p className="reading-source-line">文本模型会通读原文并复核转场，超长作品按容量分卷。即读模式优先准备开头。</p>}
      {importing && <div className="series-line"><label>作品归属　<select disabled={loading} value={selected}
        onChange={e=>{onSeriesChange(e.target.value,'');setError('');}}>
        <option value="">独立作品</option><option value="new">新建系列</option>
        {stale && <option disabled value={selected}>前卷已变化，请重新选择</option>}
        {groups.map(list=>{
          const last=list[list.length-1];
          const issue=sequelSourceProblem(list,last);
          return <option key={last.id} value={last.id} disabled={!!issue}>{last.series!.title} · {issue || '继承《'+last.title+'》'}</option>;
        })}
      </select></label>
      {selected==='new' && <input aria-label="系列名称" placeholder="输入系列名称" maxLength={80} value={title} onChange={e=>onSeriesChange('new',e.target.value)}/>}
      {selected && selected!=='new' && <small>{loading?'正在读取前卷…':'从已保存的前卷继承可用造型。同名待核的角色可在作品编辑中确认。'}</small>}
      {(error || problem) && <span role="alert">{error || problem}</span>}</div>}
      <RadioCards className="mode-choices" aria-label="阅读模式" value={mode}
        options={modes.map(key => ({ value:key, label:modeNames[key], description:descriptions[key][0], meta:descriptions[key][1] }))}
        onValueChange={value => { setMode(value as typeof mode); setAuto(false); }} />
      {references && <p className="form-hint">已开启特写参考，会向火山方舟发送已确认的立绘和背景，可能增加出镜主角的立绘费用。</p>}
      {mode === 'instant' && <div className="mode-line">确认阅读计划后才会自动作画，准备期间可先读原文。</div>}
      {continuous && <label className="mode-line"><input type="checkbox" checked={fullImages}
        onChange={event => setFullImages(event.target.checked)}/> 后台持续生成全书合格画面</label>}
      {production && <label className="mode-line"><input type="checkbox" disabled={!images} checked={auto}
        onChange={e => setAuto(e.target.checked)}/> 本次全文分析完成后自动生成所有合格画面，不再等待审核</label>}
      <p className="reading-notice">{!adjusting && (!configured ? '请先配置文本模型，或选择仅导入原文。' :
        '确认后会向已配置的文本模型发送正文，可能产生费用。')}
        {continuous && (fullImages ? <>
          {preview !== null && <strong> 当前已确认范围有 {preview} 项待准备。</strong>}
          {book.readingPlan.status !== 'approved' && ' 确认阅读计划后，'}
          即使停止翻页，也会持续调用图片服务，可能产生较高费用。可随时暂停。
          {!images && ' 图片服务尚未配置，启用后才会作画。'}
        </> : ' 仅随阅读进度作画，不提前生成远处画面。')}
        {adjusting && ' 已暂停的任务保持暂停，已提交的请求可能计费。'}
        {production && (auto ? ' 将自动调用图片服务，图片数量尚未确定，可能产生较高费用。' :
          images ? ' 生图前会显示待生成数量。' : ' 图片服务尚未配置，暂时只准备提示词。')}
        {!importing && !adjusting && ' 保留原文、进度、已完成的分析和图片。切换会停止在途任务，已发送的请求可能计费。'}</p>
      {importing && <label className="mode-line"><input type="checkbox" checked={remember}
        onChange={e => setRemember(e.target.checked)}/> 下次默认选中此模式，仍需确认</label>}
      <div className="art-actions">
        {importing && <button className="link-button" style={{marginRight:'auto'}} disabled={loading} onClick={() => submit('text', false)}>仅导入原文，不启用 AI</button>}
        <button className="btn btn-ghost" disabled={loading} onClick={close}>取消</button>
        <button className="btn btn-accent" disabled={loading || (adjusting ? fullImages === continuousFullArt(book) : !configured || sameMode)}
          onClick={() => {
            if (importing) {
              if (remember) localStorage.setItem(preference, mode);
              else localStorage.removeItem(preference);
            }
            void submit(mode, production && auto && images, continuous && fullImages);
          }}>{importing ? '确认并开始' : adjusting ? fullImages ? '开启全书作画' : '改为随读作画' : '确认切换'}</button>
      </div>
    </div>
  </ArtDialog>;
}
