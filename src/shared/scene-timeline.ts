import { SceneSchema, type Scene } from './schema';
import { sourcePlace, placeMatches, situatedPlace } from './scene-semantics';
import { directedAt } from './scene-direction';
import { directionIndex, groundedArrivals, withTimelineScan, resolvePresentationBackground, detectedGroundedTransition, currentSettingText, settingProposal, compileSceneTimeline, findSceneReturns, withSceneTimeline, exactSourceQuoteEnd,
  sourceNarrationContains, narrativeFrameRegion, secondaryBackgroundEnd, sceneTransitionOffset } from './presentation-scene';
import { idToIndex } from './novel-parser';
import type { Project } from './schema';

type Issue = { kind: 'mismatch' | 'recover' | 'review' | 'gap' | 'return' | 'unused' | 'seam' | 'switch' | 'restore';
  start: number; end: number; message: string };

// Rejections are untrusted diagnostics, never an authorization to draw.
// Re-derive the layer, range and unique quote from today's source.
function recoveredSettings(book:Project,start:number,end:number,issues:Issue[]) {
  const found:Scene[]=[];
  const direction=directionIndex(book);
  if(direction?.full) return found;
  const occupied=new Set(book.scenes.map(s=>s.id));
  const seen=new Set<string>();
  for(const window of book.storyState?.windows ?? []) for(const report of window.reports) {
    for(const r of report.locationRejections ?? []) {
      if(!r.paragraphId || !r.quote || !r.location || !/^p-\d+$/u.test(r.paragraphId)) continue;
      const i=idToIndex(r.paragraphId);
      if(directedAt(direction,i) || i<start || i>=end || i<window.start || i>=window.end) continue;
      const ref={paragraphId:r.paragraphId,quote:r.quote};
      const at=exactSourceQuoteEnd(book,ref);
      const place=sourcePlace(ref.quote,r.location);
      const key=i+'|'+r.location;
      if (seen.has(key) || [...book.scenes,...found].some(s=>s.type==='background' &&
        s.paragraphStartIdx<=i && i<s.paragraphEndIdx && (placeMatches(s,r.location!) ||
        s.evidenceRefs.some(e=>e.paragraphId===ref.paragraphId && e.quote===ref.quote)))) continue;
      const failed=()=>issues.push({kind:'review',start:i,end:i+1,message:'地点提案「'+r.location+'」未通过原文复核，保留原图'});
      if (!place || at===null || !['invalid_format','location_not_in_quote'].includes(r.code)) { failed(); continue; }
      const part=book.novel.paragraphs[i];
      const frame=narrativeFrameRegion(book,i,at) ?? 'current';
      if (frame==='mentioned' || !sourceNarrationContains(part.text,r.quote,at-part.start) ||
          !situatedPlace(part.text,at-part.start,r.quote,place) ||
          (r.through && !/^p-\d+$/u.test(r.through))) { failed(); continue; }
      const last=r.through?idToIndex(r.through):i;
      if (last<i || last>=end || last>=window.end || !book.novel.paragraphs[last]) { failed(); continue; }
      const stop=frame==='current'?last+1:secondaryBackgroundEnd(book,i,last,at,frame);
      let n=i*1000+950;
      while(occupied.has('scene-'+n)) n++;
      const scene=SceneSchema.parse({id:'scene-'+n,paragraphStartIdx:i,paragraphEndIdx:stop,
        location:place,locationCanonicalName:place,narrativeFrame:frame,summary:place,
        evidenceRefs:[ref],recoveredLocation:true});
      if (frame==='current' && sceneTransitionOffset(book,scene)===null) { failed(); continue; }
      occupied.add(scene.id);
      seen.add(key);
      found.push(scene);
      issues.push({kind:'recover',start:i,end:stop,message:'可从原文恢复「'+place+'」'});
    }
  }
  for(const scene of missingSettings(book,start,end,[...book.scenes,...found])) {
    found.push(scene);
    issues.push({kind:'recover',start:scene.paragraphStartIdx,end:scene.paragraphEndIdx,
      message:'原文确认到达「'+scene.location+'」，可补写提示词和背景'});
  }
  return found;
}

