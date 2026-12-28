import { referenceRoles } from './cg-references';
import { duplicateSettings } from './scene-admission';
import { portraitPriorities, portraitDemand, useReason } from './portrait-demand';
import { inspectTimeline, repairTimeline } from './scene-timeline';
import type { CharacterPromptRetryResult, ImageGenerateResult, ScenePromptRetryResult } from './bridge';
import type { Character, Project, Scene } from './schema';
import { idToIndex } from './novel-parser';
import { directionIndex, exactSourceQuoteEnd } from './presentation-scene';
import { characterPortraitDescription } from './reading-quality';
import { applyGeneratedAsset, approveCharacterDesign, confirmCharacterAsset, confirmSceneAsset,
  getGenerationBlockReason, getReadableSceneImage, getScenePromptBlockReason, resolveApprovedBase } from './visual-workflow';
import { recoverPortraitDrafts } from './portrait-repair';
import { applyCharacterPromptRetry, readingCharacterProblem, type ScheduledArt, hasApprovedReadingPlan,
  READING_QUEUE_DEFAULT_PARAGRAPHS, continuousFullArt, readingReviewFingerprint, requiredReadingBackgrounds,
  selectReadingCharacters } from './reading-flow';
import { applyReviewedPrompt } from './scene-repair';
import { sceneBackgroundKeyDigest } from './scene-environment';
import { isValidDataImageUrl } from './url-utils';

export type RepairScope = 'reading' | 'approved' | 'all';
type Kind = 'portrait' | 'background' | 'illustration';
export type RepairItem = {
  id: string; name: string; kind: Kind; action: 'complete' | 'prompt' | 'image' | 'manual' | 'outside';
  usable?: boolean; deferred?: boolean; reason: string; empty: boolean; missing: boolean;
};
type Options = { references?:boolean; readingOnly?: boolean; kind?:Kind; backgroundsOnly?:boolean; drawRecovered?:boolean; idle?: boolean; promptsOnly?: boolean; timeline?: boolean; manual?: boolean; only?: ReadonlySet<string>; verify?: boolean };
export function needsSceneEvidence(book: Project, scene: Scene) {
  return !scene.evidenceRefs.some(ref => {
    const i = idToIndex(ref.paragraphId);
    return i >= scene.paragraphStartIdx && i < scene.paragraphEndIdx && exactSourceQuoteEnd(book, ref) !== null;
  });
}

function protectedReason(row: Character | Scene) {
  const status = 'visualDesign' in row ? row.visualDesign.status : row.promptStatus;
  if (status === 'rejected') return '已明确拒绝，请先修改并确认';
  if (row.artDraft !== undefined || status === 'edited' || ('visualDesign' in row ? row.prompt.trim() : row.backgroundPromptOverride))
    return '存在手工稿，请在素材详情中确认';
  if ('imageReplacementReviewRequired' in row && row.imageReplacementReviewRequired) return '请先确认原图替换';
  return '';
}

export function usablePicture(book: Project, row: Character | Scene) {
  const asset = 'visualDesign' in row ? resolveApprovedBase(book,row) : getReadableSceneImage(book,row);
  return !!asset && isValidDataImageUrl(asset.dataUrl);
}

