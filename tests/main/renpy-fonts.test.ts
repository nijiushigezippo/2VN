import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { installRenpyFontFallback, missingFontRanges, RENPY_PRIMARY_FONT } from '../../src/main/renpy/fonts';

function withCmap(subtable: Buffer): Buffer {
  const cmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 12]), subtable]);
  const font = Buffer.alloc(28);
  font.writeUInt16BE(1, 4);
  font.write('cmap', 12);
  font.writeUInt32BE(font.length, 20);
  font.writeUInt32BE(cmap.length, 24);
  return Buffer.concat([font, cmap]);
}

function cmap4(): Buffer {
  const format4 = Buffer.alloc(36);
  const fields = [4, 36, 0, 4, 4, 1, 0, 0x0042, 0xffff, 0, 0x0041, 0xffff, 2, 1, 4, 0, 3, 0];
  // A maps through the glyph array; B has glyph zero even with a nonzero delta.
  fields.forEach((value, index) => format4.writeUInt16BE(value, index * 2));
  return withCmap(format4);
}

function cmap12(groups: [number, number, number][]): Buffer {
  const table = Buffer.alloc(16 + 12 * groups.length);
  table.writeUInt16BE(12);
  table.writeUInt32BE(table.length, 4);
  table.writeUInt32BE(groups.length, 12);
  groups.flat().forEach((value, index) => table.writeUInt32BE(value, 16 + index * 4));
  return withCmap(table);
}

it('maps only missing codepoints, including glyph-zero entries and supplementary characters', () => {
  const primary = cmap4();
  const fallback = cmap12([[0x0041, 0x0042, 1], [0x4f22, 0x4f22, 2], [0x20000, 0x20001, 0]]);
  expect(missingFontRanges(primary, fallback)).toEqual([[0x0042, 0x0042], [0x4f22, 0x4f22], [0x20001, 0x20001]]);
});

it('installs the licensed fallback into a cached game without touching the GUI or save directory', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'inkscene-fonts-'));
  try {
    const resources = path.join(work, 'resources');
    const game = path.join(work, 'game');
    const fonts = path.join(game, 'fonts');
    const fallbackFile = 'NotoSansCJKsc-Regular.otf';
    const license = 'NotoSansCJK-OFL.txt';
    const script = path.join(game, 'inkscene_font_fallback.rpy');
    const fallback = cmap12([[0x4f22, 0x4f22, 1]]);
    await Promise.all([fs.mkdir(resources), fs.mkdir(fonts, { recursive: true })]);
    await Promise.all([
      fs.writeFile(path.join(fonts, RENPY_PRIMARY_FONT), cmap4()),
      fs.writeFile(path.join(resources, fallbackFile), fallback),
      fs.writeFile(path.join(resources, license), 'OFL'),
      fs.writeFile(path.join(game, 'gui.rpy'), 'existing GUI'),
      fs.writeFile(path.join(game, 'options.rpy'), 'existing save directory')
    ]);
    await installRenpyFontFallback(game, resources);
    const firstScriptTime = (await fs.stat(script)).mtimeMs;
    await installRenpyFontFallback(game, resources);
    expect(await fs.readFile(path.join(game, 'gui.rpy'), 'utf8')).toBe('existing GUI');
    expect(await fs.readFile(path.join(game, 'options.rpy'), 'utf8')).toBe('existing save directory');
    expect(await fs.readFile(path.join(fonts, license), 'utf8')).toBe('OFL');
    expect(await fs.readFile(path.join(fonts, fallbackFile))).toEqual(fallback);
    expect(await fs.readFile(script, 'utf8')).toContain('(20258, 20258)');
    expect((await fs.stat(script)).mtimeMs).toBe(firstScriptTime);
    expect(await fs.readFile(script, 'utf8')).not.toContain('inkscene_serif');

    // Reopen this old game with a complete installation. A is in the SDK,
    // B in the serif, and U+4F22 only in the CJK fallback.
    const serif = 'NotoSerifSC-VF.ttf';
    const serifLicense = 'NotoSerifSC-OFL.txt';
    const bytes = cmap12([[0x42, 0x42, 1]]);
    await fs.writeFile(path.join(resources, serif), bytes);
    await fs.writeFile(path.join(resources, serifLicense), 'Serif OFL');
    await installRenpyFontFallback(game, resources);
    const updated = await fs.readFile(script, 'utf8');
    const serifBlock = updated.split('FontGroup().add("NotoSerifSC-VF.ttf"')[1];
    expect(serifBlock).toContain('config.font_name_map["inkscene_serif"]');
    expect(serifBlock).toContain('(20258, 20258)');
    expect(serifBlock).toContain('(65, 65)');
    expect(serifBlock).not.toContain('(66, 66)');
    expect(await fs.readFile(path.join(fonts, serif))).toEqual(bytes);
    expect(await fs.readFile(path.join(fonts, serifLicense), 'utf8')).toBe('Serif OFL');
    const time = (await fs.stat(path.join(fonts, serif))).mtimeMs;
    await installRenpyFontFallback(game, resources);
    expect((await fs.stat(path.join(fonts, serif))).mtimeMs).toEqual(time);
    expect(await fs.readFile(script, 'utf8')).toEqual(updated);
    expect(await fs.readFile(path.join(game, 'options.rpy'), 'utf8')).toBe('existing save directory');
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});