// Only fill a physical gap with a verified arrival in the authorized window.
// Preserve existing records (including declined drafts), chapter boundaries,
// deliberate darkness, and explicit returns to a previously established place.
export function missingSettings(book:Project,start:number,end:number,existing=book.scenes,preparing=false) {
  if(book.readingMode==='text' || start>=end) return [];
  const direction=directionIndex(book);
  if(direction?.full) return [];
  const arrivals=groundedArrivals(book).filter(a=>a.index>=start && a.index<end && !directedAt(direction,a.index));
  if(!arrivals.length) return [];
  const places=existing.filter(s=>s.type==='background');
  const ids=new Set(existing.map(s=>s.id));
  const chapters=new Set(book.novel.chapters.map(c=>c.paragraphStartIdx));
  const found:Scene[]=[];
  return withTimelineScan(book,()=>{
    const links=new Set(findSceneReturns(book,start,end).map(l=>l.evidence.paragraphId));
    for(const [n,event] of arrivals.entries()) {
      const {index:i,offset,evidence,place}=event;
      if(place.length<2 || links.has(evidence.paragraphId)) continue;
      const analyzed=book.analysisHistory.find(h=>h.success && h.chunkStartIdx<=i && i<h.chunkEndIdx);
      if(!preparing && !analyzed && !(book.readingPlan.status==='approved' &&
          book.readingPlan.startIdx<=i && i<book.readingPlan.endIdx)) continue;
      const scope=resolvePresentationBackground(book,i,offset);
      if(scope.scene || scope.intentionalBlank || places.some(s=>s.paragraphStartIdx<=i && i<s.paragraphEndIdx &&
        (s.paragraphStartIdx===i || s.locationAuthority==='manual' || placeMatches(s,place) ||
          s.evidenceRefs.some(r=>r.paragraphId===evidence.paragraphId && r.quote===evidence.quote)))) continue;
      let stop=i+1;
      const bound=Math.min(end,i+20,arrivals[n+1]?.index ?? end,preparing ? end : analyzed?.chunkEndIdx ?? end);
      while(stop<bound) {
        const next=resolvePresentationBackground(book,stop);
        const frame=narrativeFrameRegion(book,stop);
        const text=book.novel.paragraphs[stop].text;
        if(chapters.has(stop) || next.scene || next.intentionalBlank || detectedGroundedTransition(text) ||
            (frame && frame!=='mentioned') || /^\s*(?:次日|翌日|第二天|数日后|一夜过去)/u.test(text)) break;
        stop++;
      }
      // No visible reading page between this arrival and the next one.
      if(stop===i+1 && !arrivals[n+1] && stop===book.novel.paragraphs.length &&
          offset>=book.novel.paragraphs[i].end) continue;
      let number=i*1000+970;
      while(ids.has('scene-'+number)) number++;
      const scene=SceneSchema.parse({id:'scene-'+number,paragraphStartIdx:i,paragraphEndIdx:stop,
        location:place,locationCanonicalName:place,narrativeFrame:'current',settingRole:'establish',
        summary:place,evidenceRefs:[evidence],recoveredLocation:true});
      ids.add(scene.id);
      found.push(scene);
    }
    return found;
  });
}

// For unresolved long gaps, propose a short verbatim environmental clause for
// independent text review. These are staged only for a new one-click repair.
// A place that merely appears in someone's speech is never a candidate.
export function gapReviewCandidates(book:Project,start:number,end:number) {
  const result:Scene[]=[];
  const ids=new Set(book.scenes.map(s=>s.id));
  const existing=book.scenes.filter(s=>s.type==='background');
  const names=/(?:石屋|石室|山洞|洞穴|通道|隧道|墓室|密室|大殿|宫殿|大厅|走廊|院子|帐篷|古城|营地|山谷|森林|树林|沙漠|草原|车厢|车站|教室|办公室|会议室|病房|寝室|宿舍|房间|厨房|仓库|停车场|桥下)(?=里面|之中|里|内|中|的(?:墙|地面|角落|尽头|入口|天花板))/u;
  const chapters=book.novel.chapters.map(c=>c.paragraphStartIdx);
  const proposed=new Set<string>();
  for(const span of compileSceneTimeline(book).spans) {
    if(span.directed || span.kind!=='unknown' || span.frame!=='current' || span.setting) continue;
    const first=Math.max(start,span.from),last=Math.min(end,span.to);
    if(last-first<6) continue;
    for(let i=first;i<last;i++) {
      const p=book.novel.paragraphs[i];
      if(!names.test(p.text) || !book.analysisHistory.some(h=>h.success && h.chunkStartIdx<=i && i<h.chunkEndIdx)) continue;
      const text=currentSettingText(p.text);
      const clause=text.split(/[。！？；，,\n]/u).map(s=>s.trim()).find(s=>s.length<=96 && names.test(s));
      if(!clause || /(?:好像|听说|听见|传说|计划|曾经|想要|要去|听到|看向|望向|好比|不像|似乎|仿佛|地图|远处|据说|想起)/u.test(clause)) continue;
      const place=names.exec(clause)![0];
      const key=span.start+'|'+place;
      if(proposed.has(key)) continue;
      const ref={paragraphId:p.id,quote:clause};
      const at=exactSourceQuoteEnd(book,ref);
      if(!at || at-clause.length<span.start || at>=span.end || narrativeFrameRegion(book,i,at)) continue;
      if(existing.some(s=>s.coverageReview && s.location===place &&
          s.paragraphStartIdx>=first && s.paragraphStartIdx<last)) continue;
      if(existing.some(s=>s.paragraphStartIdx<=i && i<s.paragraphEndIdx &&
         (s.locationAuthority==='manual' || s.location.includes(place) || s.paragraphStartIdx===i))) continue;
      let n=i*1000+990;
      while(ids.has('scene-'+n)) n++;
      const stop=Math.min(last,chapters.find(c=>c>i) ?? last,i+16);
      const scene=SceneSchema.parse({id:'scene-'+n,paragraphStartIdx:i,paragraphEndIdx:stop,location:place,
        summary:place,narrativeFrame:'current',settingRole:'establish',coverageReview:true,
        evidenceRefs:[ref],recoveredLocation:true});
      if(settingProposal(book,scene)?.verdict!=='review') continue;
      ids.add(scene.id);
      proposed.add(key);
      result.push(scene);
      // At most one proposal per 16 paragraphs, even in very long gaps.
      i=stop-1;
    }
  }
  return result;
}

