import { performance } from 'node:perf_hooks';
import type { Project, TextProviderConfig } from '../../src/shared/schema';
import type { QualitySample } from '../../src/shared/quality-evaluation';
import { aggregateQualityMetrics, evaluateProject } from '../../src/main/evaluation/evaluator';
import { recordQualityAnalysis, replayQualityAnalysis, type Recording } from '../../src/main/evaluation/recording';
import { runLayeredAnalysis } from '../../src/main/layered-analysis';
import { refineWorldBible } from '../../src/main/worldbible-bootstrap';
import { measureTextRequests } from '../../src/main/pipeline-metrics';
import { bootstrapWorldBible, worldLocationId, worldPortraitCharacter, worldRecordId } from '../../src/shared/worldbible';
import { findReusableSceneBackground } from '../../src/shared/background-reuse';
import { approveReadingPlan, getReadingAssetQueue } from '../../src/shared/reading-flow';
import { designedCharacter } from '../helpers/visual-fixture';
import { corpus, replaySeed, snapshot, fixtureProvider, storyMock } from '../evaluation/runners/corpus';
import { runCorpus } from '../evaluation/runners/run';
import { peopleBase, peopleGold, placeBase, realModelSeed, withPeopleIndex, withPlacesIndex } from './cases';

const indexed = (project: Project): Project => ({ ...project, worldBible: bootstrapWorldBible(project) });
const numbers = (sample: QualitySample) => Object.fromEntries(Object.entries(sample.metrics).map(([id, metric]) => [id, metric.value]));

function resourceCheck(people: Project, places: Project) {
  const end = people.novel.paragraphs[5].end;
  const beforeReveal = people.novel.paragraphs[1].end;
  const portrait = worldPortraitCharacter(people, 'char-mask', end);
  const unsafePortrait = worldPortraitCharacter(people, 'char-mask', beforeReveal)?.basePortrait;
  const distinctPeople = worldRecordId(people, 'character', 'char-girl-one', end) !==
    worldRecordId(people, 'character', 'char-girl-two', end);
  const [donor, night, north, alias, dream] = places.scenes;
  const ready = new Set(places.scenes.slice(1).map(scene => scene.id));
  const reused = [...ready].filter(id => !!findReusableSceneBackground(places, id));
  const at = places.novel.fullText.length;
  const backgrounds = [north, night, dream].filter(scene => reused.includes(scene.id));
  const queued = getReadingAssetQueue(approveReadingPlan(designedCharacter(people, 'char-mask')), 5, 7);
  return {
    rawPersonRecords: people.characters.length,
    duplicateEffectivePeople: Number(worldRecordId(people, 'character', 'char-mask', end) !== 'char-zhang'),
    incorrectPersonMerges: Number(!distinctPeople),
    approvedPortraitReuses: Number(!!portrait?.basePortrait?.meta && portrait.id === 'char-zhang'),
    samePersonPortraitUnfilledAfterReveal: Number(!portrait?.basePortrait?.meta),
    duplicatePortraitTasksAfterReveal: queued.filter(target => target.type === 'character' && target.id === 'char-mask').length,
    earlyPortraitLeaks: Number(!!unsafePortrait),
    locationAliasesUnresolved: Number(worldLocationId(places, donor, at) !== worldLocationId(places, alias, at)),
    incorrectLocationMerges: Number(worldLocationId(places, donor, at) === worldLocationId(places, north, at)),
    reusableBackgrounds: reused.length, eligibleAliasBackgrounds: 1, aliasBackgroundUnfilled: Number(!reused.includes(alias.id)),
    wrongBackgroundReuses: backgrounds.length, adoptedBackgroundScene: findReusableSceneBackground(places, alias.id)?.sceneId ?? null
  };
}

