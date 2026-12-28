import { castForShot } from './cg-cast';
import { castNames } from './cast-names';
import type { Character, Paragraph, Project } from './schema';
import { idToIndex } from './novel-parser';
import { compilePresentationSegments, sourceDialogueAttribution, type NovelPresentationSegment } from './novel-presentation';
import { renpySourceReadingEnds } from './reading-pages';
import { worldPortraitCharacter } from './worldbible';
import { basePortraitAppearanceFacts } from './visual-workflow';
import { currentParagraphDarkness } from './background-presentation';
import { resolvePresentationBackground, withTimelineScan } from './presentation-scene';
import { resolveVisualFrame } from './visual-shot-resolver';

/** A source page is immutable. Only a single verified voice can share it with narration. */
export function pageSpeech(parts: NovelPresentationSegment[], start: number, end: number) {
  const segment = parts.find(s => s.start <= start && end <= s.end);
  if (segment) return { segment, speech: segment.type === 'dialogue' ? segment : undefined,
    mixed: false, fallback: segment.reason === 'invalid_segments' || segment.reason === 'invalid_speaker' };
  const overlap = parts.filter(s => s.start < end && start < s.end);
  const voices = overlap.filter(s => s.type === 'dialogue');
  const voice = voices[0];
  const unique = voice?.speakerName &&
    voices.every(s => (s.sourceSpeakerId ?? s.speakerId) === (voice.sourceSpeakerId ?? voice.speakerId) &&
      s.speakerName === voice.speakerName) &&
    overlap.every(s => !s.reason && s.type !== 'inner_monologue');
  return { segment, speech: unique ? voice : undefined, mixed: !!unique,
    fallback: !unique && overlap.some(s => s.type !== 'narration') };
}

export function portraitActor(project: Project, speech: NovelPresentationSegment | undefined, at: number) {
  if (speech?.type !== 'dialogue' || !speech.speakerId || !speech.speakerName) return;
  const id = speech.sourceSpeakerId ?? speech.speakerId;
  const actor = worldPortraitCharacter(project, id, at);
  if (actor) return actor;
  const paragraph = project.novel.paragraphs[idToIndex(speech.paragraphId)];
  if (!paragraph || paragraph.start + speech.start > at) return;
  const cue = sourceDialogueAttribution(project, paragraph, speech.start, speech.end);
  if (cue.leadingLabel !== speech.speakerName) return;
  return worldPortraitCharacter(project, id, at, cue.leadingLabel);
}

/** Resolve identity at the first visible word of the verified speech. A leading
 * name can share the page with the dialogue. Never seek to the end of a line
 * or rewind a continuing speech to a previous page. Visual gates stay at page start. */
export function resolvePageSpeech(project: Project, paragraph: Paragraph, parts: NovelPresentationSegment[],
  sourceStart: number, sourceEnd: number) {
  const page = pageSpeech(parts, sourceStart - paragraph.start, sourceEnd - paragraph.start);
  const { speech } = page;
  const actor = speech && portraitActor(project, speech, Math.max(sourceStart, paragraph.start + speech.start));
  return { ...page, actor };
}

export function portraitRevealed(project: Project, actor: Character, at: number) {
  return basePortraitAppearanceFacts(actor).every(fact => fact.evidenceParagraphIds.some(id => {
    const p = project.novel.paragraphs[idToIndex(id)];
    return p?.id === id && p.end <= at;
  }));
}

export type PortraitUse = {
  occurrences: number;
  speeches: number;
  scenes: number;
  pages: number[];
  issues: number[];
  hidden: number;
  mentioned: boolean;
  sharedWith?: string;
  duplicate: boolean;
};
export function useReason(row: PortraitUse) {
  if (row.pages.length) return '预计出场 ' + row.pages.length + ' 页';
  if (row.issues.length) return '核对对白 · 第 ' + (row.issues[0] + 1) + ' 段';
  if (row.sharedWith) return '复用 · ' + row.sharedWith;
  if (row.hidden) return '镜头或外貌揭露限制';
  return row.mentioned ? '仅被提及' : '暂无有效对白';
}