// Count every gallery row before applying scope, evidence and edit protections.
// Repair consent is per batch and independent of the reader's scheduling rules.
export function scanRepairPlan(source: Project, scope: RepairScope, includeMentions = false, includeGallery = true,
  options: Options = {}) {
  const plan = source.readingPlan;
  const length = source.novel.paragraphs.length;
  const valid = hasApprovedReadingPlan(source);
  const bounded = plan.endIdx > plan.startIdx && plan.endIdx <= length && scope !== 'all';
  const start = bounded ? plan.startIdx : 0;
  const limit = bounded ? plan.endIdx : length;
  const end = scope !== 'reading' || continuousFullArt(source) || source.readingMode === 'production' ? limit :
    Math.min(limit, Math.max(start,source.readingProgress.paragraphIdx) + READING_QUEUE_DEFAULT_PARAGRAPHS);
  const items: RepairItem[] = [];
  const ids = new Set<string>(), prompts = new Set<string>(), checks = new Set<string>();
  const gallery = new Set<string>(), mentioned = new Map<string,number>();
  const candidates: {id:string; name:string}[] = [], locations: string[] = [], manual: string[] = [];
  const globalBlock = source.readingMode === 'text' ? '仅原文模式不作画' :
    source.visualStyle.status !== 'approved' ? '请先确认全书风格' : '';
  const reviews = source.storyState?.bookPreparation?.visualReviews;
  const references = new Map<string,number>(), mentions = new Map<string,number>();
  const mentionedAnywhere = new Set<string>();
  for (const row of source.storyState?.identities ?? []) {
    if (row.presence === 'unknown' || exactSourceQuoteEnd(source,row.evidence) === null) continue;
    const index = idToIndex(row.evidence.paragraphId);
    if (row.presence === 'mentioned') mentionedAnywhere.add(row.characterId);
    const map = row.presence === 'present' ? references : mentions;
    if (map === references || (index >= start && index < end))
      map.set(row.characterId, Math.min(index + 1,map.get(row.characterId) ?? Infinity));
  }
  const idle: string[] = [];
  const uses = portraitDemand(source,start,end);
  const leads = new Set(options.references ? source.scenes.flatMap(scene=>
    scene.closeup && scene.type==='illustration' && scene.paragraphStartIdx>=start && scene.paragraphEndIdx<=end &&
    !usablePicture(source,scene) && !protectedReason(scene) && !scene.imageReplacementReviewRequired
      ? referenceRoles(source,scene).filter(r=>r.importance==='primary').map(r=>r.characterId) : []) : []);
  const requiredActor=(id:string)=>!!uses.get(id)?.pages.length || leads.has(id);
  const cast = new Set(start < end ? selectReadingCharacters(source,start,end).map(c=>c.id) : []);
  const timeline = inspectTimeline(source, start, end);
  const fixTimeline = !options.only && options.timeline !== false && timeline.fixes > 0;
  const stagedSource = fixTimeline ? repairTimeline(source,start,end) : source;
  const required = new Set(start < end ? requiredReadingBackgrounds(stagedSource,start,end).map(s=>s.id) : []);
  const project = {...stagedSource, characters:source.characters.slice(), scenes:stagedSource.scenes.slice()};
  const duplicates=duplicateSettings(stagedSource.scenes,stagedSource.novel.paragraphs);
  const planned=directionIndex(stagedSource)?.ids;
  for(const id of planned ?? []) duplicates.delete(id);
  const recovered:string[]=[];
  const mode = (item: RepairItem, action: RepairItem['action'], reason: string) => {
    item.action = action;
    item.reason = reason;
    if (action === 'image' || action === 'prompt') {
      ids.add(item.id);
      if (action === 'prompt') prompts.add(item.id);
    }
  };
  const needed = new Set<string>();
  const rows = [...source.characters,...stagedSource.scenes];
  for (const [index,row] of rows.entries()) {
    const role = 'visualDesign' in row;
    const id = row.id;
    const name = role ? row.name : (row.closeupFocus || row.location || row.summary || id);
    const picture = role ? row.basePortrait : row.image;
    const empty = !(role ? characterPortraitDescription(row.visualDesign) : row.prompt.trim());
    const item: RepairItem = {id,name,kind:role?'portrait':row.type,empty,missing:!picture,action:'complete',reason:''};
    items.push(item);
    const inScope = role ? requiredActor(id) :
      row.paragraphStartIdx>=start && row.paragraphEndIdx<=end &&
      (row.type==='background' ? required.has(id) && !duplicates.has(id) : !!row.closeup);
    if (inScope) needed.add(id);
    const excluded = (options.readingOnly && !inScope) || (options.kind && options.kind!==item.kind);
    if (role && row.readingRole?.photo) {
      item.usable=true;
      item.missing=false;
      mode(item,'complete','正在使用个人形象');
      continue;
    }
    if (usablePicture(source,row)) {
      item.usable = true;
      item.missing = false;
      if (empty) mode(item,'manual','已有可用图片但缺少描述，请核对原图后再编辑');
      continue;
    }
    if (excluded) { mode(item,'outside','无需本次修复'); continue; }
    if (options.readingOnly && !role && row.locationAuthority==='manual' && !row.recoveredLocation) {
      mode(item,'manual','手工创建的场景，保留原稿'); continue;
    }
    if (options.backgroundsOnly && !options.only && item.kind!=='background') {
      mode(item,'outside','仅修复场景背景'); continue;
    }
    if (picture) { mode(item,'manual','已有图片待确认、版本过期或不可用，请核对原图'); continue; }
    if(!role && !planned?.has(id) && row.coverageReview && row.settingReview?.verdict!=='place') {
      mode(item,'outside','待原文核对的补景提案'); continue;
    }
    const protectedRow = protectedReason(row);
    if (protectedRow || globalBlock) { mode(item,'manual',protectedRow || globalBlock); continue; }
    const first = references.get(id);
    const mention = first === undefined ? mentions.get(id) : undefined;
    const outsideCast = !cast.has(id) && !mention && (!!first || mentionedAnywhere.has(id));
    if (role ? outsideCast :
        row.paragraphStartIdx < start || row.paragraphEndIdx > end) {
      mode(item,'outside','不在所选段落范围内'); continue;
    }
    const owner=duplicates.get(id);
    if (!role && owner && !options.only) {
      mode(item,'outside','相同原文地点已归入「'+owner.location+'」，不重复作画'); continue;
    }
    if (!role && row.recoveredLocation && !options.only) {
      recovered.push(name);
      if(!options.drawRecovered) {mode(item,'outside','仅恢复地点，尚未授权为新地点作画');continue;}
    }
    const evidence = role ? !!mention || (!!first && first > start && first <= end) : !needsSceneEvidence(stagedSource,row);
    const status = role ? row.visualDesign.status : row.promptStatus;
    const issue = role ? readingCharacterProblem(source,row,start,end)?.reason : getScenePromptBlockReason(stagedSource,id);
    const fingerprint = !empty && !issue && reviews?.[id] && (role || row.type === 'background')
      ? readingReviewFingerprint(source,role?'design':'environment',id) : undefined;
    const verified = !!fingerprint && reviews?.[id] === fingerprint;
    const staleReview = !!reviews?.[id] && (role || row.type === 'background') && !verified;
    const ready = !empty && !issue && (status === 'approved' || verified) &&
      !(role && row.visualDesign.pendingPortraitReview);
    const authorized = role ? cast.has(id) && plan.designVersions[id] === row.visualDesign.version
      : row.type === 'background' ? plan.sceneVersions[id] === row.promptVersion : plan.closeupVersions?.[id] === row.promptVersion;
    if (!evidence && !(valid && authorized && ready && !options.verify && !staleReview)) {
      mode(item,'manual','缺少范围内可核对的原文依据，请核对段落'); continue;
    }
    if (role && mention && requiredActor(id)) {
      // A verified line now needs the image. Retain the earlier evidence cutoff.
      mentioned.set(id,mention);
    } else if (role && mention) {
      candidates.push({id,name});
      if (!includeMentions) { item.deferred = true; mode(item,'outside','未选择仅提及角色'); continue; }
      mentioned.set(id,mention);
    } else if (role) {
      const demand = uses.get(id)!;
      if (!requiredActor(id)) {
        idle.push(name);
        if (!options.idle) {
          item.deferred = true;
          mode(item, 'outside', '暂不作画 · ' + useReason(demand));
          continue;
        }
      }
    }
    if (!role && row.type === 'background' && !required.has(id)) {
      locations.push(name);
      if (!includeGallery) { mode(item,'outside','未选择非转场背景'); continue; }
      gallery.add(id);
    }
    if (!role && ((row.type === 'illustration' && !row.closeup) || (row.locationAuthority === 'manual' && !authorized))) {
      manual.push(name);
      if (!options.manual) { mode(item,'manual','手工创建，须勾选后才可补图'); continue; }
    }
    if (options.only && !options.only.has(id)) { mode(item,'outside','不在上次未完成任务内'); continue; }
    if (ready) {
      if (status !== 'approved') {
        if (role) project.characters[index] = {...row,visualDesign:{...row.visualDesign,status:'approved'}};
        else project.scenes[index-source.characters.length] = {...row,promptStatus:'approved'};
      }
      if (options.verify || staleReview) checks.add(id);
      mode(item,'image',checks.has(id) ? '先复核已有提示词' : '提示词通过本地检查');
    } else {
      if (!role && row.promptRepairFailed) project.scenes[index-source.characters.length] = {...row,promptRepairFailed:undefined};
      mode(item,'prompt',empty ? '缺少提示词' : issue || '提示词须重新生成并核对');
    }
  }
  // Keep a local placeholder for legacy portrait recovery, never as an approval.
  const staged = recoverPortraitDrafts(project,prompts);
  project.characters = staged.characters.map((c,i)=>prompts.has(c.id)?c:project.characters[i]);
  const count = (kind:Kind) => items.filter(row=>row.kind===kind && ids.has(row.id)).length;
  const skipped = items.filter(row=>row.action==='manual').map(row=>row.name+'（'+row.reason+'）');
  return { project, references:!!options.references, scope, start, end, needed, timeline, fixTimeline, recovered, promptsOnly:!!options.promptsOnly, ids, prompts, checks, items, valid, manual, idle, mentioned, candidates, gallery, locations,
    portraits:count('portrait'), backgrounds:count('background'), illustrations:count('illustration'),
    skipped, excluded:skipped.length, includeMentions,includeGallery,includeManual:!!options.manual,verify:!!options.verify };
}
export type RepairPlan = ReturnType<typeof scanRepairPlan> & {
  smart?: { reviewIds:string[]; extra:string[]; beats:number; keyGaps?:number; resume:boolean; expansion:boolean };
};

