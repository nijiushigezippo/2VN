import { describe,expect,it } from 'vitest';
import { approvedBaseProject, approvedScene, PNG_B } from '../helpers/visual-fixture';
import { galleryVisibility, revealIndex, spoilerEnabled } from '../../src/shared/spoiler-protection';
import { readingPosition, readRanges, samePosition } from '../../src/shared/reading-progress';
import { validateProject } from '../../src/shared/project-utils';
import { planShelfPreview } from '../../src/shared/shelf-preview';
import { activeBackdrop } from '../../src/shared/poster';
import { type Project, SceneSchema } from '../../src/shared/schema';
import { saveArtDraft, prepareArt, artPrompt } from '../../src/shared/art-workbench';
import { selectMode } from '../../src/shared/reading-mode';

function example() {
  const book=approvedScene(approvedBaseProject('林溪走过石桥。\n旧巷的尽头。\n她打开信封。印章下藏着钥匙。\n尾声。'));
  book.readingMode='continuous';
  const bg=book.scenes[0];
  bg.paragraphStartIdx=1;
  bg.evidenceRefs=[{paragraphId:'p-1',quote:'旧巷'}];
  bg.image=SceneSchema.parse({...bg,image:{dataUrl:PNG_B,meta:{id:'frame-1',status:'approved'}}}).image;
  book.scenes.push(SceneSchema.parse({...bg,id:'scene-2',type:'illustration',closeup:true,
    paragraphStartIdx:2,paragraphEndIdx:3,closeupFocus:'钥匙',evidenceRefs:[{paragraphId:'p-2',quote:'钥匙'}]}));
  return book;
}
function visit(book:Project,i:number,from=0,to?:number,finished=false) {
  const p=book.novel.paragraphs[i];
  book.readingProgress=readingPosition(book,i,p.start+from,undefined,finished,undefined,to?p.start+to:p.end);
}
function states(book:Project) {
  const {state}=galleryVisibility(book);
  return [...book.characters,...book.scenes].map(state);
}
describe('spoiler protection',()=>{
  it('defaults to protection in reading modes, respects an explicit preference and round trips it',()=>{
    const b=example();
    for(const mode of ['instant','continuous','production','text'] as const)
      expect(spoilerEnabled(selectMode(b,mode))).toBe(mode==='instant'||mode==='continuous');
    b.spoilerProtection=false;
    expect(spoilerEnabled(validateProject(JSON.parse(JSON.stringify(b))))).toBe(false);
    expect(spoilerEnabled(selectMode({...b,spoilerProtection:true},'production'))).toBe(true);
  });
  it('distinguishes the unread opening, near settings and exact multi-page CG reveal, even if approved',()=>{
    const b=example();
    expect(states(b)).toEqual(['locked','locked','locked']);
    expect(planShelfPreview(b).info.excerpt).toBe('');
    expect(activeBackdrop(b)).toBeUndefined();
    visit(b,0);
    expect(states(b)).toEqual(['open','near','locked']);
    visit(b,1);
    expect(activeBackdrop(b)).toBe(PNG_B);
    visit(b,2,0,6);
    expect(states(b)).toEqual(['open','open','locked']);
    expect(planShelfPreview(b,'scene-2@frame-1').info.selected).toBe('cover');
    visit(b,2,6);
    expect(states(b)).toEqual(['open','open','open']);
    visit(b,0);
    expect(states(b)).toEqual(['open','open','open']);
    expect(readRanges(b)).toEqual([[0,b.novel.paragraphs[2].end]]);
  });
  it('does not unlock gaps on a jump to the end or a batched progress report and preserves visited pages on rewind',()=>{
    const b=example();
    const [first,,,last]=b.novel.paragraphs;
    b.readingProgress=readingPosition(b,3,last.start,last.start,true,undefined,last.end,
      [{sourceStart:first.start,sourceEnd:first.end},{sourceStart:last.start,sourceEnd:last.end}]);
    expect(states(b)).toEqual(['open','locked','locked']);
    expect(planShelfPreview(b,'scene-2@frame-1').image).toBeUndefined();
    expect(readRanges(b)).toHaveLength(2);
    const copy=validateProject(JSON.parse(JSON.stringify(b)));
    expect(samePosition(b,copy)).toBe(true);
    visit(b,2);
    visit(b,3);
    expect(samePosition(b,copy)).toBe(false);
    expect(states(b)).toEqual(['open','locked','open']);
    visit(b,1);
    expect(readRanges(b)).toEqual([[0,last.end]]);
    expect(states(b)).toEqual(['open','open','open']);
  });
  it('treats a selected bookmark as navigation only and does not use a legacy high water mark',()=>{
    const b=example();
    b.readingProgress=readingPosition(b,3,b.novel.paragraphs[3].start);
    expect(states(b)).toEqual(['locked','locked','locked']);
    b.readingProgress={paragraphIdx:0,timestamp:'2026-01-01',furthestSourceStart:b.novel.paragraphs[3].start};
    expect(states(b)).toEqual(['open','near','locked']);
    b.readingProgress.finished=true;
    expect(states(b)).toEqual(['open','open','open']);
  });
  it('honors separate appearance facts, does not reveal a canonical name from an alias, and checks reveal metadata',()=>{
    const b=example(),c=b.characters[0];
    c.name='陆医生';
    c.resolvedAliases=['林溪'];
    b.dialogueLines=[{paragraphId:'p-0',speakerId:c.id,speakerName:'林溪',emotion:null,isNarration:false,isInternalThought:false}];
    c.appearanceFacts.push({description:'白衣',evidenceParagraphIds:['p-2']});
    visit(b,0);
    expect(galleryVisibility(b).named.has(c.id)).toBe(false);
    expect(states(b)[0]).not.toBe('open');
    c.baseAppearanceBefore=1;
    expect(states(b)[0]).toBe('open');
    b.scenes[1].image!.meta!.reveal={reviewStatus:'manual',reviewedAt:'',visualFacts:[],
      safeToShowAtOffset:b.novel.paragraphs[3].end};
    visit(b,2);
    expect(states(b)[2]).toBe('locked');
    visit(b,3);
    expect(states(b)[2]).toBe('open');
    b.scenes[1].image!.meta!.reveal!.safeToShowAtOffset=null;
    expect(states(b)[2]).toBe('locked');
  });
  it('does not expose labels inferred from future events and unlocks unanchored extras only after a continuous read',()=>{
    const b=example();
    b.characters[0].appearanceFacts=[];
    b.scenes[0].presentCharacters=[];
    b.scenes[0].location='真实地点与结局';
    visit(b,1);
    visit(b,3,0,undefined,true);
    expect(galleryVisibility(b).title(b.scenes[0])).toBeUndefined();
    expect(states(b)[0]).not.toBe('open');
    visit(b,0);
    visit(b,2);
    expect(states(b)[0]).toBe('open');
    expect(galleryVisibility(b).title(b.scenes[0])).toBe('真实地点与结局');
  });
  it('checks donor scenes, exact quotes and manual illustrations lacking an anchor',()=>{
    const b=example();
    b.scenes[1].image!.meta!.reusedFromSceneId=b.scenes[0].id;
    visit(b,2,0,5);
    b.scenes[1].evidenceRefs=[];
    expect(revealIndex(b).scene(b.scenes[1])).toBe(false);
    visit(b,2,5);
    expect(states(b)[2]).toBe('locked');
    visit(b,1);
    expect(states(b)[2]).toBe('open');
    b.scenes[0].image!.meta!.reusedFromSceneId=b.scenes[1].id;
    expect(states(b)[2]).toBe('locked');
  });
  it('never edits the generation inputs or existing images when masking and saving a draft',()=>{
    const b=example();
    const target={type:'scene',id:'scene-1'} as const;
    const draft=saveArtDraft(b,target,'雨夜旧巷，青石板路，两侧是白墙和木门');
    expect(states(draft)[1]).toBe('locked');
    const ready=prepareArt(draft,target,draft.scenes[0].artDraft!);
    expect(artPrompt(ready.scenes[0])).toBe(draft.scenes[0].artDraft);
    expect(draft.scenes[0].image).toBe(b.scenes[0].image);
    expect(draft.readingProgress).toBe(b.readingProgress);
  });
});