// Cache only immutable analysis inputs. Scrolling, saving and progress ticks do
// not rebuild the index. A new chapter, merge, review or picture invalidates it.
const cache = new WeakMap<Project['novel'], { refs: unknown[]; ranges: Map<string,Map<string,PortraitUse>> }>();
export function portraitDemand(project: Project, start = 0, end = project.novel.paragraphs.length) {
  const refs = [project.characters, project.dialogueLines, project.storyState, project.scenes, project.visualShots,
    project.sceneDirection, project.worldBible, project.visualStyle, project.sceneAssetIssues, project.analysisHistory];
  let memo = cache.get(project.novel);
  if (!memo || refs.some((ref,i) => memo!.refs[i] !== ref)) {
    memo = { refs, ranges:new Map() };
    cache.set(project.novel,memo);
  }
  const key = start + '/' + end;
  const known = memo.ranges.get(key);
  if (known) return known;
  const result = new Map<string,PortraitUse>();
  const names = new Map<string,string>();
  for (const c of project.characters) {
    const name = c.name.normalize('NFKC').trim();
    const existing = name && names.get(name);
    if (existing) result.get(existing)!.duplicate = true;
    names.set(name,c.id);
    result.set(c.id,{occurrences:0,speeches:0,scenes:0,pages:[],issues:[],hidden:0,mentioned:false,duplicate:!!existing});
  }
  const scan = castNames(project.characters);
  for (const scene of project.scenes) {
    if (scene.paragraphStartIdx >= end || scene.paragraphEndIdx <= start) continue;
    for (const id of new Set(scene.presentCharacters)) {
      const use = result.get(id);
      if (use) use.scenes++;
    }
  }
  const present = new Set<string>();
  for (const identity of project.storyState?.identities ?? []) {
    const i = idToIndex(identity.evidence.paragraphId);
    if (i < start || i >= end) continue;
    const use = result.get(identity.characterId);
    if (identity.presence === 'present') present.add(identity.characterId);
    else if (use && identity.presence === 'mentioned') use.mentioned = true;
  }
  for (const id of present) if (result.has(id)) result.get(id)!.mentioned = false;
  // Only paragraphs covered by an illustration need a complete shot lookup.
  // Avoid evaluating background assets and weather for every line of dialogue.
  const inserts = project.scenes.filter(s=>s.type==='illustration' && (s.image || s.imageArchive.length));
  const lines = new Map<string,Project['dialogueLines'][number]>();
  for (const line of project.dialogueLines) if (!lines.has(line.paragraphId)) lines.set(line.paragraphId,line);
  if (result.size) withTimelineScan(project,()=>{
    for (let i = start; result.size && i < end; i++) {
      const part = project.novel.paragraphs[i];
      if (!part) continue;
      scan(part.text,id=>result.get(id)!.occurrences++);
      const line = lines.get(part.id);
      const parts = compilePresentationSegments(project,part,line ?? null);
      const unresolved = new Set([line?.isInternalThought ? null : line?.speakerId,
        ...(line?.segments ?? []).filter(s=>s.type === 'dialogue').map(s=>s.speakerId)]);
      if (parts.some(s=>s.type === 'dialogue' && s.speakerId)) {
        for (const s of parts) if (s.type === 'dialogue') {
          unresolved.add(s.sourceSpeakerId ?? s.speakerId);
          const actor=portraitActor(project,s,part.start+s.start);
          const use=actor && result.get(actor.id);
          if (use) use.speeches++;
        }
        let from = 0;
        for (const to of renpySourceReadingEnds(part.text)) {
          const at = part.start + from;
          const { speech, actor } = resolvePageSpeech(project, part, parts, at, part.start + to);
          from = to;
          if (!speech?.speakerId || !actor) continue;
          const source = speech.sourceSpeakerId ?? speech.speakerId;
          unresolved.delete(source);
          const use = result.get(actor.id)!;
          if (actor.id !== source && result.has(source)) result.get(source)!.sharedWith = actor.name;
          if (!portraitRevealed(project,actor,at)) { use.hidden++; continue; }
          if (resolvePresentationBackground(project,i,at).intentionalBlank || currentParagraphDarkness(project,i,at) ||
            (inserts.some(s=>s.paragraphStartIdx<=i && i<s.paragraphEndIdx) && resolveVisualFrame(project,i,at).cg.length)) {
            use.hidden++;
            continue;
          }
          use.pages.push(i);
        }
      }
      for (const id of unresolved) if (id) result.get(id)?.issues.push(i);
    }
  });
  if (memo.ranges.size >= 5) memo.ranges.delete(memo.ranges.keys().next().value!);
  memo.ranges.set(key,result);
  return result;
}