// Use the confirmed set, never rebuild it from newly discovered or edited rows.
export function repairRow(book: Project, id: string) {
  return book.characters.find(c=>c.id===id) ?? book.scenes.find(s=>s.id===id);
}

export function canRepairRow(book: Project, plan: RepairPlan, row: Character | Scene) {
  return book.id === plan.project.id && book.novel === plan.project.novel &&
    book.visualStyle === plan.project.visualStyle && book.worldBible === plan.project.worldBible &&
    book.storyState?.identities === plan.project.storyState?.identities && plan.ids.has(row.id) &&
    !(('visualDesign' in row) ? row.basePortrait || row.readingRole?.photo : row.image) && !protectedReason(row);
}

export function applyRepairPortrait(book: Project, plan: RepairPlan, result: CharacterPromptRetryResult) {
  const id = result.proposal.characterId;
  const row = book.characters.find(c=>c.id===id);
  if (!row || !canRepairRow(book,plan,row) || !plan.prompts.has(id) || !plan.project.characters.includes(row))
    throw new Error('角色或修复范围已变更。');
  if (!result.sourceReviewed || result.proposal.design.pendingPortraitReview)
    throw new Error('立绘提示词未通过原文核对，已跳过本次作画。');
  const next = applyCharacterPromptRetry(book,{...result,appearanceBefore:plan.mentioned.get(id) ?? result.appearanceBefore});
  const character = next.characters.find(c=>c.id===id)!;
  const problem = readingCharacterProblem(next,character,plan.start,plan.end);
  if (problem) throw new Error(problem.reason);
  const approved = approveCharacterDesign(next,id);
  if (plan.valid && book.readingPlan.designVersions[id] !== undefined)
    approved.readingPlan = {...book.readingPlan,designVersions:{...book.readingPlan.designVersions,[id]:character.visualDesign.version}};
  return approved;
}

