import React, { useState } from 'react';
import type { Project } from '@shared/schema';
import { revealIndex, spoilerEnabled } from '@shared/spoiler-protection';
import { ArtDialog } from './ArtCard';

// The editor renders only the requested paragraph and its immediate context.
// There is deliberately no navigation, bookmark or generation callback here.
export function SourceExcerpt({book, index, close}: {book:Project; index:number; close:()=>void}) {
  const [revealed, setRevealed] = useState(false);
  const paragraphs = book.novel.paragraphs;
  const protection = spoilerEnabled(book) && !revealed ? revealIndex(book) : null;
  const start = Math.max(0, index - 1);
  const rows = paragraphs.slice(start,index + 2).map((p,i) => ({
    text:p.text, number:start+i+1, current:start+i===index,
    hidden:protection && !protection.contains(p.start,p.end)
  }));
  return <ArtDialog title={'原文依据 · 第 ' + (index+1) + ' 段'} close={close}>
    <div className="source-excerpt">
      {!paragraphs[index] ? <p>该段原文已不存在。</p> : rows.map(row =>
        <section key={row.number} aria-current={row.current || undefined}>
          <small>第 {row.number} 段</small>
          {row.hidden ? <span>未读内容已隐藏</span> : <p>{row.text}</p>}
        </section>)}
      <footer>
        <small>仅供核对，不改变阅读进度</small>
        {rows.some(row=>row.hidden) && <button className="btn" onClick={()=>setRevealed(true)}>本次显示未读内容</button>}
      </footer>
    </div>
  </ArtDialog>;
}
