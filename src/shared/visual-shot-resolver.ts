import { nearbyCompatible, placeMatches, oppositePlace } from './scene-semantics';
import { renpySourceReadingEnds } from './reading-pages';
import { detectNarrativeAtmosphere, assetRevealDecision, backgroundSceneRelevance, resolveBackgroundPresentation,
  type BackgroundPresentationCandidate } from './background-presentation';
import { idToIndex } from './novel-parser';
import { sourcePresentationSpans } from './novel-presentation';
import { compileSceneTimeline, timelineAt, groundedNarrativeText, frameAt, detectedGroundedTransition, exactSourceQuoteEnd, narrativeFrameRegion, presentationSceneFrame, sceneNarrativeFrame, sourceNarrativeCue } from './presentation-scene';
import type { Project, Scene, VisualAsset, VisualShot } from './schema';
import { getApprovedSceneImages } from './visual-workflow';
import { isValidDataImageUrl } from './url-utils';
import { visualShotPosition } from './visual-shot';
import { activeWorld, worldKnownPeople, worldRecordId } from './worldbible';

export interface ShotCandidateDiagnostic {
  id: string;
  sceneId: string;
  result: 'eligible' | 'unreviewed' | 'unreadable' | 'irrelevant' | 'unrevealed';
  reason: string | null;
  reveal: boolean | null;
}

export interface VisualShotDiagnostic {
  paragraphId: string | null;
  sourceOffset: number;
  physicalScene: string | null;
  shotId: string | null;
  narrativeLayer: Scene['narrativeFrame'];
  focus: string | null;
  range: [number, number] | null;
  endedShotId: string | null;
  action: 'keep' | 'insert' | 'focus' | 'restore' | 'neutral';
  candidates: ShotCandidateDiagnostic[];
}