// A removed base and its cutout must not orphan variants, a selected manual
// design, an identity link or a previously unrecognized line of speech.

export function idlePortraits(book: Project) {
  const inShots=new Set(book.scenes.flatMap(scene=>[
    ...castForShot(book,scene).map(r=>r.characterId),
    ...[scene.image,...scene.imageArchive].flatMap(a=>a?.meta?.cgReferences?.map(r=>r.ownerId) ?? [])
  ]));
  const usage = portraitDemand(book);
  return book.characters.filter(c => {
    const row = usage.get(c.id)!;
    const meta = c.basePortrait?.meta;
    return !inShots.has(c.id) && !row.pages.length && !row.hidden && !row.issues.length && !row.sharedWith &&
      meta?.status === 'approved' && meta.approvalMode !== 'manual' &&
      (meta.approvalMode === 'reading-plan' || meta.approvedByRepair) &&
      !meta.sourceOverride && c.artDraft === undefined && !c.mergedNames?.length &&
      !c.assetArchive.length && !Object.values(c.expressionPortraits).some(Boolean) &&
      !Object.values(c.posePortraits).some(Boolean) && !Object.values(c.referenceImages).some(Boolean) &&
      !book.scenes.some(s=>s.type==='illustration' && s.presentCharacters.includes(c.id)) &&
      !book.worldBible?.links.some(l=>l.kind==='character' &&
        (l.from.recordId===c.id || l.to.recordId===c.id));
  });
}

export function removeIdlePortraits(book: Project, selected: Character[]) {
  const allowed = new Set(idlePortraits(book));
  if (!selected.length || selected.some(c=>!allowed.has(c))) throw new Error('角色或出场安排已变化，请重新检查。');
  const remove = new Set(selected);
  return { ...book, characters: book.characters.map(c=>remove.has(c) ? { ...c, basePortrait:null } : c) };
}

// Only reorder eligible portraits. Current speakers always precede frequency scores.
export function portraitPriorities(rows: Map<string,PortraitUse>, current: number) {
  let pages=1, speeches=1, mentions=1, scenes=1;
  for (const row of rows.values()) if (row.pages.length) {
    pages=Math.max(pages,row.pages.length);
    speeches=Math.max(speeches,row.speeches);
    mentions=Math.max(mentions,row.occurrences);
    scenes=Math.max(scenes,row.scenes);
  }
  const scores=new Map<string,number>();
  for (const [id,row] of rows) {
    const next=row.pages.find(i=>i>=current);
    const near=next===undefined ? 0 : 15/(1+(next-current)/10);
    const score=35*row.pages.length/pages + 25*row.speeches/speeches +
      20*Math.min(1,row.occurrences/mentions) + near + 5*Math.min(1,row.scenes/scenes);
    scores.set(id,!row.pages.length ? 0 : next===current ? 101 : score);
  }
  return scores;
}
