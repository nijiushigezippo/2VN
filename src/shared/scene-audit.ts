import type { Project, Scene } from './schema';
import { duplicateSettings } from './scene-admission';
import { directedAt } from './scene-direction';
import { directionIndex, compileSceneTimeline, settingProposal, timelineAt, withSceneTimeline } from './presentation-scene';
import { requiredReadingBackgrounds } from './reading-flow';
import { getReadableSceneImage } from './visual-workflow';

export type SettingDecision = NonNullable<Scene['settingReview']> & {id:string};
export type SceneReviewResult = { decisions:SettingDecision[]; skipped:number };
export const REVIEW_BATCH_SIZE=10;

export function inspectBackgrounds(book:Project) {
  const backgrounds=book.scenes.filter(s=>s.type==='background');
  const index=compileSceneTimeline(book);
  const directed=directionIndex(book);
  const duplicates=duplicateSettings(backgrounds,book.novel.paragraphs);
  for(const id of directed?.ids ?? []) duplicates.delete(id);
  const required=new Set(requiredReadingBackgrounds(book,0,book.novel.paragraphs.length).map(s=>s.id));
  const images=new Set(backgrounds.filter(s=>!s.imageReplacementReviewRequired && getReadableSceneImage(book,s)).map(s=>s.id));
  const pending:Scene[]=[];
  const reasons=new Map<string,string>();
  const counts=new Map<string,number>();
  let eligible=0, covered=0, assigned=0;
  for (const p of book.novel.paragraphs) {
    if (!p.text.trim()) continue;
    const span=timelineAt(index,Math.max(p.start,p.end-1));
    if (span?.kind==='blank') continue;
    eligible++;
    if (!span?.sceneId) continue;
    assigned++;
    counts.set(span.sceneId,(counts.get(span.sceneId)??0)+1);
    if(images.has(span.sceneId)) covered++;
  }
  for(const s of backgrounds) {
    const planned=directedAt(directed,s.paragraphStartIdx);
    const proposal=planned ? undefined : settingProposal(book,s);
    const owner=duplicates.get(s.id);
    let reason:string;
    if(required.has(s.id)) {
      const count=counts.get(s.id) ?? 0;
      reason=(count ? '关联 '+count+' 段' : '短时转场') + (images.has(s.id) ? ' · 已有背景' :
        s.image ? ' · 原图待核对' : s.promptRepairFailed ? ' · 提示词复核失败' :
        s.promptStatus==='rejected' ? ' · 已拒绝' : !s.prompt.trim() ? ' · 待补提示词' : ' · 待补图');
    } else if(planned) reason='未选作阅读背景 · 保留在画廊';
    else if(owner) reason='同一处地点 · 使用「'+owner.location+'」';
    else if((s.narrativeFrame==='mentioned' && !proposal) || proposal?.reviewed==='mention') reason='仅提及 · 不切换背景';
    else if(proposal?.verdict==='review' && !proposal.reviewed && !s.image && s.promptStatus==='unreviewed' && proposal.evidence.quote.length<=320 && s.location.length<=100 &&
        !s.backgroundPromptOverride && s.artDraft===undefined && !s.imageReplacementReviewRequired) {
      pending.push(s);
      reason='地点待核对 · 可用 AI 复核';
    } else reason='未确认转场 · 保留在画廊';
    reasons.set(s.id,reason);
  }
  return {required,duplicates,pending,reasons,counts,eligible,covered,assigned,
    missing: backgrounds.filter(s=>required.has(s.id) && !images.has(s.id)).length};
}

// A review changes routing only. Do not approve prompts, reset progress, or
// authorize a new image request when updating an already confirmed book.
export function applySceneReview(book:Project, decisions:SettingDecision[]) {
  const audit=inspectBackgrounds(book);
  const proposals=new Map(audit.pending.map(s=>[s.id,s]));
  const accepted=new Map<string,Scene['settingReview']>();
  for(const {id,verdict,location,evidence} of decisions) {
    const scene=proposals.get(id);
    const ref=scene && settingProposal(book,scene)?.evidence;
    if (!ref || !scene || accepted.has(id) || location!==scene.location ||
        ref.paragraphId!==evidence.paragraphId || ref.quote!==evidence.quote ||
        (verdict!=='place' && verdict!=='mention')) throw new Error('场景或引文已变化，请重新复核。');
    accepted.set(id,{verdict,location,evidence:ref});
  }
  if(!accepted.size) return book;
  const scenes=book.scenes.map(s=>{
    const review=accepted.get(s.id);
    return review ? {...s,settingReview:review,
      narrativeFrame:review.verdict==='place' ? 'current' as const : s.narrativeFrame} : s;
  });
  const plan=book.readingPlan;
  const next={...book,scenes};
  if(plan.status==='approved') {
    const added=requiredReadingBackgrounds(next,plan.startIdx,plan.endIdx)
      .filter(s=>!audit.required.has(s.id) && plan.sceneVersions[s.id]===undefined).map(s=>s.id);
    if(added.length) next.readingPlan={...plan,deferredSceneIds:[...new Set([...(plan.deferredSceneIds??[]),...added])]};
  }
  return withSceneTimeline(next);
}
