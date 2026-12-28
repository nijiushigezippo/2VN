import type { Character, Project, Scene, SceneEvidenceRef, VisualAsset } from './schema';
import { readRanges, type ReadingSource } from './reading-progress';
import { castNames } from './cast-names';

type Preference = Pick<Project, 'readingMode' | 'spoilerProtection'>;
export function spoilerEnabled(book: Preference) {
  return book.spoilerProtection ?? (book.readingMode === 'instant' || book.readingMode === 'continuous');
}

type Shot = Pick<Scene, 'type' | 'paragraphStartIdx' | 'paragraphEndIdx' | 'evidenceRefs' | 'transitionEvidence' | 'closeupBeat'> &
  { image?: Pick<VisualAsset,'meta'> | null };
export type GalleryState = 'locked' | 'near' | 'open';

// One policy for shelf metadata and gallery cards. Never use the highest bookmark
// to infer that the reader has seen a skipped passage.
export function revealIndex(book: ReadingSource) {
  const ranges = readRanges(book);
  const paragraphs = book.novel.paragraphs;
  function contains(start:number,end:number) {
    let lo=0, hi=ranges.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (ranges[mid][0] <= start) lo=mid+1;
      else hi=mid;
    }
    return end > start && lo>0 && ranges[lo-1][1]>=end;
  }
  function paragraph(id:string) {
    const p=paragraphs[Number(id.slice(2))];
    return p?.id===id ? p : undefined;
  }
  const whole = (id:string) => {
    const p=paragraph(id);
    return !!p && contains(p.start,p.end);
  };
  function evidence(ref: SceneEvidenceRef) {
    const p=paragraph(ref.paragraphId);
    if (!p) return false;
    const quote=ref.quote?.trim();
    if (!quote) return whole(p.id);
    const at=p.text.indexOf(quote);
    if (at<0 || at!==p.text.lastIndexOf(quote)) return whole(p.id);
    return contains(p.start+at,p.start+at+quote.length);
  }
  function asset(image?: Pick<VisualAsset,'meta'> | null) {
    const reveal=image?.meta?.reveal;
    if (!reveal) return true;
    const end=reveal.safeToShowAtOffset;
    if (end===null || (end!==undefined && end>0 && !contains(end-1,end))) return false;
    return reveal.visualFacts.every(f=> (f.evidenceRefs ?? []).every(evidence) &&
      f.evidenceParagraphIds.every(id=> f.evidenceRefs?.some(ref=>ref.paragraphId===id) || whole(id)));
  }
  function scene(row:Shot) {
    const p=paragraphs[row.paragraphStartIdx];
    if (!p || !asset(row.image)) return false;
    const refs=[...row.evidenceRefs ?? [],...row.closeupBeat?.event?.prior ?? []];
    if (row.transitionEvidence) refs.push(row.transitionEvidence);
    if (!refs.every(evidence)) return false;
    // Even approved closeups can contain a reveal late on a multi-page paragraph.
    if (row.type==='illustration' && !refs.some(ref=>ref.paragraphId===p.id)) {
      const last=paragraphs[row.paragraphEndIdx-1] ?? p;
      return contains(p.start,last.end);
    }
    return contains(p.start,p.start+1) || refs.some(ref=>ref.paragraphId===p.id);
  }
  return { contains, paragraph, whole, evidence, asset, scene, ranges };
}

export function galleryVisibility(project:Project) {
  const seen=revealIndex(project);
  const here=project.readingProgress.paragraphIdx;
  const near=(i:number):GalleryState => seen.ranges.length && i>=here && i<=here+3 ? 'near' : 'locked';
  const paragraphs=project.novel.paragraphs;
  // A last-page jump may set finished. Only a continuous read can unlock
  // unanchored characters (e.g. a hand-created extra) at the end of a book.
  const complete=!!project.readingProgress.finished && !!paragraphs.length &&
    seen.contains(paragraphs[0].start,paragraphs[paragraphs.length-1].end);
  const appeared=new Set<string>();
  const soon=new Set<string>();
  const named=new Set<string>();
  const scan=castNames(project.characters);
  const byId=new Map(project.characters.map(c=>[c.id,c]));
  const scenes=new Map(project.scenes.map(s=>[s.id,s]));
  const mark=(id:string,i:number,read:boolean) => {
    if (read) appeared.add(id);
    else if (near(i)==='near') soon.add(id);
  };
  for (const entry of project.storyState?.identities ?? []) {
    if(entry.presence==='present') mark(entry.characterId,Number(entry.evidence.paragraphId.slice(2)),seen.evidence(entry.evidence));
  }
  for (const line of project.dialogueLines) {
    const p=seen.paragraph(line.paragraphId);
    if(!p) continue;
    const i=Number(p.id.slice(2));
    if (line.segments?.length) {
      for(const s of line.segments) if(s.speakerId && s.type==='dialogue')
        mark(s.speakerId,i,seen.contains(p.start+s.start,p.start+s.end));
    } else if(line.speakerId && !line.isNarration) mark(line.speakerId,i,seen.whole(p.id));
  }
  for (const [a,b] of seen.ranges) {
    scan(project.novel.fullText.slice(a,b),(id,label)=>{
      if (byId.get(id)?.name===label) named.add(id);
    });
  }
  for (const s of project.scenes) {
    const first=project.novel.paragraphs[s.paragraphStartIdx];
    for(const id of s.presentCharacters) mark(id,s.paragraphStartIdx,!!first && seen.whole(first.id) && named.has(id));
  }
  function sceneOpen(row:Scene) {
    const visited=new Set<string>();
    let current:Scene|undefined=row;
    while (current) {
      if (visited.has(current.id) || !seen.scene(current)) return false;
      visited.add(current.id);
      const donor:string|null|undefined=current.image?.meta?.reusedFromSceneId;
      if(!donor) return true;
      current=scenes.get(donor);
      if(!current?.image || current.image.dataUrl!==row.image?.dataUrl) return false;
    }
    return false;
  }
  function state(row:Character|Scene):GalleryState {
    if('visualDesign' in row) {
      const facts=row.appearanceFacts.flatMap(f=>f.evidenceParagraphIds)
        .filter(id=>row.baseAppearanceBefore===undefined || Number(id.slice(2))<row.baseAppearanceBefore);
      if ((complete || appeared.has(row.id) || named.has(row.id) && facts.length>0) && facts.every(seen.whole)
          && seen.asset(row.readingRole?.photo ?? row.basePortrait)) return 'open';
      return soon.has(row.id) || facts.some(id=>near(Number(id.slice(2)))==='near') ? 'near':'locked';
    }
    if (sceneOpen(row)) return 'open';
    return row.type==='background' ? near(row.paragraphStartIdx) : 'locked';
  }
  function title(row:Character|Scene) {
    if ('visualDesign' in row) return complete || named.has(row.id) ? row.name : undefined;
    const name=row.type==='background' ? row.location : row.closeupFocus;
    if (!name || complete) return name;
    const p=paragraphs[row.paragraphStartIdx];
    // Generated summaries and even location labels can include later deductions.
    if (p && seen.evidence({paragraphId:p.id,quote:name}) && p.text.includes(name)) return name;
    return row.evidenceRefs.some(ref=>ref.quote.includes(name) && seen.evidence(ref)) ? name : undefined;
  }
  return {state,named,title};
}
