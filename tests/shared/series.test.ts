import { it,expect } from 'vitest';
import { approvedBaseProject, PNG_A } from '../helpers/visual-fixture';
import { inheritSeries, sequelOf, seriesMatches, useSeriesLook } from '../../src/shared/series';
import { validateProject } from '../../src/shared/project-utils';
import { summarizeBook } from '../../src/shared/bookshelf';
import { getReadablePortrait } from '../../src/shared/visual-workflow';
import { type Project } from '../../src/shared/schema';

function pair() {
  const original=approvedBaseProject();
  original.series={id:'71b188cd-39ee-4f7d-a2c6-6528b32df536',volume:1,title:'山间',cast:[]};
  original.characters[0].resolvedAliases=['小溪'];
  const series=sequelOf(original);
  const book:Project={...approvedBaseProject(),series,characters:[{...original.characters[0],basePortrait:null}]};
  return {original,book};
}

it('copies a confirmed look, remains readable without the first file, never places images in shelf metadata',()=>{
  const {original,book}=pair();
  const saved=validateProject(inheritSeries(book));
  expect(getReadablePortrait(saved,saved.characters[0],'')?.dataUrl).toBe(PNG_A);
  expect(saved.characters[0].basePortrait?.cutout).toBeDefined();
  expect(saved.series?.volume).toBe(2);
  expect(summarizeBook(saved).series).not.toHaveProperty('cast');
  expect(saved.characters[0].basePortrait).not.toBe(original.characters[0].basePortrait);
  expect(sequelOf(saved).cast).toHaveLength(1);
  expect(sequelOf({...saved,characters:[]}).cast[0].volume).toBe(1);
});
it('does not offer or propagate a rejected portrait from a legacy snapshot',()=>{
  const {book}=pair();
  book.series!.cast[0].base!.meta!.status='rejected';
  expect(seriesMatches(book,book.characters[0])).toHaveLength(0);
  expect(inheritSeries(book)).toBe(book);
  expect(sequelOf({...book,characters:[]}).cast).toHaveLength(0);
});

it('requires corroboration, checks conflicting appearances and protects manual work',()=>{
  const {book}=pair();
  const c=book.characters[0];
  c.resolvedAliases=[];
  c.appearanceFacts=[];
  c.visualDesign={...c.visualDesign,portraitPrompt:'新造型'};
  expect(seriesMatches(book,c)[0].automatic).toBe(false);
  expect(inheritSeries(book)).toBe(book);
  const chosen=useSeriesLook(book,c,book.series!.cast[0],true);
  expect(chosen.basePortrait?.dataUrl).toBe(PNG_A);
  c.resolvedAliases=['小溪'];
  c.artDraft='手工稿';
  expect(inheritSeries(book)).toBe(book);
  c.artDraft=undefined;
  book.series!.cast[0].age='老人';
  c.visualDesign.age='少年';
  expect(inheritSeries(book)).toBe(book);
  book.characters.push({...c,id:'char-b'});
  expect(seriesMatches(book,c)[0].automatic).toBe(false);
});

it('carries an opted-in role with no generated portrait and stops carrying on reset',()=>{
  const {original,book}=pair();
  original.characters[0].basePortrait=null;
  original.characters[0].readingRole={name:'李清',photo:{dataUrl:PNG_A},speech:true,narration:true,carry:true};
  book.series=sequelOf(original);
  const adopted=inheritSeries(book);
  expect(adopted.characters[0].basePortrait).toBeNull();
  expect(adopted.characters[0].readingRole?.name).toBe('李清');
  adopted.characters[0].readingRole=undefined;
  expect(sequelOf(adopted).cast).toHaveLength(0);
});