export function inspectTimeline(project: Project, start = 0, end = project.novel.paragraphs.length) {
  const index = compileSceneTimeline(project);
  const links = findSceneReturns(project, start, end);
  const issues: Issue[] = [];
  const recoveries=recoveredSettings(project,start,end,issues);
  const scenes = new Map(project.scenes.map(s => [s.id, s]));
  const linked = new Set(index.spans.map(s => s.sceneId));
  const seams = new Set(index.windows.map(w => w.start));
  for (const link of links) {
    const i = idToIndex(link.evidence.paragraphId);
    issues.push({ kind: 'return', start: i, end: i + 1, message: '可恢复到「' + scenes.get(link.sceneId)?.location + '」' });
  }
  for (const [n, s] of index.spans.entries()) {
    if (s.to <= start || s.from >= end) continue;
    const from = Math.max(s.from, start), to = Math.min(s.to, end);
    const prev = index.spans[n - 1];
    if (s.directed && s.kind==='unknown') {
      issues.push({kind:'gap',start:from,end:to,message:'模型复核后仍未定场 · '+s.reason});
    } else if (s.setting && !s.sceneId) {
      issues.push({kind:'mismatch',start:from,end:to,message:'原文定位「'+s.setting.place+'」，已阻止沿用不符背景' +
        (s.setting.near ? '，可核对邻近地点「'+s.setting.near+'」' : '')});
    } else if (s.kind==='unknown' && s.frame!=='current' && prev?.sceneId && s.reason?.includes('叙事仍在')) {
      issues.push({kind:'restore',start:from,end:to,message:'临时背景已结束，原文仍在同一叙事层，已阻止提前回切'});
    } else if (s.kind === 'unknown' && s.frame === 'current') {
      const seam = seams.has(s.from) && !!prev?.sceneId;
      const restore = prev?.kind === 'insert' && !!prev.returnTo;
      if (to - from >= 8 || seam || restore) {
        issues.push({ kind: restore ? 'restore' : seam ? 'seam' : 'gap', start: from, end: to,
          message: (restore ? '临时场景结束后地点未确认' : seam ? '分析窗口交界处地点未确认' : '连续多段地点未确认') +
            (s.reason ? ' · ' + s.reason : '') });
      }
    }
    const earlier = index.spans[n - 2];
    if (s.sceneId && s.frame === 'current' && earlier?.sceneId === s.sceneId && prev?.sceneId &&
        prev.frame === 'current' && prev.kind !== 'insert' && prev.to - prev.from <= 1 && prev.sceneId !== s.sceneId) {
      issues.push({ kind: 'switch', start: from, end: to, message: '短时间内切换后返回原地点，请核对' });
    }
  }
  // This is a diagnostic, never an instruction to regenerate an approved image.
  for (const scene of project.scenes) {
    if (scene.type !== 'background' || !scene.image || scene.narrativeFrame === 'mentioned' ||
        scene.locationAuthority === 'manual' || linked.has(scene.id) ||
        scene.paragraphEndIdx <= start || scene.paragraphStartIdx >= end ||
        project.visualShots?.some(shot => shot.sceneId === scene.id)) continue;
    issues.push({ kind: 'unused', start: Math.max(start, scene.paragraphStartIdx),
      end: Math.min(end, scene.paragraphEndIdx), message: '「' + scene.location + '」已有图片，未直接关联场景，保留画廊素材' });
  }
  return { links, issues, recoveries, fixes:links.length+recoveries.length, windows: index.windows.length, spans: index.spans.length };
}

// Re-evaluate against the current project. No model calls, generation approvals,
// image edits or changes to the source and reader position.
export function repairTimeline(project: Project, start: number, end: number) {
  const links = findSceneReturns(project, start, end);
  const recovered = recoveredSettings(project,start,end,[]);
  if (!links.length && !recovered.length) return withSceneTimeline(project);
  const replaced = new Set(links.map(link => link.evidence.paragraphId));
  const kept = (project.sceneReturns ?? []).filter(link => !replaced.has(link.evidence.paragraphId));
  const plan = project.readingPlan;
  const added = recovered.filter(s=>s.paragraphStartIdx<plan.endIdx && s.paragraphEndIdx>plan.startIdx).map(s=>s.id);
  return withSceneTimeline({ ...project,
    ...(links.length ? {sceneReturns:[...kept,...links]} : {}),
    ...(recovered.length ? {scenes:[...project.scenes,...recovered]} : {}),
    ...(added.length && plan.status==='approved' ? {readingPlan:{...plan,
      deferredSceneIds:[...new Set([...(plan.deferredSceneIds??[]),...added])]}} : {}) });
}