export function applyRepairScene(book: Project, plan: RepairPlan, result: ScenePromptRetryResult) {
  const id = result.scene.id;
  const row = book.scenes.find(s=>s.id===id);
  if (!row || !canRepairRow(book,plan,row) || !plan.prompts.has(id) || !plan.project.scenes.includes(row))
    throw new Error('场景或修复范围已变更。');
  if (result.repairFailed) throw new Error(result.scene.closeupBeat?.issue || '画面提示词未通过复核，已跳过本次作画。');
  const next = applyReviewedPrompt(book,row,result);
  const previous = book.readingPlan;
  if (!plan.valid || plan.gallery.has(id) || (row.type==='illustration' && !row.closeup) ||
      (!previous.deferredSceneIds?.includes(id) && previous.sceneVersions[id]===undefined &&
       previous.closeupVersions?.[id]===undefined)) return next;
  const updated = next.scenes.find(s=>s.id===id)!;
  const deferred = previous.deferredSceneIds?.filter(value=>value!==id);
  next.readingPlan = {...previous,deferredSceneIds:deferred?.length ? deferred : undefined,
    ...(row.type==='background' ? {
      sceneVersions:{...previous.sceneVersions,[id]:updated.promptVersion},
      sceneKeys:{...previous.sceneKeys,[id]:sceneBackgroundKeyDigest(updated)}
    } : {closeupVersions:{...previous.closeupVersions,[id]:updated.promptVersion}})};
  return next;
}

