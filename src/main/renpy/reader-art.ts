// Single-stroke icons in the same 24-unit grid as the desktop controls.
// Self-contained in the game directory, including on offline exports.
const marks = {
  library:'M15 5l-7 7 7 7',
  back:'M9 5l-7 7 7 7 M3 12h12q6 0 6 6v1',
  history:'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l4 2',
  list:'M4 6h.5 M9 6h11 M4 12h.5 M9 12h11 M4 18h.5 M9 18h11',
  skip:'M3 5l9 7-9 7z M12 5l9 7-9 7z',
  play:'M6 4l14 8-14 8z',
  pause:'M8 5v14 M16 5v14',
  save:'M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4z',
  type:'M3 18L9 5l6 13 M5 14h8 M21 18v-7q-6-3-6 4 0 6 6 1',
  more:'M5 12h.4 M12 12h.4 M19 12h.4',
  edit:'M4 15L16 3q1-1 2 0l3 3q1 1 0 2L9 20l-6 1z M14 5l5 5',
  full:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  exitfull:'M9 4v5H4 M15 4v5h5 M15 20v-5h5 M9 20v-5H4',
  min:'M5 12h14',
  max:'M5 5h14v14H5z',
  restore:'M5 8h11v11H5z M8 5h11v11',
  close:'M6 6l12 12 M6 18L18 6',
  picture:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2z M4 17l5-5 4 4 3-3 5 5 M16 9h.1',
  zoom:'M11 3a8 8 0 1 1-.01 0 M17 17l5 5 M7 11h8 M11 7v8',
  check:'M4 12l5 5L20 6',
  next:'M9 5l7 7-7 7',
  settings:'M3 8h4 M11 8h10 M3 16h10 M17 16h4 M7 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M13 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0'
};

export function readerIcons(): [string, Buffer][] {
  return Object.entries(marks).map(([key, d]) => [`ink_ui_${key}.svg`, Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="${d}" fill="none" stroke="#fcfaf4" stroke-width="${key === 'more' ? 3 : 1.7}" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  )]);
}

