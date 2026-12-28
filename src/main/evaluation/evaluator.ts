import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION } from '../../shared/constants';
import { GoldCaseSchema, PORTRAIT_AXES, PortraitReviewSchema, QUALITY_RULES, QualityObservationSchema, QualityReportSchema, type GoldCase,
  type PortraitReview, type QualityCandidate, type QualityIssue, type QualityMetric, type QualityObservations,
  type QualityReport, type QualitySample, type QualityUnit } from '../../shared/quality-evaluation';
import { compilePresentationSegments } from '../../shared/novel-presentation';
import { assetRevealDecision } from '../../shared/background-presentation';
import { exactSourceQuoteEnd, resolvePresentationBackground, sceneNarrativeFrame } from '../../shared/presentation-scene';
import { getReadingAssetQueue, hasApprovedReadingPlan } from '../../shared/reading-flow';
import { getScenePromptBlockReason, resolveApprovedBase } from '../../shared/visual-workflow';
import { resolveVisualPresentation } from '../../shared/visual-shot-resolver';
import { validateProject } from '../../shared/project-utils';
import type { Project, Scene, VisualAsset } from '../../shared/schema';
import { imageHeaderDimensions } from '../image-dimensions';
import { LiveAssetCache } from '../renpy/live-assets';
import { createLiveStory } from '../renpy/live-story';
import { decodeRenpyImage } from '../renpy/story';
import { PIPELINE_REVISION, type EvaluationStageArtifact } from '../pipeline-stages';
import { assessSourceIntegrity } from './integrity';
import { qualityDigest, qualityFingerprint } from './recording';

type ImageDimensions = { width: number; height: number };
export interface EvaluationOptions {
  mode: QualitySample['mode'];
  range?: [number, number];
  stages?: EvaluationStageArtifact[];
  observations?: QualityObservations;
  portraitReviews?: PortraitReview[];
  validateImage?: (bytes: Buffer) => ImageDimensions | null;
  previewImage?: (bytes: Buffer) => string | undefined;
}

const ratio = (numerator: number, denominator: number, note?: string): QualityMetric =>
  ({ numerator, denominator, value: denominator ? numerator / denominator : null, unit: 'ratio', note });
const total = (amount: number | undefined, note?: string, unit: QualityMetric['unit'] = 'count'): QualityMetric =>
  ({ numerator: amount ?? 0, denominator: null, value: amount ?? null, unit, note });
const normalized = (x: string) => x.normalize('NFKC').trim().toLowerCase();
const includes = (list: string[], value: string) => list.some(item => normalized(item) === normalized(value));
const evaluated = (set: string[], value: string) => !!value.trim() && includes(set, value);

export { imageHeaderDimensions };

