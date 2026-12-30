import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Wordmark } from './Brand';
import { Bookmark, ChevronLeft, ChevronRight, Library, LockKeyhole, Play, RotateCcw, ScrollText } from 'lucide-react';
import type { Project } from '@shared/schema';
import type { SlotCatalog, SlotChoice, SlotPreview } from '@shared/live-reader-api';
import { summarizeBook } from '@shared/bookshelf';
import { storyArtwork } from './ShelfScenery';
import { liveReaderBridge } from '../live-reader';
import { Landscape } from './WidePoster';

export type StoryAction = { kind: 'start' | 'continue' } | { kind: 'load'; choice: SlotChoice };
const groups = ['全部', '手动', '快速', '自动'];
const group = (slot: string) => slot.startsWith('quick-') ? 2 : slot.startsWith('auto-') ? 3 : 1;
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
});

function Slots({ catalog, choose, refresh }: {
  catalog: SlotCatalog; choose(choice: SlotChoice): void; refresh(): void;
}) {
  const [tab, setTab] = useState(0);
  const [page, setPage] = useState(0);
  const [cards, setCards] = useState<SlotPreview[]>([]);
  const [error, setError] = useState(false);
  const items = useMemo(() => catalog.slots.filter(row => !tab || group(row.slot) === tab), [catalog, tab]);
  const rows = useMemo(() => items.slice(page * 6, page * 6 + 6), [page, items]);
  const count = Math.ceil(items.length / 6);
  useEffect(() => {
    if (!rows.length) return;
    let active = true;
    const timer = setTimeout(async () => {
      const result = await liveReaderBridge()?.storyPreviews?.(catalog.ticket, rows.map(row => row.slot)).catch(() => null);
      if (!active) return;
      if (result?.ok) setCards(result.data);
      else setError(true);
    }, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [catalog, rows]);
  function change(next: number, filter = tab) {
    setCards([]); setError(false); setTab(filter); setPage(next);
  }
  return <section className="story-slots" aria-label="读取存档">
    <div className="slot-tools">
      <h2>读取存档</h2>
      <div role="group" aria-label="存档类型">{groups.map((name, i) =>
        <button key={name} aria-pressed={i === tab} onClick={() => { if (tab !== i) change(0, i); }}>{name}</button>)}</div>
    </div>
    <div className="slot-grid">
      {!items.length && <p role="status">暂无{groups[tab]}存档</p>}
      {error ? <p role="alert">存档列表已变化，请刷新。</p> : rows.map(({slot, time}, index) => {
        const card = cards[index];
        const category = group(slot);
        const label = groups[category] + '存档 ' + (category === 1 ? slot : slot.split('-')[1]);
        return <button type="button" key={slot} className="slot-card" disabled={!card || card.invalid}
          onClick={() => choose({ticket: catalog.ticket, slot})}>
          <span className="slot-shot">
            {card?.preview ? <img src={card.preview} alt=""/> : card?.hidden ? <LockKeyhole size={24}/> : <Bookmark size={24}/>}
            <span>{label}</span>
          </span>
          <strong>{!card ? '读取中…' : card.invalid ? '存档不可用' :
            (card.chapter || (card.paragraph ? '第 ' + card.paragraph + ' 段' : card.hidden ? '预览已隐藏' : '旧版存档'))}
            {card?.percent != null && <em>{card.percent}%</em>}</strong>
          <small>{timeFormat.format(time)}</small>
        </button>;
      })}
    </div>
    <footer>
      <button onClick={refresh}>刷新存档</button>
      {count > 1 && <><button disabled={!page} onClick={() => change(page - 1)}>上一页</button>
        <span>{page + 1} / {count}</span>
        <button disabled={page + 1 >= count} onClick={() => change(page + 1)}>下一页</button></>}
    </footer>
  </section>;
}

export function StoryMenu({book, pinKey, paused, finish, backLabel}: {
  backLabel: string;
  book: Project; pinKey: string; paused: boolean; finish(action: StoryAction | null): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = useRef(false);
  const [busy, setBusy] = useState(false);
  const [browser, browse] = useState(false);
  const [attempt, retry] = useState(0);
  const [catalog, setCatalog] = useState<SlotCatalog | null>();
  const { title, chapter, progress, started } = summarizeBook(book);
  const art = useMemo(() => storyArtwork(book, pinKey), [book, pinKey]);
  const canContinue = !!(started || progress);
  const replay = !!book.readingProgress.finished;
  const total = catalog?.slots.length ?? 0;
  const primary = !canContinue || replay;
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.querySelector<HTMLButtonElement>(browser ? '.slot-tools [aria-pressed=true]' : '.story-options .suggested')?.focus();
  }, [browser]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      const api = liveReaderBridge();
      // Avoid cloning the gallery, image archives and AI analysis across IPC.
      const {id, instanceId, novel, readingProgress, readingMode, spoilerProtection} = book;
      const result = await api?.storySaves?.({id, instanceId, novel, readingProgress, readingMode, spoilerProtection}).catch(() => null);
      if (active) setCatalog(result?.ok ? result.data : api?.storySaves ? null : {ticket:'', slots:[]});
    }, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [book, attempt]);
  function refresh() {
    browse(false); setCatalog(undefined); retry(n => n + 1);
  }
  function select(action: StoryAction | null) {
    if (chosen.current) return;
    chosen.current = true;
    if (!action) return finish(null);
    setBusy(true);
    if (paused || matchMedia('(prefers-reduced-motion: reduce)').matches) finish(action);
    else setTimeout(() => finish(action), 210);
  }
  const back = () => { if (!busy) browser ? browse(false) : select(null); };
  return <dialog ref={dialog} aria-label={'故事主菜单 · ' + title} aria-busy={busy}
    className={'story-menu' + (paused ? ' still' : '') + (busy ? ' departing' : '') + (browser ? ' browsing' : '')}
    onCancel={e => { e.preventDefault(); back(); }}>
    <Landscape title={title} url={art}/>
    <header className="story-bar">
      <button disabled={busy} onClick={back}><ChevronLeft size={18}/>{browser ? '返回故事' : backLabel}</button>
      {browser && <span>{title}</span>}
    </header>
    {browser && catalog ? <Slots catalog={catalog} refresh={refresh} choose={choice => select({ kind: 'load', choice })}/> :
    <div className="story-layout">
      <section className="story-heading">
        <div className="story-eyebrow"><span/><Wordmark/>To Visual Novel</div>
        <h1>{title}</h1>
        <p>{chapter || (canContinue ? '第 ' + (book.readingProgress.paragraphIdx + 1) + ' 段' : '尚未开始')}</p>
        {canContinue && <div className="story-meter"><progress max={100} value={progress}/>{progress}%</div>}
      </section>
      <div className="story-options" role="group" aria-label="阅读方式">
        <button className={primary ? 'suggested' : ''} onClick={() => select({kind:'start'})}>
          {canContinue ? <RotateCcw/> : <ScrollText/>}<span>{replay ? '重新体验' : '从头开始'}
            <small>{canContinue ? '回到开篇，保留存档和已解锁内容' : '从第一页开始阅读'}</small></span><ChevronRight/>
        </button>
        <button className={!primary ? 'suggested' : ''} disabled={!canContinue} onClick={() => select({kind:'continue'})}>
          <Play fill="currentColor"/><span>继续阅读<small>{canContinue ?
            '上次读到第 ' + (book.readingProgress.paragraphIdx + 1) + ' 段 · ' + progress + '%' : '尚无阅读记录'}</small></span><ChevronRight/>
        </button>
        <button disabled={!total && catalog !== null} onClick={() => catalog === null ? refresh() : browse(true)}>
          <Library/><span>读取存档<small>{catalog === undefined ? '正在查找存档…' : catalog === null ? '查找失败，点击重试' :
            total ? total + ' 份存档 · ' + timeFormat.format(catalog.slots[0].time) : '暂无存档'}</small></span><ChevronRight/>
        </button>
      </div>
    </div>}
  </dialog>;
}
