import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { StorySaves } from '../../src/main/renpy/story-saves';
import { createProject } from '../../src/shared/project-utils';
import { readingPosition } from '../../src/shared/reading-progress';
import { displayedStoryPage, storyConflict, storyVersion } from '../../src/shared/story-entry';
import { CharacterSchema } from '../../src/shared/schema';

const archiver = require('archiver');
const book = createProject('第一章 开端\n车站亮起了灯。\n风停了。', '故事');
const p = book.novel.paragraphs[1];
const metadata = { inkscene:{ paragraph:1, start:p.start, end:p.end } };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
let root: string;
let second: string;
let saves: StorySaves;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(),'inkscene-saves-'));
  second = path.join(root,'second');
  await fs.mkdir(second);
  saves = new StorySaves();
});
afterEach(async () => { await fs.rm(root, {recursive:true, force:true}); });

async function archive(name: string, data: object = metadata, dir = root) {
  const file = path.join(dir,name+'-LT1.save');
  const output = createWriteStream(file);
  const done = finished(output);
  const zip = archiver('zip');
  zip.pipe(output);
  zip.append(JSON.stringify(data),{name:'json'});
  zip.append('Not executable. Never read this entry.',{name:'log'});
  zip.append(png,{name:'screenshot.png'});
  await zip.finalize();
  await done;
  return file;
}

it('indexes only native slots and resolves duplicate saves by mtime', async () => {
  const old = await archive('1-1',{});
  await fs.utimes(old,1,1);
  await archive('1-1',metadata,second);
  await archive('auto-3');
  await archive('quick-2');
  await archive('_reload');
  const {ticket, slots} = await saves.catalog(book,[root,second],'a');
  expect(slots.map(row => row.slot).sort()).toEqual(['1-1','auto-3','quick-2']);
  const [card] = await saves.previews(ticket,['1-1']);
  expect(card).toMatchObject({paragraph:2,chapter:'第一章 开端'});
  expect(card.preview).toContain('data:image/png;base64,');
  expect(await saves.select({ticket,slot:'1-1'},'a')).toBe('1-1');
});

it('blocks cross-book choices, stale tickets, replacements and injected paths', async () => {
  const file = await archive('1-1');
  const {ticket} = await saves.catalog(book,[root,second],'a');
  await expect(saves.select({ticket,slot:'1-1'},'b')).rejects.toThrow();
  await expect(saves.select({ticket,slot:'../1-1'},'a')).rejects.toThrow();
  await fs.appendFile(file,'change');
  await expect(saves.select({ticket,slot:'1-1'},'a')).rejects.toThrow();
  await saves.catalog(book,[root],'b');
  await expect(saves.previews(ticket,['1-1'])).rejects.toThrow();
});

it('keeps old saves loadable, shields unseen thumbnails, and isolates bad archives',async () => {
  await archive('2-1',{});
  await archive('2-2');
  await fs.writeFile(path.join(root,'2-3-LT1.save'),'corrupt');
  const guarded = {...book, spoilerProtection:true};
  const {ticket} = await saves.catalog(guarded,[root],'a');
  const [old, hidden, bad] = await saves.previews(ticket,['2-1','2-2','2-3']);
  expect(old.hidden).toBe(true);
  expect(hidden.hidden).toBe(true);
  expect(hidden.preview).toBeUndefined();
  expect(hidden.chapter).toBeUndefined();
  expect(bad.invalid).toBe(true);
  expect(await saves.select({ticket,slot:'2-1'},'a')).toBe('2-1');
  const seen = {...guarded,readingProgress:readingPosition(guarded,1,p.start,p.start,false,undefined,p.end)};
  const next = await saves.catalog(seen,[root],'a');
  expect((await saves.previews(next.ticket,['2-2']))[0].preview).toBeDefined();
});

it('replays from the beginning without erasing the farthest point, unlocks or artwork',()=>{
  const completed = {...book,readingProgress:readingPosition(book,1,p.start,p.start,true,undefined,p.end)};
  const first = book.novel.paragraphs[0];
  const replay = displayedStoryPage(completed,0,{kind:'load',sourceStart:first.start,sourceEnd:first.end});
  expect(replay.readingProgress.finished).toBeUndefined();
  expect(replay.readingProgress.furthestSourceStart).toBe(p.start);
  expect(replay.readingProgress.readRanges).toEqual([[first.start,p.end]]);
  expect(replay.scenes).toBe(completed.scenes);
  expect(completed.readingProgress.finished).toBe(true);
});

it('recovers progress and assets transparently except for conflicting manual edits',()=>{
  const character = CharacterSchema.parse({id:'char-1',name:'路人',artDraft:'雨衣'});
  const saved = {...book,characters:[character]};
  const current = {...saved,readingProgress:readingPosition(book,1,p.start)};
  expect(storyConflict(saved,current)).toBe(false);
  expect(storyVersion(saved,current)).toBe(current);
  const changed = {...current,characters:[{...character,artDraft:'风衣'}]};
  expect(storyConflict(saved,changed)).toBe(true);
  expect(storyVersion(saved,changed,true)).toMatchObject({characters:saved.characters,readingProgress:current.readingProgress});
  expect(storyVersion(saved,{...changed,id:'other'})).toBe(saved);
  expect(storyVersion(saved,{...changed,instanceId:'other'})).toBe(saved);
  expect(storyVersion(saved,{...changed,novel:{...book.novel,fullText:'新版'}})).toBe(saved);
  expect(storyVersion(current,saved).readingProgress).toBe(current.readingProgress);
});