export async function evaluateProject(input: Project, reference: GoldCase, options: EvaluationOptions): Promise<QualitySample> {
  const gold = GoldCaseSchema.parse(reference);
  const project = validateProject(input);
  if (project.novel.fullText !== gold.source) throw new Error(`${gold.id} 的权威原文与项目快照不同。`);
  const [first, last] = options.range ?? [0, project.novel.paragraphs.length];
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || first >= last || last > project.novel.paragraphs.length) {
    throw new Error('评测窗口无效。');
  }
  const byId = new Map(project.novel.paragraphs.map((p, i) => [p.id, { ...p, index: i }]));
  const evidenceEnd = (paragraphId: string, quote: string) => {
    const result = exactSourceQuoteEnd(project, { paragraphId, quote });
    if (result === null) throw new Error(`${gold.id} 金标引文不是 ${paragraphId} 中唯一的原文片段。`);
    return result;
  };
  const inScope = (id: string) => {
    const p = byId.get(id);
    if (!p) throw new Error(`未找到金标段落 ${id}。`);
    return p.index >= first && p.index < last;
  };
  const issues: QualityIssue[] = [];
  const add = (code: QualityIssue['code'], stage: string, paragraphId: string | null, unitId: string | null,
    expected: string, actual: string, reason: string, evidence: string | null = null, assetIds: string[] = [], replayable = true) =>
    issues.push({ code, projectId: project.id, paragraphId, unitId, stage, expected, actual, evidence, assetIds, reason, replayable });
  const live = createLiveStory(project);
  const source = assessSourceIntegrity(project, live);
  for (const fault of source.faults) add('SOURCE_INTEGRITY', 'source', fault.paragraphId, fault.unitId,
    fault.expected, fault.actual, '实际输出中的段落或字符序列偏离权威文本。');
  const metrics: QualitySample['metrics'] = {
    sourceIntegrity: ratio(source.matched, source.total, '逐条比较最终实时 Ren’Py 语句。全书硬门 sourceExact 同时检查静态导出与段落。'),
    sourceExact: ratio(Number(source.exact), 1), layoutWhitespace: total(source.layoutWhitespace), presentationSegments: total(source.segmentTotal)
  };
  const spanList = new Map(project.novel.paragraphs.slice(first, last).map(p => [p.id, compilePresentationSegments(project, p)]));
  const names = (id: string) => {
    const c = project.characters.find(item => item.id === id);
    return c ? [c.name, ...c.aliases] : [];
  };
  const expectedNameOwners = new Map<string, Set<string>>();
  for (const identity of gold.identities) {
    for (const name of [identity.name, ...identity.aliases]) {
      const key = normalized(name);
      const owners = expectedNameOwners.get(key) ?? new Set<string>();
      owners.add(identity.id);
      expectedNameOwners.set(key, owners);
    }
    for (const mention of identity.mentions) evidenceEnd(mention.paragraphId, mention.quote);
  }
  const resolved = new Map<string, Set<string>>();
  let erroneousMerges = 0;
  for (const character of project.characters) {
    const matched = new Set([character.name, ...character.aliases].flatMap(n => {
      const owners = expectedNameOwners.get(normalized(n));
      return owners?.size === 1 ? [...owners] : [];
    }));
    for (const record of project.storyState?.identities.filter(row => row.characterId === character.id) ?? []) {
      if (exactSourceQuoteEnd(project, record.evidence) === null) continue;
      for (const identity of gold.identities) if (identity.mentions.some(ref => ref.paragraphId === record.evidence.paragraphId &&
        record.evidence.quote.includes(ref.quote))) matched.add(identity.id);
    }
    resolved.set(character.id, matched);
    if (matched.size > 1) {
      erroneousMerges++;
      add('CHARACTER_IDENTITY', 'identity', null, null, '一个真实人物', [...matched].join('、'),
        `角色 ${character.id} 同时匹配多个金标身份。`, null, [character.id]);
    }
  }
  let recognized = 0, duplicate = 0, aliasGood = 0, aliasKnown = 0, aliasLinked = 0, aliasLinks = 0;
  const duplicatedIds = new Set<string>();
  for (const identity of gold.identities) {
    const records = [...resolved].filter(([, ids]) => ids.size === 1 && ids.has(identity.id)).map(([id]) => id);
    if (records.length) recognized++;
    if (records.length > 1) {
      duplicate += records.length - 1;
      records.forEach(id => duplicatedIds.add(id));
      add('CHARACTER_IDENTITY', 'identity', null, null, '一个角色记录', records.join('、'),
        `${identity.name} 重复建档。`, null, records);
    }
    if (!records.length) {
      const mention = identity.mentions[0];
      add('CHARACTER_IDENTITY', 'identity', mention?.paragraphId ?? null, null, identity.name, '未识别',
        '金标人物没有可确认的单一记录。', mention?.quote ?? null);
    }
    for (const alias of identity.aliases) {
      aliasKnown++;
      if (records.some(id => includes(names(id), identity.name) && includes(names(id), alias))) aliasGood++;
    }
  }
  for (const character of project.characters) for (const alias of new Set(character.aliases)) {
    if (!expectedNameOwners.has(normalized(alias))) continue;
    aliasLinks++;
    const ids = resolved.get(character.id);
    if (ids?.size === 1 && [...ids].some(id => expectedNameOwners.get(normalized(alias))?.has(id))) aliasLinked++;
  }
  if (gold.identities.length) Object.assign(metrics, {
    identityPrecision: ratio([...resolved.values()].filter(ids => ids.size === 1).length, project.characters.length),
    identityRecall: ratio(recognized, gold.identities.length), aliasPrecision: ratio(aliasLinked, aliasLinks),
    aliasRecall: ratio(aliasGood, aliasKnown), duplicateIdentities: total(duplicate), mergedDistinctIdentities: total(erroneousMerges)
  });
  if (gold.identities.length && hasApprovedReadingPlan(project)) {
    const pending = getReadingAssetQueue(project, first, last).filter(task => task.type === 'character' &&
      task.kind === 'base' && duplicatedIds.has(task.id));
    const perIdentity = new Map<string, number>();
    for (const task of pending) for (const id of resolved.get(task.id) ?? []) perIdentity.set(id, (perIdentity.get(id) ?? 0) + 1);
    metrics.duplicateBaseDemand = total([...perIdentity.values()].reduce((count, n) => count + Math.max(0, n - 1), 0));
  }

  let annotated = 0, correctType = 0, speakerTotal = 0, speakerCovered = 0, speakerCorrect = 0, unknownSpeaker = 0;
  let thoughts = 0, thoughtCorrect = 0, emotionTotal = 0, emotionCovered = 0, emotionCorrect = 0;
  let degraded = 0, coveredParagraphs = 0;
  const paragraphLines = new Map(project.dialogueLines.map(line => [line.paragraphId, line]));
  for (const [id, spans] of spanList) {
    if (!byId.get(id)?.text.trim()) continue;
    const line = paragraphLines.get(id);
    if (!line || line.presentationIssue || line.presentationDiagnostic?.status === 'degraded' ||
        spans.some(span => span.reason === 'invalid_segments' || span.reason === 'invalid_speaker')) degraded++;
    else coveredParagraphs++;
  }
  for (const ref of gold.dialogue) {
    const end = evidenceEnd(ref.paragraphId, ref.quote);
    if (!inScope(ref.paragraphId)) continue;
    const paragraph = byId.get(ref.paragraphId)!;
    const start = end - ref.quote.length - paragraph.start;
    const spans = (spanList.get(ref.paragraphId) ?? []).filter(seg => seg.start < end - paragraph.start && seg.end > start);
    const matchingType = spans.length > 0 && spans.every(seg => seg.type === ref.kind);
    annotated++;
    correctType += Number(matchingType);
    if (ref.kind === 'inner_monologue') { thoughts++; thoughtCorrect += Number(matchingType); }
    if (!matchingType) add('SPEAKER_ATTRIBUTION', 'dialogue/type', ref.paragraphId, null, ref.kind,
      spans.map(s => s.type).join('、') || '无演出', '金标对白类型未被完整保留。', ref.quote);
    if (ref.speakers) {
      speakerTotal++;
      const labels = new Set(spans.map(s => s.speakerId && resolved.get(s.speakerId)?.size === 1
        ? [...resolved.get(s.speakerId)!][0] : s.speakerId || s.speakerName || null));
      const spoken = labels.size > 0 && [...labels].every(Boolean);
      if (spoken) speakerCovered++; else unknownSpeaker++;
      const correct = matchingType && labels.size === 1 && [...labels].every(label => ref.speakers!.includes(label));
      speakerCorrect += Number(correct);
      if (!correct) add('SPEAKER_ATTRIBUTION', 'dialogue/speaker', ref.paragraphId, spans[0]?.id ?? null,
        ref.speakers.map(v => v ?? '未知').join('、'), [...labels].map(v => v ?? '未知').join('、') || '无演出',
        '说话人需同时符合原文范围、类型与金标中的可接受身份。', ref.quote);
    }
    if (ref.emotions) {
      emotionTotal++;
      const moods = new Set(spans.map(s => s.emotion));
      if (moods.size > 0 && !moods.has(null)) emotionCovered++;
      emotionCorrect += Number(matchingType && moods.size === 1 && [...moods].every(m => ref.emotions!.includes(m)));
    }
  }
  const nonBlank = [...spanList.keys()].filter(id => byId.get(id)?.text.trim()).length;
  Object.assign(metrics, { dialogueType: ratio(correctType, annotated), thoughtAccuracy: ratio(thoughtCorrect, thoughts),
    speakerAccuracy: ratio(speakerCorrect, speakerTotal), speakerCoverage: ratio(speakerCovered, speakerTotal),
    unknownSpeaker: ratio(unknownSpeaker, speakerTotal), emotionAccuracy: ratio(emotionCorrect, emotionTotal),
    emotionCoverage: ratio(emotionCovered, emotionTotal), dialogueAnnotationCoverage: ratio(coveredParagraphs, nonBlank),
    degradedDialogue: ratio(degraded, nonBlank) });

  const scenePoints = new Map<string, Array<{ expectation: GoldCase['scenes'][number]; offset: number }>>();
  for (const expectation of gold.scenes) {
    const p = byId.get(expectation.paragraphId);
    if (!p) throw new Error(`场景金标指向未知段落 ${expectation.paragraphId}。`);
    const offset = expectation.after ? evidenceEnd(p.id, expectation.after) : p.start;
    const group = scenePoints.get(p.id) ?? [];
    if (group.some(item => item.offset === offset)) throw new Error(`${p.id} 有重复场景金标点。`);
    group.push({ expectation, offset });
    group.sort((a, b) => a.offset - b.offset);
    scenePoints.set(p.id, group);
  }
  const boundReveals = new Map(gold.reveals.map(rule => [rule.assetId, evidenceEnd(rule.after.paragraphId, rule.after.quote)]));
  const humanReview = gold.imageReviews.map(item => ({ ...item, end: evidenceEnd(item.at.paragraphId, item.at.quote) }));
  const seenMarks = new Set<object>();
  const eligibleCutPositions = new Set<object>();
  const byScene = new Map(project.scenes.map(scene => [scene.id, scene]));
  const observed = options.observations && QualityObservationSchema.parse(options.observations);
  const observedFrames = new Map(observed?.render?.map(item => [item.unitId, item]) ?? []);
  const assets = new Map(project.scenes.flatMap(scene => [scene.image, ...scene.imageArchive].filter((a): a is VisualAsset => !!a)
    .map(asset => [asset.meta?.id ?? `legacy-${decodeRenpyImage(asset.dataUrl)?.sha256}`, asset] as const)));
  const digest = new WeakMap<VisualAsset, string | null>();
  const fingerprint = (asset?: VisualAsset | null) => {
    if (!asset) return null;
    if (!digest.has(asset)) digest.set(asset, decodeRenpyImage(asset.dataUrl)?.sha256 ?? null);
    return digest.get(asset) ?? null;
  };
  const previews = new WeakMap<VisualAsset, string | undefined>();
  function preview(asset?: VisualAsset) {
    if (!asset || !options.previewImage) return undefined;
    if (!previews.has(asset)) {
      const decoded = decodeRenpyImage(asset.dataUrl);
      previews.set(asset, decoded ? options.previewImage(decoded.bytes) : undefined);
    }
    return previews.get(asset);
  }
  const describeCandidate = (scene: Scene | undefined, assetId: string | null,
    result: string, reason: string | null, fingerprintValue = fingerprint(assetId ? assets.get(assetId) : null)): QualityCandidate => ({
      sceneId: scene?.id ?? 'unknown', assetId, fingerprint: fingerprintValue, result, reason, location: scene?.location || null
    });
  const units: QualityUnit[] = [];
  const coverage: Record<string, number> = { match: 0, acceptable: 0, mismatch: 0, neutral_fallback: 0, missing: 0, unknown: 0 };
  let tp = 0, fp = 0, fn = 0, locationTotal = 0, locationGood = 0, frameTotal = 0, frameGood = 0,
    frameConflicts = 0, spoilers = 0, assetMiss = 0, unexplained = 0, validBackgrounds = 0, reviewed = 0, contentMatches = 0,
    contentUnknown = 0, renderCount = 0, renderMatch = 0, focusCount = 0, focusMatch = 0;
  let rollbackMatches = 0;
  let previousPhysical: string | null = null;
  const tempRoot = path.resolve(os.tmpdir());
  const output = await fs.mkdtemp(path.join(tempRoot, 'inkscene-quality-assets-'));
  try {
    const cache = new LiveAssetCache(output, options.validateImage ?? imageHeaderDimensions);
    const windowUnits = live.units.filter(unit => unit.paragraphIndex >= first && unit.paragraphIndex < last);
    for (const reading of windowUnits) {
      const id = reading.label;
      const p = byId.get(reading.paragraphId)!;
      const current = scenePoints.get(p.id)?.filter(entry => entry.offset <= reading.sourceStart).at(-1);
      const expected = current?.expectation;
      const direction = resolveVisualPresentation(project, reading.paragraphIndex, reading.sourceStart);
      const scope = resolvePresentationBackground(project, reading.paragraphIndex, reading.sourceStart);
      const physical = scope.scene && sceneNarrativeFrame(project, scope.scene) === 'current' ? scope.scene.location || null : null;
      const liveAsset = await cache.forUnit(project, reading, 1);
      const active = liveAsset.background;
      const command = liveAsset.shotDiagnostic?.command ?? { background: active?.id ?? 'atmosphere:neutral', portrait: null, cg: null };
      const scene = active ? byScene.get(active.ownerId) : undefined;
      const actualFrame = direction.trace.narrativeLayer ?? direction.insertFrame ?? 'current';
      if (expected && current && !seenMarks.has(current)) {
        seenMarks.add(current);
        const changed = !!previousPhysical && !!physical && normalized(previousPhysical) !== normalized(physical);
        if (expected.physical !== undefined) {
          locationTotal++;
          const ok = expected.physical === null ? physical === null : physical !== null && normalized(physical) === normalized(expected.physical);
          locationGood += Number(ok);
          if (!ok) add('SCENE_BOUNDARY', 'scene/location', p.id, id, expected.physical ?? '地点未知', physical ?? '地点未知',
            '解析出的现实地点与金标不一致。', expected.after ?? p.text);
        }
        if (expected.cut !== undefined) {
          if (expected.cut && changed) tp++;
          else if (!expected.cut && changed) fp++;
          else if (expected.cut && !changed) fn++;
          if (expected.cut !== changed) add('SCENE_BOUNDARY', 'scene/cut', p.id, id,
            expected.cut ? '应换场' : '同一地点延续', changed ? '换场' : '延续或未识别', '现实换场与金标不一致。', expected.after ?? p.text);
        }
        if (expected.frame && expected.frame !== 'unknown') {
          frameTotal++;
          const matched = expected.frame === actualFrame;
          frameGood += Number(matched);
          if (!matched) {
            frameConflicts++;
            add('NARRATIVE_LAYER', 'scene/frame', p.id, id, expected.frame, actualFrame, '当前演出叙事层与金标冲突。', p.text);
          }
        }
      }
      if (physical) previousPhysical = physical;
      const candidates = [
        ...direction.background.candidates.map(({ scene: c, asset }) => describeCandidate(c, asset.meta?.id ?? null,
          'eligible', null, fingerprint(asset))),
        ...direction.trace.candidates.filter(row => row.result !== 'eligible')
          .map(row => describeCandidate(byScene.get(row.sceneId), row.id, row.result, row.reason))
      ];
      const rejectedIds = new Set(direction.trace.candidates.map(candidate => candidate.id));
      for (const related of project.scenes.filter(s => s.type === 'background' &&
        s.paragraphStartIdx <= reading.paragraphIndex && reading.paragraphIndex < s.paragraphEndIdx)) {
        if (!related.image) {
          candidates.push(describeCandidate(related, null, 'missing',
            getScenePromptBlockReason(project, related.id) || '没有可供采用的已生成图片。'));
          continue;
        }
        const assetId = related.image.meta?.id ?? null;
        if (candidates.some(c => c.sceneId === related.id && c.assetId === assetId) || assetId && rejectedIds.has(assetId)) continue;
        const reveal = assetRevealDecision(project, related, related.image, reading.sourceStart);
        candidates.push(describeCandidate(related, assetId, reveal.allowed ? 'unselected' : 'unrevealed',
          reveal.reason ?? '当前物理场景、叙事层和演出条件未选中。', fingerprint(related.image)));
      }
      for (const failed of liveAsset.shotDiagnostic?.failedAssets ?? []) {
        const match = candidates.find(c => c.assetId === failed);
        if (match) { match.result = 'unreadable'; match.reason = 'Ren’Py 素材发布或解码失败。'; }
      }
      const selected = active ? describeCandidate(scene, active.id, 'selected', null, active.version) : null;
      let structural: QualityUnit['structural'] = 'unknown';
      if (!active) structural = direction.background.intentionalBlank && expected?.intentionalBlank ? 'acceptable'
        : direction.background.intentionalBlank ? 'missing'
        : command.background.startsWith('atmosphere:') ? 'neutral_fallback' : 'missing';
      else {
        validBackgrounds++;
        if (expected?.visual?.length && scene) {
          const selectedFrame = sceneNarrativeFrame(project, scene);
          const place = includes(expected.visual, scene.location);
          const frameMatches = !expected.frame || expected.frame === 'unknown' || selectedFrame === expected.frame;
          const time = !expected.times || evaluated(expected.times, scene.environment?.timeOfDay || scene.timeOfDay);
          const weather = !expected.weather || evaluated(expected.weather, scene.environment?.weather || '');
          structural = place && frameMatches && time && weather ? 'match' : 'mismatch';
          if (structural === 'mismatch') add('ASSET_MATCH', 'background/selection', p.id, id,
            JSON.stringify({ place: expected.visual, frame: expected.frame, time: expected.times, weather: expected.weather }),
            JSON.stringify({ place: scene.location, frame: selectedFrame, time: scene.environment?.timeOfDay || scene.timeOfDay, weather: scene.environment?.weather }),
            '最终背景元数据与金标冲突，可能保留了上一场景。', expected.after ?? p.text, [active.id]);
        }
      }
      if (active && scene) {
        const selectedAsset = assets.get(active.id);
        const reveal = selectedAsset && assetRevealDecision(project, scene, selectedAsset, reading.sourceStart);
        const tooEarly = boundReveals.has(active.id) && reading.sourceStart < boundReveals.get(active.id)!;
        if (reveal && !reveal.allowed || tooEarly) {
          spoilers++;
          add('ASSET_REVEAL', 'background/reveal', p.id, id, '达到允许的揭露偏移', String(reading.sourceStart),
            reveal?.reason ?? '资产在金标指定可见时机之前出现。', expected?.after ?? p.text, [active.id]);
        }
      }
      for (const resource of [liveAsset.cg, liveAsset.portrait]) {
        if (!resource || !boundReveals.has(resource.id) || reading.sourceStart >= boundReveals.get(resource.id)!) continue;
        spoilers++;
        add('ASSET_REVEAL', 'asset/reveal', p.id, id, String(boundReveals.get(resource.id)), String(reading.sourceStart),
          '人物或 CG 在金标指定可见时机之前出现。', p.text, [resource.id]);
      }
      if (expected?.visual?.length && (!active || structural === 'mismatch')) {
        const eligible = (candidate: QualityCandidate) => {
          const option = byScene.get(candidate.sceneId);
          return candidate.result === 'eligible' && candidate.assetId !== active?.id && option &&
            includes(expected.visual!, option.location) &&
            (!expected.frame || expected.frame === 'unknown' || sceneNarrativeFrame(project, option) === expected.frame) &&
            (!expected.times || includes(expected.times, option.environment?.timeOfDay || option.timeOfDay)) &&
            (!expected.weather || includes(expected.weather, option.environment?.weather || ''));
        };
        const couldUse = candidates.filter(eligible);
        const relevantMissing = candidates.find(candidate => candidate.result === 'missing' && candidate.location &&
          includes(expected.visual!, candidate.location));
        if (couldUse.length) add('ASSET_MATCH', 'background/adoption', p.id, id, expected.visual.join('、'), '未采用',
          '存在元数据合适的候选，请检查发布和采用结果。', expected.after ?? p.text, couldUse.flatMap(c => c.assetId ? [c.assetId] : []));
        else if (!active || relevantMissing) {
          assetMiss++;
          const reason = relevantMissing?.reason || liveAsset.backgroundPresentation?.diagnostic || direction.background.diagnostic ||
            candidates.find(candidate => candidate.reason)?.reason;
          if (!reason) unexplained++;
          add('ASSET_MISSING', 'background/fallback', p.id, id, expected.visual.join('、'), scene?.location || liveAsset.backgroundPresentation?.kind || 'missing',
            reason || '没有背景，也没有可定位的拒绝或降级原因。', expected.after ?? p.text);
        }
      }
      if (expected?.focus) {
        focusCount++;
        if (expected.focus.includes(direction.trace.focus)) focusMatch++;
        else add('VISUAL_SHOT', 'director/focus', p.id, id, expected.focus.map(x => x ?? '无').join('、'), direction.trace.focus ?? '无',
          '当前视觉焦点不在可接受范围。', p.text);
      }
      let imageContent: QualityUnit['imageContent'] = active || structural === 'acceptable' ? 'unknown' : structural;
      const human = humanReview.find(item => item.at.paragraphId === p.id &&
        item.end > reading.sourceStart && item.end <= reading.sourceEnd && item.image === active?.version);
      if (human) {
        imageContent = human.outcome;
        if (human.outcome !== 'unknown') { reviewed++; contentMatches += Number(human.outcome === 'match'); }
        if (human.outcome === 'mismatch') add('IMAGE_CONTENT', 'manual/image', p.id, id,
          '画面符合原文', human.note, '人工按图片指纹确认内容冲突。', human.at.quote, active ? [active.id] : [], false);
      }
      if (imageContent === 'unknown') contentUnknown++;
      const native = observedFrames.get(id);
      let rendered: QualityUnit['rendered'] = 'unobserved';
      if (native) {
        renderCount++;
        const matched = native.background === command.background && native.portrait === command.portrait && native.cg === command.cg;
        rendered = matched ? 'observed_match' : 'observed_mismatch';
        renderMatch += Number(matched);
        if (!matched) add('RENDER_MISMATCH', 'render/observation', p.id, id, JSON.stringify(command), native.note,
          '独立实机观察与离线生成的指令不一致。', p.text, active ? [active.id] : [], false);
      }
      coverage[structural]++;
      units.push({ id, paragraphId: p.id, chapterId: reading.chapterId, start: reading.sourceStart, end: reading.sourceEnd,
        text: project.novel.fullText.slice(reading.sourceStart, reading.sourceEnd), speaker: liveAsset.speaker, kind: liveAsset.segmentKind ?? 'narration',
        facts: (project.storyState?.facts ?? []).filter(f => f.evidence.paragraphId === p.id && f.revealOffset <= reading.sourceEnd)
          .map(f => `${f.kind} · ${f.evidence.quote}`),
        location: physical, frame: actualFrame, focus: direction.trace.focus, shot: direction.trace.shotId,
        shotRange: direction.trace.range, candidates, selected, command, structural, imageContent, rendered,
        selectionReason: liveAsset.backgroundPresentation?.diagnostic ?? direction.background.diagnostic ??
          (active ? `通过演出条件和资源发布校验，采用场景 ${active.ownerId}。` : null),
        reviewNote: human ? `${human.reviewer} · ${human.note}` : native?.note ?? null,
        preview: active ? preview(assets.get(active.id)) : undefined });
    }
    for (const group of scenePoints.values()) for (const point of group) {
      if (typeof point.expectation.cut !== 'boolean' || !inScope(point.expectation.paragraphId)) continue;
      eligibleCutPositions.add(point);
      if (point.expectation.cut && !seenMarks.has(point)) {
        fn++;
        add('SCENE_BOUNDARY', 'scene/cut', point.expectation.paragraphId, null, `原文偏移 ${point.offset} 后应换场`,
          '同段没有后续阅读单元', '当前渲染粒度无法在要求的位置执行换场。', point.expectation.after ?? null);
      }
    }
    for (let i = windowUnits.length - 1; i >= 0; i--) {
      const reading = windowUnits[i];
      const back = await cache.forUnit(project, reading, 1);
      const before = units[i];
      const command = back.shotDiagnostic?.command ??
        { background: back.background?.id ?? 'atmosphere:neutral', portrait: null, cg: null };
      const same = JSON.stringify(command) === JSON.stringify(before.command) &&
        (back.background?.version ?? null) === (before.selected?.fingerprint ?? null);
      rollbackMatches += Number(same);
      if (!same) add('ASSET_REVEAL', 'background/revisit', reading.paragraphId, reading.label,
        JSON.stringify(before.command), JSON.stringify(command), '逆序访问改变了同一阅读单元的素材，可能发生未来画面泄漏。',
        before.text, [back.background?.id, back.portrait?.id, back.cg?.id].filter((id): id is string => !!id));
    }
  } finally {
    // Only remove the unique directory created above, never a real Ren’Py project.
    if (path.dirname(path.resolve(output)) === tempRoot) await fs.rm(output, { recursive: true, force: true });
  }
  let matchedShots = 0;
  for (const expected of gold.shots) {
    const lo = evidenceEnd(expected.earliest.paragraphId, expected.earliest.quote);
    const hi = evidenceEnd(expected.latestStart.paragraphId, expected.latestStart.quote);
    const loEnd = evidenceEnd(expected.earliestEnd.paragraphId, expected.earliestEnd.quote);
    const hiEnd = evidenceEnd(expected.latestEnd.paragraphId, expected.latestEnd.quote);
    if (lo > hi || loEnd > hiEnd) throw new Error('镜头金标起止范围无效。');
    const planned = (project.visualShots ?? []).filter(s => s.focus && includes(expected.focus, s.focus));
    const correct = planned.some(s => s.sourceStartOffset >= lo && s.sourceStartOffset <= hi &&
      s.sourceEndOffset >= loEnd && s.sourceEndOffset <= hiEnd);
    matchedShots += Number(correct);
    if (!correct) add('VISUAL_SHOT', 'director/range', expected.earliest.paragraphId, null,
      `${lo}–${hi} 起，${loEnd}–${hiEnd} 止`, planned.map(s => `${s.sourceStartOffset}–${s.sourceEndOffset}`).join('、') || '无镜头',
      '镜头规划须满足可接受起止范围。', expected.earliest.quote);
  }
  const placeCounts = new Map<string, Set<string>>();
  const physicalNames = gold.scenes.flatMap(item => item.physical ? [item.physical] : []);
  for (const s of project.scenes) {
    if (!s.locationId || s.type !== 'background' || !includes(physicalNames, s.location)) continue;
    const ids = placeCounts.get(normalized(s.location)) ?? new Set<string>();
    ids.add(s.locationId);
    placeCounts.set(normalized(s.location), ids);
  }
  Object.assign(metrics, {
    locationAccuracy: ratio(locationGood, locationTotal), cutPrecision: ratio(tp, tp + fp),
    cutRecall: ratio(tp, tp + fn), cutF1: ratio(2 * tp, 2 * tp + fp + fn),
    unjustifiedCuts: total(eligibleCutPositions.size ? fp : undefined),
    missedCuts: total(eligibleCutPositions.size ? fn : undefined),
    narrativeLayer: ratio(frameGood, frameTotal), layerConflicts: total(frameTotal ? frameConflicts : undefined),
    duplicateLocations: total(physicalNames.length ? [...placeCounts.values()].reduce((n, v) => n + Math.max(0, v.size - 1), 0) : undefined),
    shotTiming: ratio(matchedShots, gold.shots.length), visualFocus: ratio(focusMatch, focusCount),
    backgroundStructuralMatch: ratio(coverage.match, coverage.match + coverage.mismatch),
    backgroundContentMatch: ratio(contentMatches, reviewed), visualCoverage: ratio(validBackgrounds, units.length),
    reviewedImageCoverage: ratio(reviewed, validBackgrounds),
    neutralBackground: ratio(coverage.neutral_fallback, units.length), backgroundUnknown: ratio(contentUnknown, units.length),
    backgroundExpectedMissing: total(gold.scenes.some(p => !!p.visual?.length) ? assetMiss : undefined),
    unexplainedBackgroundMissing: total(gold.scenes.some(p => !!p.visual?.length) ? unexplained : undefined),
    earlyReveals: total(spoilers, gold.reveals.length ? undefined : '仅检查已知规则。本样本没有额外的人工揭露金标。'),
    rollbackAgreement: ratio(rollbackMatches, units.length), renderedAgreement: ratio(renderMatch, renderCount)
  });
  for (const mark of scenePoints.values()) for (const entry of mark) {
    if (inScope(entry.expectation.paragraphId) && !seenMarks.has(entry)) add('UNDETERMINED', 'gold/timing',
      entry.expectation.paragraphId, null, '在标注揭露点后至少有一个阅读单元', '没有可测单元',
      '金标点在本段末尾或被后续金标覆盖，未纳入准确率。', entry.expectation.after ?? null);
  }

  const portraits: QualitySample['portraits'] = [];
  for (const character of project.characters) {
    const baseline = resolveApprovedBase(project, character);
    const base = fingerprint(baseline);
    if (!base) continue;
    const variants = [character.basePortrait, ...character.assetArchive.filter(a => a.kind === 'base' && !a.mergedFromCharacterId).map(a => a.asset)];
    const seen = new Set([base]);
    for (const variant of variants) {
      const candidate = fingerprint(variant);
      if (!variant || !candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      portraits.push({ characterId: character.id, name: character.name, baseline: base, candidate,
        baselinePreview: preview(baseline ?? undefined), candidatePreview: preview(variant) });
    }
  }
  const portraitReviews = PortraitReviewSchema.array().parse(options.portraitReviews ?? []).filter(review => portraits.some(pair => pair.characterId === review.characterId &&
    pair.baseline === review.baseline && pair.candidate === review.candidate));
  const verdicts = portraitReviews.map(review => PORTRAIT_AXES.map(axis => review.axes[axis]));
  metrics.portraitConsistency = ratio(verdicts.filter(axes => axes.every(value => value === 'match')).length,
    verdicts.filter(axes => axes.every(value => value !== 'unknown') || axes.includes('mismatch')).length);
  for (const review of portraitReviews) if (Object.values(review.axes).includes('mismatch')) add('CHARACTER_DRIFT', 'manual/portrait',
    null, null, '同一人物的基准与重画一致', review.note, '人工并排审核发现冲突。', null, [review.characterId], false);
  const stageRows = options.stages?.map(a => ({ window: a.window, report: a.report, cacheReason: a.cacheReason })) ??
    (project.storyState?.windows ?? []).filter(w => w.start < last && w.end > first)
      .flatMap(w => w.reports.map(report => ({ window: [w.start, w.end] as [number, number], report, cacheReason: null })));
  const stages = stageRows.map(({ window, report, cacheReason }) => ({ window, stage: report.stage, status: report.status,
    requests: report.requests, inputTokens: report.inputTokens, outputTokens: report.outputTokens, elapsedMs: report.elapsedMs,
    estimated: report.estimated, cached: report.cached, reason: report.reason ?? null, cacheReason }));
  const stageTotal = (pick: (row: QualitySample['stages'][number]) => number) => stages.length ? stages.reduce((sum, row) => sum + pick(row), 0) : undefined;
  const tokens = (estimated: boolean, field: 'inputTokens' | 'outputTokens') => {
    const matching = stages.filter(row => row.requests > 0 && row.estimated === estimated);
    return matching.length ? matching.reduce((sum, row) => sum + row[field], 0) : undefined;
  };
  Object.assign(metrics, {
    textRequests: total(stageTotal(row => row.requests)),
    inputTokens: total(stageTotal(row => row.inputTokens), '参考 estimated 或逐阶段记录。', 'tokens'),
    outputTokens: total(stageTotal(row => row.outputTokens), '参考 estimated 或逐阶段记录。', 'tokens'),
    reportedInputTokens: total(tokens(false, 'inputTokens'), undefined, 'tokens'),
    reportedOutputTokens: total(tokens(false, 'outputTokens'), undefined, 'tokens'),
    estimatedInputTokens: total(tokens(true, 'inputTokens'), undefined, 'tokens'),
    estimatedOutputTokens: total(tokens(true, 'outputTokens'), undefined, 'tokens'),
    estimatedStages: total(stageTotal(row => Number(row.estimated))), stageTime: total(stageTotal(row => row.elapsedMs), '阶段耗时之和。', 'ms'),
    cacheHits: total(stageTotal(row => Number(row.cached))),
    cacheMisses: total(stages.some(row => row.cacheReason !== null) ? stageTotal(row => Number(row.cacheReason !== null && !row.cached)) : undefined),
    comfySubmissions: total(observed?.comfySubmissions), assetReuses: total(observed?.assetReuses),
    generatedNotAdopted: total(observed?.generation?.filter(event => event.assetId && !event.adopted && !event.reused).length),
    firstReadableTime: total(observed?.firstReadableMs, undefined, 'ms'), firstBackgroundTime: total(observed?.firstBackgroundMs, undefined, 'ms')
  });
  return { id: gold.id, title: gold.title, projectId: project.id, sourceFingerprint: qualityDigest(gold.source), mode: options.mode, metrics, units,
    issues, stages, portraits, portraitReviews, coverage, uiSpeakerLabels: units.filter(unit => unit.speaker).length, observations: observed };
}