export async function offlineWorldBenchmark(recording: Recording) {
  const a = await runCorpus(recording);
  const initial = indexed(replaySeed());
  const bStart = performance.now();
  const bRecording = await recordQualityAnalysis(initial, fixtureProvider, '', recording.windows, storyMock, 60, 'synthetic');
  const bReplay = await replayQualityAnalysis(initial, bRecording.recording);
  const bSamples = [];
  for (const gold of corpus) {
    const run = gold.id === 'night-shift';
    bSamples.push(await evaluateProject(run ? bReplay.project : indexed(snapshot(gold.id)), gold, {
      mode: run ? 'offline-replay' : 'saved-snapshot', stages: run ? bReplay.stages : undefined
    }));
  }
  const peopleA = peopleBase(), placesA = placeBase();
  const peopleB = withPeopleIndex(peopleA), placesB = withPlacesIndex(placesA);
  const extraGold = peopleGold();
  const extraA = await evaluateProject(peopleA, extraGold, { mode: 'saved-snapshot' });
  const extraB = await evaluateProject(peopleB, extraGold, { mode: 'saved-snapshot' });
  const proposalCount = peopleB.worldBible?.links.length ?? 0;
  return { mode: 'fixed-transport-and-snapshots', A: a.metrics, B: aggregateQualityMetrics(bSamples),
    baselineInputs: { samples: a.samples.length, readingWindows: recording.windows, sameGold: true, sameSimulator: true },
    bTimeMs: Math.round(performance.now() - bStart), bTransportExchanges: bRecording.recording.exchanges.length,
    targeted: { A: resourceCheck(peopleA, placesA), B: resourceCheck(peopleB, placesB),
      approvedAliasBackgroundSource: 'same fixed approved image bytes',
      evidenceBinding: 'character source proposal, location human-confirmed reversible equivalence',
      candidateLinks: proposalCount, pendingLinks: peopleB.worldBible?.links.filter(row => row.status === 'candidate').length ?? 0,
      gold: { A: numbers(extraA), B: numbers(extraB) } },
    bSamples: bSamples.map(sample => ({ id: sample.id, issues: sample.issues.map(issue => issue.code) })) };
}

export async function liveWorldBenchmark(config: TextProviderConfig, key: string, fetcher: typeof fetch = fetch) {
  const model = { ...config, maxTokens: Math.min(config.maxTokens, 1700), timeoutMs: Math.min(config.timeoutMs, 20000) };
  const project = realModelSeed();
  const since = performance.now();
  const scopedFetch = (maximum: number) => {
    const counted = measureTextRequests(fetcher);
    const request: typeof fetch = async (input, init) => {
      if (counted.usage.requests >= maximum) throw new Error('真实评测已达到请求上限。');
      return counted.fetch(input, init);
    };
    return { counted, request };
  };
  async function execute(input: Project, transport: ReturnType<typeof scopedFetch>) {
    const began = performance.now();
    const result = await runLayeredAnalysis(input, 0, input.novel.paragraphs.length, model, key, {
      signal: AbortSignal.timeout(80000), fetchFn: transport.request, textOnly: true, forceReanalysis: true
    });
    const elapsedMs = Math.round(performance.now() - began);
    const sample = await evaluateProject(result, peopleGold(), { mode: 'live-model-recording' });
    return { elapsedMs, usage: transport.counted.usage, metrics: numbers(sample),
      stages: sample.stages.map(stage => ({ stage: stage.stage, status: stage.status, requests: stage.requests, reason: stage.reason })),
      candidateLinks: result.worldBible?.links.length ?? 0,
      pendingLinks: result.worldBible?.links.filter(link => link.status === 'candidate').length ?? 0,
      observedActors: result.characters.length };
  }
  const aTransport = scopedFetch(5), bTransport = scopedFetch(5);
  const bIndex = indexed(project);
  const pass = await refineWorldBible(bIndex, { budget: 1 }, model, key, AbortSignal.timeout(28000), fetcher);
  const A = await execute(project, aTransport);
  const B = await execute({ ...bIndex, worldBible: pass }, bTransport);
  return { mode: 'real-text-model, one synthetic sample, text-only', model: model.model, protocol: model.protocol,
    maximumNetworkRequests: 11, pass0: pass.processed.map(({ stats, status, accepted, rejected }) => ({ status, stats, accepted, rejected })),
    calls: A.usage.requests + B.usage.requests + pass.processed.reduce((sum, row) => sum + row.stats.requests, 0),
    elapsedMs: Math.round(performance.now() - since), A, B };
}
