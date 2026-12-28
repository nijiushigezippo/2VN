import { useLayoutEffect, useRef, useState } from 'react';

// A measured row height keeps the scroll extent stable across resizes and tab changes.
export function useGalleryWindow(total: number, tab: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 24, top: 0, bottom: 0 });
  useLayoutEffect(() => {
    const grid = ref.current;
    const root = grid?.closest('main.content');
    if (!grid || !root || total <= 36) return;
    let frame = 0;
    const measure = () => {
      const first = grid.querySelector('article');
      if (!first) {
        setRange({start:0,end:24,top:0,bottom:0});
        return;
      }
      const css = getComputedStyle(grid);
      const columns = Math.max(1, css.gridTemplateColumns.split(' ').length);
      const height = first.getBoundingClientRect().height + parseFloat(css.rowGap);
      if (!height) return;
      const rows = Math.ceil(total / columns);
      const scroll = root.getBoundingClientRect().top - grid.getBoundingClientRect().top;
      const start = Math.min(rows - 1, Math.max(0, Math.floor(scroll / height) - 2));
      const end = Math.min(rows, Math.max(start + 2, Math.ceil((scroll + root.clientHeight) / height) + 2));
      setRange(prev => prev.start === start * columns && prev.end === end * columns &&
        prev.top === height * start && prev.bottom === (rows - end) * height ? prev :
        {start:start * columns, end:end * columns, top:height * start, bottom:(rows - end) * height});
    };
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(update);
    resize.observe(root);
    resize.observe(grid);
    root.addEventListener('scroll',update,{passive:true});
    measure();
    return () => { resize.disconnect(); root.removeEventListener('scroll',update); cancelAnimationFrame(frame); };
  },[total,tab]);
  return { ref, ...(total <= 36 ? {start:0,end:total,top:0,bottom:0} : range) };
}