export function aggregateQualityMetrics(samples: { metrics: Record<string, QualityMetric> }[]) {
  const metrics: QualityReport['metrics'] = {};
  for (const key of new Set(samples.flatMap(sample => Object.keys(sample.metrics)))) {
    const list = samples.map(sample => sample.metrics[key]).filter(Boolean);
    const measured = list.filter(metric => metric.value !== null);
    const measure = list[0];
    const sum = measured.reduce((total, m) => total + m.numerator, 0);
    metrics[key] = measure.unit === 'ratio'
      ? ratio(sum, measured.reduce((total, m) => total + (m.denominator ?? 0), 0), measure.note)
      : total(measured.length ? sum : undefined, measure.note, measure.unit);
  }
  return metrics;
}

export function makeQualityReport(title: string, cases: GoldCase[], samples: QualitySample[], configuration: unknown,
  privateReport: boolean, notes: string[] = []): QualityReport {
  const stamp = new Date().toISOString();
  return QualityReportSchema.parse({ schemaVersion: 1, id: `quality-${stamp.replace(/[^0-9]/g, '')}-${qualityFingerprint(title).slice(0, 8)}`,
    createdAt: stamp, title, rules: QUALITY_RULES, appVersion: APP_VERSION, pipelineRevision: PIPELINE_REVISION,
    setFingerprint: qualityFingerprint(cases), configurationFingerprint: qualityFingerprint(configuration), private: privateReport,
    samples, metrics: aggregateQualityMetrics(samples), notes });
}
