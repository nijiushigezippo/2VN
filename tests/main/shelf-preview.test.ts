import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject } from '../../src/shared/project-utils';
import { SceneSchema } from '../../src/shared/schema';
import { planShelfPreview } from '../../src/shared/shelf-preview';
import { readingPosition } from '../../src/shared/reading-progress';
import { readProjectPoster, readShelfPreview, writeProjectBundle } from '../../src/main/project-bundle';
import { snapshotKey } from '../../src/main/work-snapshots';
import { PNG_A, PNG_B, PNG_C } from '../helpers/visual-fixture';

function example(){
  const book=createProject('第一章 回家\n海面很静。\n远处有一座灯塔。\n她向我挥手。\n门终于打开了。','灯塔');
  book.scenes=[PNG_A,PNG_B,PNG_C,PNG_B].map((dataUrl,n)=>SceneSchema.parse({
    id:'scene-'+n, type:n?'illustration':'background', closeup:!!n, paragraphStartIdx:n+1,paragraphEndIdx:n+2,
    promptStatus:'approved',image:{dataUrl,camera:{focusX:.8,focusY:.3},meta:{id:'shot-'+n,status:'approved'}}
  }));
  return book;
}

describe('dynamic shelf',()=>{
  it('previews a production book before page one even when its first art follows a preface',()=>{
    const book=example();
    book.readingMode='production';
    const [bg,first,second,last]=book.scenes;
    bg.paragraphStartIdx=2;
    bg.paragraphEndIdx=3;
    bg.evidenceRefs=first.evidenceRefs=[{paragraphId:'p-2',quote:'灯塔'}];
    first.cgPresentation='full';
    second.cgPresentation='overlay';
    book.scenes=[last,second,bg,first];
    const preview=planShelfPreview(book);
    expect(preview.info.selected).toBe('scene-1@shot-1');
    expect(preview.image?.dataUrl).toBe(PNG_B);
    expect(preview.poster?.dataUrl).toBe(PNG_A);
    expect(preview.info.choices.map(c=>c.id)).toEqual(['scene-1@shot-1','scene-2@shot-2','scene-3@shot-3','cover']);
    expect(planShelfPreview(book,'scene-2@shot-2').image?.dataUrl).toBe(PNG_C);
    expect(planShelfPreview(book,'cover').image?.dataUrl).toBe(PNG_A);
    expect(planShelfPreview(book,'stale').info.selected).toBe('scene-1@shot-1');
    expect(book.readingProgress.paragraphIdx).toBe(0);
    book.readingProgress=readingPosition(book,1,book.novel.paragraphs[1].start);
    expect(planShelfPreview(book).info.selected).toBe('scene-1@shot-1');
    book.readingProgress=readingPosition(book,3,book.novel.paragraphs[3].start);
    expect(planShelfPreview(book).info.selected).toBe('scene-2@shot-2');
  });

  it('honors protection even for pinned production images and respects explicit opt-out in reading modes',()=>{
    const book=example();
    const pin='scene-2@shot-2';
    for(const mode of ['instant','continuous','production'] as const) {
      book.readingMode=mode;
      book.spoilerProtection=mode==='production'?true:undefined;
      const hidden=planShelfPreview(book,pin);
      expect(hidden.info.choices).toEqual([]);
      expect(hidden.image).toBeUndefined();
      expect(hidden.poster).toBeUndefined();
      book.spoilerProtection=false;
      expect(planShelfPreview(book,pin).image?.dataUrl).toBe(PNG_C);
    }
  });

  it('keeps the production poster stable without scenery and ignores pending or rejected art',()=>{
    const book=example();
    book.readingMode='production';
    book.scenes.shift();
    book.scenes[0].image!.meta!.status='unreviewed';
    book.scenes[2].promptStatus='rejected';
    expect(planShelfPreview(book).poster?.dataUrl).toBe(PNG_C);
    book.scenes[1].imageReplacementReviewRequired=true;
    expect(planShelfPreview(book).image).toBeUndefined();
    book.scenes[1].imageReplacementReviewRequired=false;
    book.scenes[1].image!.meta!.reveal={reviewStatus:'manual',reviewedAt:'',visualFacts:[],safeToShowAtOffset:null};
    expect(planShelfPreview(book).image).toBeUndefined();
    book.scenes[2].promptStatus='approved';
    expect(planShelfPreview(book).info.selected).toBe('scene-3@shot-3');
  });

  it('uses its own establishing shot until the reader reaches a closeup and rechecks pins after rewinding',()=>{
    const book=example();
    expect(planShelfPreview(book).info).toMatchObject({selected:'cover',excerpt:'海面很静。'});
    book.readingProgress=readingPosition(book,3,book.novel.paragraphs[3].start);
    const latest=planShelfPreview(book);
    expect(latest.image?.dataUrl).toBe(PNG_C);
    expect(latest.info).toMatchObject({excerpt:'她向我挥手。',x:.8,y:.3});
    expect(latest.info.choices.map(c=>c.id)).toEqual(['scene-2@shot-2','scene-1@shot-1','cover']);
    expect(planShelfPreview(book,'scene-1@shot-1').image?.dataUrl).toBe(PNG_B);
    expect(planShelfPreview(book,'cover').image?.dataUrl).toBe(PNG_A);
    book.readingProgress=readingPosition(book,1,book.novel.paragraphs[1].start);
    expect(planShelfPreview(book,latest.info.selected).info.selected).toBe('cover');
    book.scenes.shift();
    expect(planShelfPreview(book).image).toBeUndefined();
  });

  it('excludes rejected, borrowed, pending and unrevealed shots, including evidence later in the same paragraph',()=>{
    const book=example();
    book.readingProgress=readingPosition(book,3,book.novel.paragraphs[3].start);
    const shot=book.scenes[2];
    const meta=shot.image!.meta!;
    const check=()=>expect(planShelfPreview(book,'scene-2@shot-2').image?.dataUrl).toBe(PNG_B);
    shot.promptStatus='rejected';check();shot.promptStatus='approved';
    shot.imageReplacementReviewRequired=true;check();shot.imageReplacementReviewRequired=false;
    meta.reusedFromSceneId='scene-1';check();delete meta.reusedFromSceneId;
    meta.status='unreviewed';check();meta.status='approved';
    shot.evidenceRefs=[{paragraphId:'p-4',quote:'门终于打开了。'}];check();
    shot.evidenceRefs=[{paragraphId:'p-3',quote:'挥手'}];check();
    shot.evidenceRefs=[];
    meta.reveal={reviewStatus:'manual',reviewedAt:'',visualFacts:[],safeToShowAtOffset:book.novel.paragraphs[4].start};check();
    meta.reveal={reviewStatus:'manual',reviewedAt:'',visualFacts:[{id:'lock',description:'门打开了',evidenceParagraphIds:['p-4']}]};check();
  });

  it('keeps the unstarted shelf clear of unapproved and late scenery',()=>{
    const book=example();
    const scene=book.scenes[0];
    scene.image!.meta!.status='unreviewed';
    expect(planShelfPreview(book).cover).toBeUndefined();
    scene.image!.meta!.status='approved';
    scene.paragraphStartIdx=3;
    expect(planShelfPreview(book).cover).toBeUndefined();
  });

  it('matches saved preview and poster to the production shelf, including a change of protection',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'inkscene-shelf-'));
    const file=path.join(dir,'production.inkscene');
    try {
      const book=example();
      book.readingMode='production';
      book.scenes[0].paragraphStartIdx=2;
      book.scenes[0].paragraphEndIdx=3;
      const asBytes=(data:string)=>Buffer.from(data.split(',')[1],'base64');
      await writeProjectBundle(file,book);
      expect(await readProjectPoster(file)).toEqual(asBytes(PNG_A));
      expect((await readShelfPreview(file,'',{}))?.bytes).toEqual(asBytes(PNG_B));
      const pin='scene-2@shot-2';
      expect((await readShelfPreview(file,pin,{}))?.bytes).toEqual(asBytes(PNG_C));
      book.spoilerProtection=true;
      await writeProjectBundle(file,book);
      expect(await readProjectPoster(file)).toBeNull();
      expect(await readShelfPreview(file,pin,{})).toMatchObject({selected:'',choices:[],bytes:undefined});
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
  });

  it('uses a newer matching library position, checks integrity, and never writes back to the book',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'inkscene-preview-'));
    const file=path.join(dir,'book.inkscene');
    try {
      const book=example();
      const recoveryKey=snapshotKey(book);
      const position=readingPosition(book,3,book.novel.paragraphs[3].start);
      await writeProjectBundle(file,book);
      const original=await fs.readFile(file);
      const bytes=(data:string)=>Buffer.from(data.split(',')[1],'base64');
      expect((await readShelfPreview(file,'',{position,recoveryKey:'x'}))?.bytes).toEqual(bytes(PNG_A));
      expect((await readShelfPreview(file,'',{position,recoveryKey}))?.bytes).toEqual(bytes(PNG_C));
      expect((await readShelfPreview(file,'scene-1@shot-1',{position,recoveryKey}))?.bytes).toEqual(bytes(PNG_B));
      expect(await fs.readFile(file)).toEqual(original);
      const offset=original.indexOf(bytes(PNG_C));
      expect(offset).toBeGreaterThan(0);
      original[offset]^=1;
      await fs.writeFile(file,original);
      expect((await readShelfPreview(file,'',{position,recoveryKey}))?.bytes).toEqual(bytes(PNG_A));
    } finally {await fs.rm(dir,{recursive:true,force:true})}
  });
});
