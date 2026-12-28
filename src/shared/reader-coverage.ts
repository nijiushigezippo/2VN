import type { Project } from './schema';
import { renpySourceReadingEnds } from './reading-pages';
import { resolveVisualPresentation } from './visual-shot-resolver';
import { withTimelineScan } from './presentation-scene';

export type PageGap={start:number;end:number;pages:number;reason:string};
export type ReaderCoverage={total:number;covered:number;excluded:number;missing:number;gaps:PageGap[]};

// Use the same immutable source cuts, reveal cursor, held image and CG
// precedence as LiveAssets. Yield between slices so closing the inspector
// immediately cancels the rest of a long scan.
export function* readerCoverage(book:Project, budgetMs=12):Generator<number,ReaderCoverage> {
  const stats:ReaderCoverage={total:0,covered:0,excluded:0,missing:0,gaps:[]};
  const chapters=new Set(book.novel.chapters.map(c=>c.paragraphStartIdx));
  let gap:PageGap|undefined;
  function close() {
    if(gap && gap.pages>=8) stats.gaps.push(gap);
    gap=undefined;
  }
  function* pages() {
    for(const [index,p] of book.novel.paragraphs.entries()) {
      if(chapters.has(index)) close();
      let from=0;
      for(const end of renpySourceReadingEnds(p.text)) {
        if(p.text.slice(from,end).trim()) yield {index,at:p.start+from};
        from=end;
      }
    }
  }
  const source=pages();
  let item=source.next();
  while(!item.done) {
    const until=performance.now()+budgetMs;
    withTimelineScan(book,()=>{
      do {
        if(item.done) break;
        const {index,at}=item.value;
        const {background,cg,trace}=resolveVisualPresentation(book,index,at);
        const exempt=background.intentionalBlank || cg.length>0 || trace.action==='neutral' && trace.shotId!==null && !trace.shotId.startsWith('legacy-report-');
        stats.total++;
        if(exempt || background.candidates.length) {
          if(exempt) stats.excluded++; else stats.covered++;
          close();
        } else {
          stats.missing++;
          gap ??= {start:index,end:index+1,pages:0,reason:background.diagnostic || background.fallbackLabel || '待核对'};
          gap.end=index+1;
          gap.pages++;
        }
        item=source.next();
      } while(performance.now()<until);
    });
    yield stats.total;
  }
  close();
  return stats;
}