const environmentalObjects = /宿舍楼|建筑|积雪|墙|地面|屋顶|道路|天花板|门窗|窗户|树木|灯光|台阶|屋檐|地砖|地板|围栏|家具|桌椅|座椅|门框/u;
const dialogueCue = /告诉|听到|回答|答道|说[：:]|说道|说了一句|耳语|问[：:]|问道|[“「"]/u;

function plannedObjects(scene: Scene): string[] {
  return [...(scene.environment?.objects ?? []), ...(scene.backgroundVisual?.visibleObjects ?? [])];
}

function depictsFocus(item: BackgroundPresentationCandidate, focus: string): boolean {
  return item.asset.meta?.reveal?.visualFacts.some(fact => fact.description.includes(focus)) === true ||
    plannedObjects(item.scene).some(object => object === focus);
}

type LegacyInsert = { start: number; end: number; entryParagraphEnd: number; frame: 'reported' | 'flashback' | 'dream' };
const reportSpans = new WeakMap<Project['novel'], Map<number, LegacyInsert>>();

function reportAt(project: Project, paragraphIndex: number): LegacyInsert | undefined {
  let spans = reportSpans.get(project.novel);
  if (!spans) {
    const paragraphs = project.novel.paragraphs;
    const boundaries = new Set(project.novel.chapters.map(chapter => chapter.paragraphStartIdx));
    spans = new Map();
    let active: LegacyInsert | null = null;
    paragraphs.forEach((paragraph, index) => {
      if (boundaries.has(index)) active = null;
      const cue = sourceNarrativeCue(paragraph.text);
      if (cue && cue.frame !== 'mentioned' && cue.index <= 24 && !detectedGroundedTransition(paragraph.text)) {
        active = { start: paragraph.start, end: paragraph.end, entryParagraphEnd: paragraph.end, frame: cue.frame };
      } else if (!dialogueCue.test(paragraph.text) || detectedGroundedTransition(paragraph.text)) {
        active = null;
      }
      if (active) {
        active.end = paragraph.end;
        spans!.set(index, active);
      }
    });
    reportSpans.set(project.novel, spans);
  }
  return spans.get(paragraphIndex);
}

function includesParagraph(scene: Scene, index: number): boolean {
  return scene.paragraphStartIdx <= index && index < scene.paragraphEndIdx;
}

type SecondaryFrame = Exclude<Scene['narrativeFrame'], 'current' | 'mentioned' | undefined>;

export function agreesWithShotScene(project: Project, shot: VisualShot, scene: Scene, index: number): boolean {
  if ((shot.sceneId && scene.id !== shot.sceneId) || !includesParagraph(scene, index) ||
      sceneNarrativeFrame(project, scene) !== shot.narrativeLayer) return false;
  const context = [shot.start, ...shot.evidence];
  const sameEvidence = scene.evidenceRefs.some(ref => ref.quote.trim().length >= 4 && context.some(anchor =>
    anchor.paragraphId === ref.paragraphId && (anchor.quote.includes(ref.quote) || ref.quote.includes(anchor.quote)) &&
    anchor.quote.trim().length >= 4));
  if (scene.type === 'illustration') return sameEvidence;
  return sameEvidence || context.some(ref => [scene.locationCanonicalName, scene.location, ...(scene.locationAliases ?? [])].some(name =>
    name && !/^(未明确地点|地点不明|未知|未说明)$/u.test(name) && ref.quote.includes(name)));
}

export function resolveVisualFrame(project: Project, paragraphIndex: number, safeOffset: number, visible?:{start:number;end:number}) {
  const base = resolveBackgroundPresentation(project, paragraphIndex, safeOffset);
  const { active: shot, previous, expiredFocus } = visualShotPosition(project, safeOffset);
  const effectiveShot = shot?.kind === 'keep_current_shot' || shot?.narrativeLayer === 'mentioned' ? null : shot;
  const frame = effectiveShot?.narrativeLayer ?? 'current';
  const secondary = frame === 'reported' || frame === 'flashback' || frame === 'dream';
  // An active shot controls its actual interval. A reference in an ended or
  // unrelated shot must not blank an independently grounded background.
  const span = timelineAt(compileSceneTimeline(project),Math.min(safeOffset,project.novel.fullText.length-1));
  const setting = !base.intentionalBlank && span?.setting && span.setting.at <= safeOffset ? span.setting : null;
  const layer = (base.scope.directed || !secondary || setting) && !base.intentionalBlank ? frameAt(project, paragraphIndex, safeOffset,span) : null;
  const activeFrame = layer?.frame ?? null;
  const frameActive = activeFrame !== null;
  const frameScene = layer?.scene ?? null;
  const physical = base.scope.scene;
  const namedObjects = physical ? plannedObjects(physical).filter(name => !environmentalObjects.test(name) &&
    physical.evidenceRefs.some(ref => ref.quote.includes(name) && idToIndex(ref.paragraphId) < paragraphIndex)) : [];
  const report = !base.scope.directed && namedObjects.length ? reportAt(project, paragraphIndex) : undefined;
  let action: VisualShotDiagnostic['action'] = effectiveShot?.kind === 'atmosphere' ? 'neutral'
    : secondary || frameActive ? 'insert' : effectiveShot?.kind === 'object_focus' || effectiveShot?.kind === 'character_focus'
      ? 'focus' : previous ? 'restore' : 'keep';
  // A neutral insert is bounded by its own anchors. Once it ends, resolve the underlying scene again.
  const forceNeutral = !base.intentionalBlank && effectiveShot?.kind === 'atmosphere';
  if (forceNeutral || report && !effectiveShot) action = 'neutral';

  const diagnostics: ShotCandidateDiagnostic[] = [];
  const recorded = new Set<VisualAsset>();
  function note(candidate: BackgroundPresentationCandidate, result: ShotCandidateDiagnostic['result'], reason: string | null,
    reveal: boolean | null) {
    if (recorded.has(candidate.asset) || diagnostics.length >= 40) return;
    recorded.add(candidate.asset);
    diagnostics.push({ id: candidate.asset.meta?.id ?? `legacy:${candidate.scene.id}`,
      sceneId: candidate.scene.id, result, reason, reveal });
  }

  function approved(scene: Scene): BackgroundPresentationCandidate[] {
    const approvedAssets = new Set(getApprovedSceneImages(project, scene));
    const results: BackgroundPresentationCandidate[] = [];
    for (const asset of [scene.image, ...scene.imageArchive]) {
      if (!asset) continue;
      const candidate = { scene, asset };
      if (!approvedAssets.has(asset)) note(candidate, 'unreviewed', '资质、版本或审核状态无法确认', null);
      else if (!isValidDataImageUrl(asset.dataUrl)) note(candidate, 'unreadable', '图片数据无效', null);
      else {
        const reveal = assetRevealDecision(project, scene, asset, safeOffset);
        if (reveal.allowed) results.push(candidate);
        else note(candidate, 'unrevealed', reveal.reason, false);
      }
    }
    return results;
  }

  const explicitScene = effectiveShot?.sceneId ? project.scenes.find(scene => scene.id === effectiveShot.sceneId) : undefined;
  const matchingScenes = effectiveShot && (secondary || explicitScene ||
    effectiveShot.kind === 'object_focus' || effectiveShot.kind === 'event_cg')
    ? (explicitScene ? [explicitScene] : project.scenes).filter(scene =>
      agreesWithShotScene(project, effectiveShot, scene, paragraphIndex)) : [];
  const incoming = base.scope.directed ? base.candidates : frameActive ? (frameScene ? approved(frameScene) : [])
    : secondary ? matchingScenes.filter(scene => scene.type === 'background').flatMap(approved) : base.candidates;
  const candidates = base.intentionalBlank || forceNeutral ? [] : incoming.filter(candidate => {
    const reason = base.scope.directed ? null : setting && !placeMatches(candidate.scene,setting.place) &&
      (setting.near || oppositePlace(setting.place,candidate.scene.location))
      ? '当前地点与原文定场不符'
      : report && !effectiveShot && namedObjects.some(name => depictsFocus(candidate, name))
      ? '证词已转移焦点，背景内的旧物件应退出'
      : effectiveShot?.kind === 'object_focus' && effectiveShot.focus && !depictsFocus(candidate, effectiveShot.focus)
        ? '图片没有当前镜头要求的焦点物件'
        : expiredFocus?.narrativeLayer === 'current' && expiredFocus.focus && effectiveShot?.kind !== 'object_focus' && !secondary &&
          (expiredFocus.sceneId === candidate.scene.id || !expiredFocus.sceneId) && depictsFocus(candidate, expiredFocus.focus)
          ? '物件镜头已结束' : null;
    note(candidate, reason ? 'irrelevant' : 'eligible', reason, true);
    return !reason;
  });
  // Borrow only a previously revealed, unambiguous outdoor landmark
  // explicitly related to this setting. Never copy it into the gallery.
  let borrowed: Scene | undefined;
  let weather: ReturnType<typeof detectNarrativeAtmosphere> = null;
  if (setting && !forceNeutral && effectiveShot?.kind !== 'object_focus') {
    const context = project.novel.paragraphs.slice(Math.max(0,paragraphIndex-10),paragraphIndex+1)
      .map(p=>groundedNarrativeText(p.text,Math.max(0,safeOffset-p.start))).join('\n');
    weather = detectNarrativeAtmosphere(context);
    if (!candidates.length && project.visualStyle.status==='approved' && !frameScene?.imageReplacementReviewRequired) {
      // An alternating scene can return to a previously revealed setting of the same layer.
      const exact = project.scenes.filter(s=>s.type==='background' && s.paragraphStartIdx<=paragraphIndex &&
        sceneNarrativeFrame(project,s)===(span?.frame ?? 'current') && placeMatches(s,setting.place) &&
        !s.imageReplacementReviewRequired && s.promptStatus==='approved' && s.evidenceRefs.some(ref=>
          (exactSourceQuoteEnd(project,ref) ?? Infinity)<=safeOffset));
      if (exact.length===1 && !incoming.some(x=>x.scene.id===exact[0].id)) {
        for (const item of approved(exact[0])) {
          candidates.push(item);
          note(item,'eligible','同一叙事层内已核实的原地点',true);
        }
      }
    }
    if (!candidates.length && setting.near && project.visualStyle.status==='approved' && !frameScene?.imageReplacementReviewRequired) {
      const previousPlaces = project.scenes.filter(s=>s.type==='background' && s.paragraphStartIdx < paragraphIndex &&
        (sceneNarrativeFrame(project,s)==='current' || sceneNarrativeFrame(project,s)===span?.frame) &&
        nearbyCompatible(s,setting,context) && s.evidenceRefs.some(ref=>
          ref.quote.includes(setting.near!) && (exactSourceQuoteEnd(project,ref) ?? Infinity)<=safeOffset));
      if (previousPlaces.length===1) {
        const available=approved(previousPlaces[0]);
        if (available.length) {
          borrowed=previousPlaces[0];
          candidates.push(...available);
          for(const item of available) note(item,'eligible','临时借用原文明确关联的邻近地点',true);
        }
      }
    }
  }
  if (physical) {
    for (const candidate of approved(physical)) {
      if (!recorded.has(candidate.asset)) note(candidate, 'irrelevant',
        secondary || frameActive ? '现实背景与当前叙事层级不一致' : '当前镜头使用安全氛围或该资产未被选为背景', true);
    }
  }
  if (explicitScene?.image && (!matchingScenes.includes(explicitScene) ||
      (!secondary && explicitScene.type === 'background' && !backgroundSceneRelevance(project, base.scope, explicitScene, safeOffset).allowed))) {
    note({ scene: explicitScene, asset: explicitScene.image }, 'irrelevant', '镜头和素材的叙事层级或原文区间不一致', null);
  }

  const suppressedCg = base.intentionalBlank || forceNeutral || report && !effectiveShot || frame === 'mentioned';
  const closeupFrame = secondary ? frame : narrativeFrameRegion(project, paragraphIndex, safeOffset) ?? 'current';
  const part = project.novel.paragraphs[paragraphIndex];
  let page: { start: number; end: number } | undefined;
  function onThisPage(at: number) {
    if (!page) {
      const ends = renpySourceReadingEnds(part.text);
      // End-of-paragraph previews address the last page, never the whole paragraph.
      const start = safeOffset >= part.end ? part.start + (ends.at(-2) ?? 0) : safeOffset;
      page = { start, end: part.start + (ends.find(c => part.start+c > start) ?? part.text.length) };
    }
    return page.start < at && at <= page.end;
  }
  const closeupScenes = suppressedCg ? [] : project.scenes.filter(scene => {
    if (scene.type !== 'illustration' || !scene.closeup || !includesParagraph(scene, paragraphIndex) ||
        closeupFrame === 'mentioned') return false;
    if (scene.closeupBeat && part) {
      const ref=scene.evidenceRefs[0];
      const at=ref && ref.paragraphId===part.id ? exactSourceQuoteEnd(project,ref) : null;
      if(at===null) return false;
      // Exported dialogue may split the immutable source page into smaller speech units.
      if (scene.closeupBeat.event && visible && !(visible.start<at && at<=visible.end)) return false;
      if (!onThisPage(at)) return false;
      const layer=narrativeFrameRegion(project,paragraphIndex,at) ?? 'current';
      return layer!=='mentioned' && scene.narrativeFrame===layer &&
        (at>safeOffset || layer===closeupFrame);
    }
    const declared = sceneNarrativeFrame(project, scene);
    if (declared !== 'current' && declared !== closeupFrame) return false;
    // V0.3.6 及更早的自动特写统一写成 current。仅在同一段的唯一原文引文证明
    // 所属叙事层时校正，不能把现实插画带入回忆，也不能把回忆特写带回现实。
    const evidence = scene.evidenceRefs.filter(ref => ref.paragraphId === project.novel.paragraphs[paragraphIndex]?.id);
    if (!evidence.length) return closeupFrame === 'current' && declared === 'current' && !scene.evidenceRefs.length;
    return evidence.some(ref => {
      const at = exactSourceQuoteEnd(project, ref);
      return at !== null && onThisPage(at) && (narrativeFrameRegion(project, paragraphIndex, at) ?? 'current') === closeupFrame;
    });
  });
  const directedCgScenes = base.intentionalBlank || forceNeutral || report && !effectiveShot || frame === 'mentioned' || frameActive ? []
    : secondary || effectiveShot?.kind === 'event_cg' || effectiveShot?.kind === 'object_focus'
      ? matchingScenes.filter(scene => scene.type === 'illustration' &&
        (!physical?.locationId || !scene.locationId || scene.locationId === physical.locationId || secondary))
      : effectiveShot ? [] : project.scenes.filter(scene => scene.type === 'illustration' &&
          includesParagraph(scene, paragraphIndex) && presentationSceneFrame(project, scene) === 'current');
  // 自动特写优先于普通镜头选择：它由分析阶段按节拍选出，不应被一个无关的
  // character_focus/dialogue 镜头挤掉。
  const cgScenes = [...closeupScenes, ...directedCgScenes.filter(scene => !scene.closeup)].filter((scene, index, list) =>
    list.findIndex(item => item.id === scene.id) === index);
  const cg = cgScenes.flatMap(approved).filter(candidate => {
    const compatible = candidate.scene.closeup === true ||
      effectiveShot?.kind !== 'object_focus' || !effectiveShot.focus || depictsFocus(candidate, effectiveShot.focus);
    note(candidate, compatible ? 'eligible' : 'irrelevant', compatible ? null : '插画缺少当前焦点物件', true);
    return compatible;
  });
  const neutral = !base.intentionalBlank && (forceNeutral || secondary || frameActive || report && !effectiveShot && !candidates.length ||
    effectiveShot?.kind === 'object_focus' && !candidates.length);
  const frameScope = frameScene ? {
    ...base.scope,
    scene: frameScene,
    key: `frame:${frameScene.id}`,
    startIdx: base.scope.directed ? base.scope.startIdx : frameScene.paragraphStartIdx,
    endIdx: base.scope.directed ? base.scope.endIdx : frameScene.paragraphEndIdx,
    continuity: 'change' as const,
    intentionalBlank: false,
    undetermined: false,
    diagnostic: null
  } : null;
  const fallbackFrame = activeFrame ?? (secondary ? frame : null);
  const fallbackLabel = base.intentionalBlank ? null : fallbackFrame
    ? `${{ flashback: '回忆', dream: '梦境', reported: '证词' }[fallbackFrame]}背景未就绪`
    : forceNeutral || effectiveShot?.kind === 'object_focus' ? '镜头画面未就绪'
      : physical ? '地点已识别 · 背景图未就绪' : '地点未识别 · 氛围背景';
  const semanticKey = setting ? 'setting:' + setting.at : null;
  const companion = borrowed ? '原文地点「' + setting!.place + '」暂借「' + borrowed.location + '」背景' : null;
  const background = {
    ...base,
    ...(setting && span ? {scope:{...base.scope,scene:frameScene ?? (span.sceneId ? physical : null),
      key:semanticKey,startIdx:span.from,endIdx:span.to,undetermined:!span.sceneId,diagnostic:companion ?? span.reason ?? null}}
      : frameScope ? {scope:frameScope} : {}),
    candidates,
    fallbackLabel,
    atmosphere: setting && weather ? weather : neutral ? 'neutral' as const : base.atmosphere,
    weatherOverlay: borrowed && (weather==='rain' || weather==='snow') ? weather : neutral ? null : base.weatherOverlay,
    diagnostic: companion ?? (candidates.length ? null : setting ? span?.reason ?? '当前地点缺少可用背景' : frameActive
      ? '当前回忆、梦境或转述场景的背景尚未就绪，使用中性画面。'
      : neutral ? diagnostics.find(item => item.reason)?.reason ?? '当前镜头没有适用的已审核素材，使用中性画面。' : base.diagnostic)
  };
  const shotCharacter = effectiveShot?.characterId;
  const visibleCharacter = !shotCharacter || !activeWorld(project) ||
    worldKnownPeople(project, safeOffset).some(person => person.id === shotCharacter);
  const trace: VisualShotDiagnostic = {
    paragraphId: project.novel.paragraphs[paragraphIndex]?.id ?? null,
    sourceOffset: safeOffset, physicalScene: physical?.id ?? null,
    shotId: shot?.id ?? (report ? `legacy-report-${report.start}` : null),
    narrativeLayer: activeFrame ?? (report && !shot ? report.frame : frame), focus: visibleCharacter ? shot?.focus ?? null : null,
    range: shot ? [shot.sourceStartOffset, shot.sourceEndOffset] : report ? [report.start, report.end] : null,
    endedShotId: previous?.id ?? null, action, candidates: diagnostics
  };
  return {
    background, cg, trace, sceneSpan: span,
    characterId: !base.intentionalBlank && !secondary && !frameActive && !neutral && effectiveShot?.kind === 'character_focus' &&
      visibleCharacter && shotCharacter ? worldRecordId(project, 'character', shotCharacter, safeOffset) : undefined,
    insertFrame: fallbackFrame ?? (report && !effectiveShot && safeOffset >= report.entryParagraphEnd && !candidates.length
      ? report.frame : null),
    displayKey: semanticKey ?? (frameScene ? `frame:${frameScene.id}` : activeFrame ? `frame:${activeFrame}`
      : secondary && effectiveShot ? `shot:${effectiveShot.id}` : base.scope.key),
    canHoldBackground: !base.scope.directed && !setting && !base.intentionalBlank && !forceNeutral && effectiveShot?.kind !== 'object_focus' &&
      !(report && !effectiveShot) && !diagnostics.some(item => item.reason === '物件镜头已结束'),
    requiredFrame: fallbackFrame ?? (physical ? 'current' : null)
  };
}

type PreviousBackground = Pick<ReturnType<typeof resolveVisualFrame>['background'], 'candidates' | 'weatherOverlay'> & {
  displayKey: string;
  frame: SecondaryFrame | 'current';
};

const backgroundHistory = new WeakMap<Project['novel'], {
  inputs: unknown[];
  throughParagraph: Map<number, PreviousBackground | null>;
  firstScene: number;
}>();

function precedingBackground(project: Project, paragraphIndex: number, safeOffset: number): PreviousBackground | null {
  const inputs = [project.scenes, project.scenes.length, project.visualShots, project.analysisHistory,
    project.visualStyle, project.sceneAssetIssues, project.characters, project.storyState?.facts, project.sceneReturns, project.worldBible];
  let history = backgroundHistory.get(project.novel);
  if (!history || history.inputs.some((value, index) => value !== inputs[index])) {
    let firstScene = Infinity;
    for (const scene of project.scenes) {
      if (scene.type === 'background' && (scene.image || scene.imageArchive.length)) {
        firstScene = Math.min(firstScene, scene.paragraphStartIdx);
      }
    }
    history = { inputs, throughParagraph: new Map(), firstScene };
    backgroundHistory.set(project.novel, history);
  }

  if (paragraphIndex < history.firstScene) return null;
  const read = (index: number, offset: number): PreviousBackground | null => {
    const frame = resolveVisualFrame(project, index, offset);
    if (!frame.canHoldBackground || !frame.displayKey || !frame.background.candidates.length) return null;
    return { displayKey: frame.displayKey, candidates: frame.background.candidates,
      weatherOverlay: frame.background.weatherOverlay, frame: frame.insertFrame ?? 'current' };
  };
  const insideParagraph = (index: number, before: number) => {
    const paragraph = project.novel.paragraphs[index];
    if (!paragraph?.text.trim() || before <= paragraph.start) return null;
    for (const span of sourcePresentationSpans(paragraph.text).reverse()) {
      const offset = paragraph.start + span.start;
      if (offset >= before || !paragraph.text.slice(span.start, span.end).trim()) continue;
      const backdrop = read(index, offset);
      if (backdrop) return backdrop;
    }
    return null;
  };

  const sameParagraph = insideParagraph(paragraphIndex, safeOffset);
  if (sameParagraph) return sameParagraph;
  const searched: number[] = [];
  let background: PreviousBackground | null = null;
  for (let index = paragraphIndex - 1; index >= history.firstScene; index--) {
    if (history.throughParagraph.has(index)) {
      background = history.throughParagraph.get(index) ?? null;
      break;
    }
    searched.push(index);
    const paragraph = project.novel.paragraphs[index];
    if (!paragraph?.text.trim()) continue;
    background = read(index, paragraph.end) ?? insideParagraph(index, paragraph.end);
    if (background) break;
  }
  for (const index of searched) history.throughParagraph.set(index, background);
  return background;
}

/** Resolve held scenery from the source order so seeks and rollback agree across readers. */
export function resolveVisualPresentation(project: Project, paragraphIndex: number, safeOffset: number, visible?:{start:number;end:number}) {
  const { canHoldBackground, requiredFrame, ...frame } = resolveVisualFrame(project, paragraphIndex, safeOffset, visible);
  if (!canHoldBackground || frame.background.candidates.length) return frame;
  const held = precedingBackground(project, paragraphIndex, safeOffset);
  if (!held || (requiredFrame && held.frame !== requiredFrame)) return frame;
  // 新地点没有已批准的底图时显示占位。已有图仍在等原文证据揭露时，
  // 沿用原来的过渡规则，避免两张底图之间闪现一次占位。
  if (!frame.insertFrame && held.displayKey !== frame.displayKey &&
      (frame.background.scope.scene ? !getApprovedSceneImages(project, frame.background.scope.scene).length
        : frame.background.scope.continuity === 'change')) return frame;
  return {
    ...frame,
    displayKey: held.displayKey,
    background: {
      ...frame.background,
      candidates: held.candidates,
      weatherOverlay: held.weatherOverlay,
      diagnostic: null
    }
  };
}