export function repairSchedule(book: Project, plan: RepairPlan): ScheduledArt[] {
  const queue: ScheduledArt[] = [];
  const scores=portraitPriorities(portraitDemand(book,plan.start,plan.end),book.readingProgress.paragraphIdx);
  const actors=book.characters.slice().sort((a,b)=>scores.get(b.id)!-scores.get(a.id)!);
  const scenes=plan.references ? book.scenes.slice().sort((a,b)=>Number(a.type==='illustration')-Number(b.type==='illustration')) : book.scenes;
  for (const row of [...actors,...scenes]) {
    if (!canRepairRow(book,plan,row)) continue;
    const type = 'visualDesign' in row ? 'character' : 'scene';
    const target = {type,id:row.id,kind:'base'} as const;
    if (plan.prompts.has(row.id) && row === repairRow(plan.project,row.id)) continue;
    if (!getGenerationBlockReason(book,target)) queue.push({target,zone:'backlog'});
  }
  return queue;
}

export function acceptRepairImage(book: Project, plan: RepairPlan, result: ImageGenerateResult) {
  const id = result.targetId;
  const row = repairRow(book,id);
  if (!row || !canRepairRow(book,plan,row) || (plan.prompts.has(id) && repairRow(plan.project,id) === row))
    throw new Error('素材或修复范围已变更。');
  const portrait = 'visualDesign' in row;
  const target = {type:portrait?'character':'scene',id,kind:'base'} as const;
  const reason = getGenerationBlockReason(book,target);
  if (reason) throw new Error(reason);
  const next = applyGeneratedAsset(book,target,result);
  const approved = portrait ? confirmCharacterAsset(next,id,'base') : confirmSceneAsset(next,id);
  const updated = repairRow(approved,id)!;
  const asset = 'visualDesign' in updated ? updated.basePortrait : updated.image;
  if (!asset?.meta || !usablePicture(approved,updated)) throw new Error('返回图片未通过可用性检查。');
  asset.meta.approvedByRepair = true;
  return approved;
}

export function remainingRepairs(project: Project, ids: Set<string>) {
  return ids.size - [...project.characters,...project.scenes].filter(row=>ids.has(row.id) && usablePicture(project,row)).length;
}
