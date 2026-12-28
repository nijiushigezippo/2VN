import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const RENPY_PRIMARY_FONT = 'SourceHanSansLite.ttf';
const SERIF_FONT = 'NotoSerifSC-VF.ttf';
const SERIF_LICENSE = 'NotoSerifSC-OFL.txt';
const FALLBACK_FONT = 'NotoSansCJKsc-Regular.otf';
const FALLBACK_LICENSE = 'NotoSansCJK-OFL.txt';
const FALLBACK_SCRIPT = 'inkscene_font_fallback.rpy';
const MAX_UNICODE = 0x10ffff;

/** Unicode cmap coverage of an individual TTF or OTF face. Glyph zero is missing. */
function unicodeCoverage(font: Buffer): Set<number> {
  const tableCount = font.readUInt16BE(4);
  let cmap: Buffer | undefined;
  for (let i = 0; i < tableCount; i++) {
    const record = 12 + i * 16;
    if (font.toString('ascii', record, record + 4) !== 'cmap') continue;
    const start = font.readUInt32BE(record + 8);
    const end = start + font.readUInt32BE(record + 12);
    if (end > font.length) throw new Error('Invalid font cmap length');
    cmap = font.subarray(start, end);
    break;
  }
  if (!cmap) throw new Error('Missing font cmap');

  const offsets = new Set<number>();
  const encodingCount = cmap.readUInt16BE(2);
  for (let i = 0; i < encodingCount; i++) {
    const record = 4 + i * 8;
    const platform = cmap.readUInt16BE(record);
    const encoding = cmap.readUInt16BE(record + 2);
    if (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) {
      offsets.add(cmap.readUInt32BE(record + 4));
    }
  }

  const result = new Set<number>();
  for (const offset of offsets) {
    const format = cmap.readUInt16BE(offset);
    if (format !== 4 && format !== 12) continue;
    const length = format === 4 ? cmap.readUInt16BE(offset + 2) : cmap.readUInt32BE(offset + 4);
    if (offset + length > cmap.length) throw new Error('Invalid Unicode cmap subtable length');
    const table = cmap.subarray(offset, offset + length);
    if (format === 12) {
      const count = table.readUInt32BE(12);
      for (let i = 0; i < count; i++) {
        const group = 16 + i * 12;
        const start = table.readUInt32BE(group);
        const end = Math.min(table.readUInt32BE(group + 4), MAX_UNICODE);
        const firstGlyph = table.readUInt32BE(group + 8);
        for (let codepoint = start + Number(firstGlyph === 0); codepoint <= end; codepoint++) result.add(codepoint);
      }
      continue;
    }

    const segments = table.readUInt16BE(6) / 2;
    const startCodes = 16 + segments * 2;
    const deltas = startCodes + segments * 2;
    const rangeOffsets = deltas + segments * 2;
    for (let i = 0; i < segments; i++) {
      const start = table.readUInt16BE(startCodes + i * 2);
      const end = Math.min(table.readUInt16BE(14 + i * 2), 0xfffe);
      const delta = table.readInt16BE(deltas + i * 2);
      const rangePosition = rangeOffsets + i * 2;
      const jump = table.readUInt16BE(rangePosition);
      for (let codepoint = start; codepoint <= end; codepoint++) {
        const raw = jump ? table.readUInt16BE(rangePosition + jump + 2 * (codepoint - start)) : codepoint;
        if ((!jump || raw !== 0) && ((raw + delta) & 0xffff) !== 0) result.add(codepoint);
      }
    }
  }
  if (!result.size) throw new Error('Missing supported Unicode cmap subtable');
  return result;
}

/** Keep every supported primary glyph, including on SDKs with different Lite subsets. */
export function missingFontRanges(primary: Buffer, fallback: Buffer): [number, number][] {
  return uncoveredRanges(unicodeCoverage(primary), unicodeCoverage(fallback));
}

