import type { Project } from './schema';
import { scanRepairPlan, type RepairPlan, type RepairItem } from './repair-plan';
import { gapReviewCandidates } from './scene-timeline';
import { inspectBackgrounds } from './scene-audit';
import { attachCloseups, planCloseups, eventCoverage } from './closeup-plan';

export function repairSummary(plan: RepairPlan) {
  const rows = plan.items.filter(r => plan.needed.has(r.id));
  const valid = rows.filter(r=>r.usable).length;
  const uncertain = plan.smart?.reviewIds.length ?? 0;
  const percentage = rows.length && !(uncertain && valid === rows.length)
    ? Math.floor(100 * valid / rows.length) : null;
  return { total:rows.length, valid, percentage, uncertain,
    manual:rows.filter(r=>r.action==='manual' && !r.usable),
    tasks:plan.items.filter(r=>plan.ids.has(r.id)) };
}

// A saved job can narrow this click, but never expand a previous authorization.
// Only the displayed IDs may be painted, even if the review discovers new settings.
export function smartRepair(book: Project,references=false): RepairPlan {
  const job=book.repairJob;
  const full=book.readingMode==='production' || !book.readingMode;
  const scope=full ? 'all' : 'reading';
  const audit=inspectBackgrounds(book);
  const pending=new Set(audit.pending.map(s=>s.id));
  const extra=(job?.extraBackgrounds ?? []).filter(id=>audit.required.has(id));
  const reviewLeft=(job?.reviewRemaining ?? []).filter(id=>pending.has(id));
  const resume=!!job && (job.remaining.length>0 || reviewLeft.length>0);
  if (resume || extra.length) {
    const only=new Set(resume ? job!.remaining : extra);
    const legacy=!!resume && !job?.smart;
    const plan=scanRepairPlan(book,'all',legacy,legacy,{references,only,readingOnly:!legacy,
      verify:resume && job?.verify,manual:legacy && job?.manual,idle:legacy});
    if (plan.ids.size || reviewLeft.length) return {...plan,smart:{
      resume,expansion:!resume,reviewIds:reviewLeft,beats:0,extra:resume?extra:[]
    }};
    if (resume && extra.length) {
      const more=scanRepairPlan(book,'all',false,false,{only:new Set(extra),readingOnly:true});
      if (more.ids.size) return {...more,smart:{resume:false,expansion:true,reviewIds:[],beats:0,extra:[]}};
    }
  }
  const options={references,readingOnly:true,drawRecovered:true};
  const base=scanRepairPlan(book,scope,false,false,options);
  const {start,end}=base;
  const density=book.closeupDensity ?? 'smart';
  // Only fill evidenced gaps in prepared text. No full-book model call for beat discovery.
  const selection=base.valid && book.readingMode!=='text' && end>start
    ? planCloseups(book,start,end,density) : undefined;
  const beats=selection?.scenes.filter(s=>s.closeupBeat && s.closeupBeat.score>=70) ?? [];
  const keyGaps=selection && eventCoverage(book,selection.events).gaps.length;
  const plan=beats.length ? scanRepairPlan(attachCloseups(book,beats,density),scope,false,false,options) : base;
  const candidates=plan.valid && book.readingMode!=='text' ? gapReviewCandidates(plan.project,start,end) : [];
  if(candidates.length) plan.project={...plan.project,scenes:[...plan.project.scenes,...candidates]};
  const reviewIds=[...audit.pending,...candidates].filter(s=>s.paragraphStartIdx>=start && s.paragraphEndIdx<=end).map(s=>s.id);
  return {...plan,smart:{reviewIds,keyGaps,beats:beats.length,extra:[],resume:false,expansion:false}};
}

export function galleryRepair(book:Project,kind:RepairItem['kind'],optional:boolean,verify:boolean) {
  return scanRepairPlan(book,'all',optional,optional,{kind,manual:optional,idle:optional,verify,
    drawRecovered:true,timeline:false});
}
