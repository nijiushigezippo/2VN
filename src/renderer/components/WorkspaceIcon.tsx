import React from 'react';

const paths = {
  shelf: 'M3 3h4v18H3zM10 3h4v18h-4zM17 5l3-1 3 16-4 1z',
  folder: 'M3 5h7l2 3h9v11H3z',
  book: 'M12 6v15M3 4c4-1 7 0 9 2 2-2 5-3 9-2v14c-4-1-7 0-9 3-2-3-5-4-9-3z',
  pipeline: 'M3 3h6v6H3zM15 15h6v6h-6zM6 9v6a3 3 0 0 0 3 3h6M9 6h6a3 3 0 0 1 3 3v6',
  image: 'M3 4h18v16H3zM4 17l5-5 4 4 3-3 5 5M16 8h1',
  terminal: 'M3 4h18v16H3zM6 8l4 4-4 4M13 16h4',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 1v4m0 14v4M1 12h4m14 0h4M4 4l3 3m10 10 3 3M4 20l3-3M17 7l3-3',
  plus: 'M12 5v14M5 12h14',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  play: 'M8 4l12 8-12 8z',
  tools: 'M14 6l4 4m-2-6 4 4-9 9-6 2 2-6z',
  user: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0z',
  palette: 'M20 11a8 8 0 1 0-9 9h2a2 2 0 0 0 1-3c-1-1 0-2 2-2h2c1 0 2-2 2-4zM7 9h1m4-3h1m3 3h1M7 14h1'
};

export type WorkspaceIconName = keyof typeof paths;

export function WorkspaceIcon({ name }: { name: WorkspaceIconName }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="workspace-icon"
    fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
