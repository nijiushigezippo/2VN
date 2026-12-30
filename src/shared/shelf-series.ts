import type { BookSummary } from './bookshelf';

// Only shelf metadata belongs here. The preview, favorites and all commands still
// target a specific volume, never a synthetic book or the whole series.
interface Volume extends BookSummary {
  id: string;
  lastReadAt?: string;
  position?: { timestamp: string | null };
}

// Inheritance uses the saved volume number, independent of the library's display order.
export function sequelSourceProblem(books: readonly BookSummary[], source?: BookSummary) {
  const series = source?.series;
  if (!series) return '请重新选择系列。';
  const volumes = books.filter(book => book.series?.id === series.id);
  if (volumes.some(book => book.series!.volume > series.volume)) return '前卷已变化，请重新选择最新作品。';
  if (volumes.filter(book => book.series!.volume === series.volume).length > 1) {
    return '来源作品存在重复副本，请先将多余副本移出系列。';
  }
  return series.volume >= 9999 ? '系列作品已达上限。' : '';
}

function readingTime(book: Volume) {
  return Math.max(Date.parse(book.lastReadAt || '') || 0, Date.parse(book.position?.timestamp || '') || 0);
}

// Reading order belongs to this library. Imported books without an explicit
// place follow all ranked titles in the original inheritance order.
export function bySeriesOrder(a:BookSummary,b:BookSummary) {
  return (a.seriesRank ?? Infinity) - (b.seriesRank ?? Infinity) || (a.series?.volume ?? 0)-(b.series?.volume ?? 0);
}
export function orderedLibrary<T extends BookSummary>(books:T[]) {
  const ranks=new Map<T,number>();
  const groups=new Map<string,T[]>();
  for (const row of books) if (row.series) {
    const list=groups.get(row.series.id) ?? [];
    list.push(row);
    groups.set(row.series.id,list);
  }
  for(const list of groups.values())list.sort(bySeriesOrder).forEach((row,i)=>ranks.set(row,i+1));
  return books.map(row=>row.series ? {...row,seriesRank:ranks.get(row)} : row);
}

function representative<T extends Volume>(volumes: T[], preferred: string) {
  const choice = volumes.find(b => b.id === preferred);
  if (choice) return choice;
  let last: T | undefined;
  for (const book of volumes) {
    if (!book.progress && !book.started && !readingTime(book)) continue;
    // With older, undated bookmarks the shelf's existing order wins ties.
    if (!last || readingTime(book) > readingTime(last)) last = book;
  }
  return last ?? volumes.reduce((first,b) => bySeriesOrder(b,first)<0 ? b : first);
}

export function seriesShelf<T extends Volume>(books: T[], grouped: boolean, expandedId = '', preferred = '') {
  const groups = new Map<string,T[]>();
  for (const book of books) {
    if (!book.series) continue;
    const key = book.series.id;
    const list = groups.get(key);
    if (list) list.push(book);
    else groups.set(key,[book]);
  }
  const badges = new Map<string,number>();
  const expanded = groups.get(expandedId);
  if (grouped && expanded && expanded.length > 1) {
    const sorted = [...expanded].sort(bySeriesOrder);
    return { items: sorted, badges, scope: sorted[0].series };
  }
  if (!grouped) return { items: books, badges, scope: undefined };
  const items: T[] = [];
  for (const book of books) {
    const list = book.series && groups.get(book.series.id);
    if (!list || list.length < 2) items.push(book);
    else if (book === list[0]) {
      const current = representative(list,preferred);
      items.push(current);
      badges.set(current.id,list.length);
    }
  }
  return { items, badges, scope: undefined };
}

// Don't infer membership from names. Only shorten a title when its series
// has already been explicitly assigned and is displayed alongside it.
export function volumeTitle(book: BookSummary) {
  const name = book.series?.title;
  const title = book.title.trim();
  if (!name || !title.startsWith(name)) return book.title;
  const tail = title.slice(name.length);
  if (!/^[\s·:：—–-]/u.test(tail)) return book.title;
  return tail.replace(/^[\s·:：—–-]+/u,'') || book.title;
}