function uncoveredRanges(existing: Set<number>, fallback: Set<number>): [number, number][] {
  const missing = [...fallback].filter(codepoint => !existing.has(codepoint)).sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const codepoint of missing) {
    const last = ranges.at(-1);
    if (last && last[1] + 1 === codepoint) last[1] = codepoint;
    else ranges.push([codepoint, codepoint]);
  }
  return ranges;
}

async function writeChanged(file: string, data: Buffer) {
  const info = await fs.lstat(file).catch(() => null);
  if (info?.isFile() && info.size === data.length && (await fs.readFile(file)).equals(data)) return;
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, data, { flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

// A FontGroup must point at physical files, not another entry in font_name_map.
function fontGroup(alias: string, face: string, coverage: Set<number>, fallback: Set<number>, lite?: Set<number>) {
  const lines = [
    `    if renpy.loadable("fonts/${face}"):`,
    `        _inkscene_font = FontGroup().add("${face}", None, None)`
  ];
  function supplement(file: string, ranges: [number, number][]) {
    if (!ranges.length) return;
    lines.push(
      `        if renpy.loadable("fonts/${file}"):`,
      '            for _inkscene_font_start, _inkscene_font_end in [',
      ...ranges.map(([start, end]) => `                (${start}, ${end}),`),
      '            ]:',
      `                _inkscene_font.add("${file}", _inkscene_font_start, _inkscene_font_end)`
    );
  }
  supplement(FALLBACK_FONT, uncoveredRanges(coverage, fallback));
  // A few symbols in the SDK subset are absent even from the full CJK face.
  if (lite) supplement(RENPY_PRIMARY_FONT, uncoveredRanges(new Set([...coverage, ...fallback]), lite));
  lines.push(`        config.font_name_map["${alias}"] = _inkscene_font`);
  return lines;
}

/** Install support for new exports and cached live games without changing their GUI or save identity. */
export async function installRenpyFontFallback(game: string, resources: string): Promise<void> {
  try {
    const directory = path.join(game, 'fonts');
    if (path.relative(directory, await fs.realpath(directory))) throw new Error('Invalid project font directory');
    const [primary, fallback, license] = await Promise.all([
      fs.readFile(path.join(directory, RENPY_PRIMARY_FONT)),
      fs.readFile(path.join(resources, FALLBACK_FONT)),
      fs.readFile(path.join(resources, FALLBACK_LICENSE))
    ]);
    const lite = unicodeCoverage(primary);
    const cjk = unicodeCoverage(fallback);
    const script = ['init -10 python:', ...fontGroup(`fonts/${RENPY_PRIMARY_FONT}`, RENPY_PRIMARY_FONT, lite, cjk)];
    await Promise.all([
      writeChanged(path.join(directory, FALLBACK_FONT), fallback),
      writeChanged(path.join(directory, FALLBACK_LICENSE), license)
    ]);
    try {
      const [serif, serifLicense] = await Promise.all([
        fs.readFile(path.join(resources, SERIF_FONT)),
        fs.readFile(path.join(resources, SERIF_LICENSE))
      ]);
      const group = fontGroup('inkscene_serif', SERIF_FONT, unicodeCoverage(serif), cjk, lite);
      await writeChanged(path.join(directory, SERIF_LICENSE), serifLicense);
      await writeChanged(path.join(directory, SERIF_FONT), serif);
      script.push(...group);
    } catch (error) {
      // Partial/legacy installations must still get the original sans group.
      console.warn('阅读宋体不可用，保留原有黑体。', error instanceof Error ? error.message : String(error));
    }
    await writeChanged(path.join(game, FALLBACK_SCRIPT), Buffer.from(script.join('\n') + '\n', 'utf8'));
  } catch (error) {
    // The original Ren'Py font stays available if optional resources cannot be installed.
    console.warn('Ren’Py 字体补充资源未安装。', error instanceof Error ? error.message : String(error));
  }
}
