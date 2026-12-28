import { corpus, fixtureProvider, replaySeed, snapshot, storyMock } from './corpus';
import { evaluateProject, makeQualityReport } from '../../../src/main/evaluation/evaluator';
import { qualityRedactor, recordQualityAnalysis, replayQualityAnalysis, recordingProfile } from '../../../src/main/evaluation/recording';
import type { Recording } from '../../../src/main/evaluation/recording';
import { GoldCaseSchema } from '../../../src/shared/quality-evaluation';
import { APP_VERSION } from '../../../src/shared/constants';

export { evaluateProject, makeQualityReport, qualityRedactor, recordQualityAnalysis, replayQualityAnalysis, recordingProfile, GoldCaseSchema };
export { TextProviderConfigSchema, validateProjectImport } from '../../../src/shared/schema';
export { readProjectBundle, isProjectBundle } from '../../../src/main/project-bundle';
export { bootstrapWorldBible, confirmWorldWindow } from '../../../src/shared/worldbible';
export { corpus, fixtureProvider, replaySeed, snapshot, storyMock };

export function makeSyntheticRecording() {
  return recordQualityAnalysis(replaySeed(), fixtureProvider, '', [[0, 3], [3, 8]], storyMock, 60, 'synthetic');
}

export async function runCorpus(recording: Recording) {
  const replay = await replayQualityAnalysis(replaySeed(), recording);
  const samples = [];
  const savedSnapshots = [];
  for (const gold of corpus) {
    const active = gold.id === 'night-shift';
    const project = active ? replay.project : snapshot(gold.id);
    if (!active) savedSnapshots.push(project);
    samples.push(await evaluateProject(project, gold, {
      mode: active ? 'offline-replay' : 'saved-snapshot', stages: active ? replay.stages : undefined
    }));
  }
  return makeQualityReport(APP_VERSION === '0.3.0' ? 'V0.3.0 离线合成基线' : `V${APP_VERSION} 离线合成回归`, corpus, samples, {
    origin: 'synthetic', replay: recording.config, windows: recording.windows, inputs: recording.initialFingerprint, savedSnapshots,
    exchanges: recording.exchanges.map(({ requestKey, status, body, error }) => [requestKey, status, body, error])
  }, false, ['本报告使用人工小说、人工金标、固定模型响应和合成场景字节。', '原生 Ren’Py 渲染与图片内容均需要独立人工观察。']);
}
