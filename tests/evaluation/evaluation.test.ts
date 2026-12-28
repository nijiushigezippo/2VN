import { describe, expect, it, vi } from 'vitest';
import { createProject } from '../../src/shared/project-utils';
import { GoldCaseSchema, PORTRAIT_AXES, QualityReportSchema, qualityReportDelta, type PortraitReview } from '../../src/shared/quality-evaluation';
import { createLiveStory } from '../../src/main/renpy/live-story';
import { assessSourceIntegrity } from '../../src/main/evaluation/integrity';
import { evaluateProject } from '../../src/main/evaluation/evaluator';
import { qualityFingerprint, recordTextTransport, replayQualityAnalysis } from '../../src/main/evaluation/recording';
import { corpus, replaySeed, snapshot } from './runners/corpus';
import { runCorpus } from './runners/run';
import recording from './recordings/night-shift.json';
import archived from './reports/baseline-v0.3.0.json';
import previous from './reports/baseline-v0.16.0.json';
import preDirection from './reports/baseline-v0.23.0.json';
import preDialogue from './reports/baseline-v0.26.1.json';
import preCast from './reports/baseline-v0.26.2.json';
import baseline from './reports/baseline-v0.31.0.json';

describe('offline generation quality', () => {
  it('replays the fixed wire responses through the current pipeline twice without network', async () => {
    const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    try {
      const initial = replaySeed();
      const before = qualityFingerprint(initial);
      const [left, right] = await Promise.all([runCorpus(recording as Parameters<typeof runCorpus>[0]), runCorpus(recording as Parameters<typeof runCorpus>[0])]);
      const decisions = (report: typeof left) => report.samples.map(s => ({
        source: s.metrics.sourceExact, selected: s.units.map(u => [u.id, u.command, u.selected?.fingerprint]),
        issues: s.issues, requests: s.metrics.textRequests, rollback: s.metrics.rollbackAgreement
      }));
      expect(decisions(left)).toEqual(decisions(right));
      expect(left.samples).toHaveLength(5);
      expect(left.metrics.speakerAccuracy.value).toBe(1);
      expect(left.metrics.dialogueType.value).toBe(1);
      expect(left.samples.every(s => s.metrics.sourceExact.value === 1)).toBe(true);
      expect(qualityFingerprint(initial)).toBe(before);
      expect(external).not.toHaveBeenCalled();
    } finally { external.mockRestore(); }
  });

  it('rejects changed initial state, mismatched request and unused responses without recovery traffic', async () => {
    const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    try {
      await expect(replayQualityAnalysis({ ...replaySeed(), updatedAt: '2026-01-01' }, recording)).rejects.toThrow('初始状态');
      const damaged = structuredClone(recording);
      damaged.exchanges[0].requestKey = '0'.repeat(64);
      await expect(replayQualityAnalysis(replaySeed(), damaged)).rejects.toThrow('没有网络回退');
      await expect(replayQualityAnalysis(replaySeed(), { ...recording,
        exchanges: [...recording.exchanges, recording.exchanges[0]] })).rejects.toThrow('只消费了');
      expect(external).not.toHaveBeenCalled();
    } finally { external.mockRestore(); }
  });

  it('checks decoded final Ren’Py commands and catches rewritten, missing and duplicated text', () => {
    const project = createProject('  甲 %% [{〖 " \\ 字。\r\n  \r\n乙来了。\n丙。', '转义回归');
    const live = createLiveStory(project);
    expect(assessSourceIntegrity(project, live)).toMatchObject({ exact: true, matched: 3 });
    const filename = [...live.files.keys()].find(file => file.startsWith('game/chapters/'))!;
    const script = String(live.files.get(filename));
    for (const variant of [
      script.replace('乙来了。', '改写了。'),
      script.replace(/^[^\n]*乙来了。[^\n]*\n/m, ''),
      script.replace(/(^[^\n]*乙来了。[^\n]*\n)/m, '$1$1')
    ]) {
      const corrupted = { ...live, files: new Map(live.files).set(filename, variant) };
      expect(assessSourceIntegrity(project, corrupted).exact).toBe(false);
    }
  });

  it('keeps transport data local, redacts secrets and enforces the request budget', async () => {
    const secret = 'fixture-unprintable-local-secret';
    const transport = recordTextTransport(vi.fn(async () => Response.json({ api_key: secret, token: 'other-secret',
      value: `Bearer ${secret}` })), [secret], 1);
    const request = { method: 'POST', headers: { 'x-api-key': secret },
      body: JSON.stringify({ model: 'fake', content: '文本', admin: { access_token: secret } }) };
    await transport.fetch('http://private-host.invalid/path?key=abc', request);
    const serialized = JSON.stringify(transport.records);
    expect(serialized).toContain('[REDACTED]');
    expect(serialized).not.toMatch(/fixture-unprintable|other-secret|private-host|x-api-key/);
    await expect(transport.fetch('http://private-host.invalid', request)).rejects.toThrow('请求预算');
    expect(() => transport.assertBudget()).toThrow('未写入不完整录制');
  });

  it('detects early reuse, location mismatch and missing assets without passing unreviewed image content', async () => {
    const original = corpus.find(item => item.id === 'station-weather')!;
    const project = snapshot(original.id);
    const gold = GoldCaseSchema.parse({ ...original,
      reveals: [{ assetId: 'fixture-bg-1', after: { paragraphId: 'p-6', quote: '木箱没有挪动。' } }] });
    const result = await evaluateProject(project, gold, { mode: 'saved-snapshot' });
    expect(result.issues.some(issue => issue.code === 'ASSET_REVEAL')).toBe(true);
    expect(result.metrics.rollbackAgreement.value).toBe(1);
    expect(result.metrics.backgroundContentMatch.value).toBeNull();
    expect(result.metrics.renderedAgreement.value).toBeNull();
    const missingGold = corpus.find(item => item.id === 'continuity-gap')!;
    const missing = await evaluateProject(snapshot(missingGold.id), missingGold, { mode: 'saved-snapshot' });
    expect(missing.metrics.missedCuts.value).toBeGreaterThan(0);
    expect(missing.units.some(unit => unit.structural === 'neutral_fallback')).toBe(true);
    expect(missing.issues.some(issue => issue.code === 'ASSET_MISSING')).toBe(true);
  });

  it('binds independent content, rendering and portrait reviews to the tested position and asset', async () => {
    const caseData = corpus.find(item => item.id === 'station-weather')!;
    const assetProject = snapshot(caseData.id);
    const measured = await evaluateProject(assetProject, caseData, { mode: 'saved-snapshot' });
    const target = measured.units.find(unit => unit.selected?.fingerprint)!;
    const gold = GoldCaseSchema.parse({ ...caseData, imageReviews: [{
      at: { paragraphId: target.paragraphId, quote: target.text!.trim() }, image: target.selected!.fingerprint,
      outcome: 'mismatch', reviewer: 'fixture reviewer', note: '人工比较测试注入'
    }] });
    const reviewed = await evaluateProject(assetProject, gold, { mode: 'saved-snapshot',
      observations: { render: [{ unitId: target.id, background: 'different', portrait: null, cg: null,
        reviewer: 'fixture reviewer', note: '实际观察与指令冲突' }] } });
    expect(reviewed.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['IMAGE_CONTENT', 'RENDER_MISMATCH']));
    expect(reviewed.metrics.backgroundContentMatch).toMatchObject({ numerator: 0, denominator: 1, value: 0 });

    const replay = await replayQualityAnalysis(replaySeed(), recording);
    const portraitGold = corpus[0];
    const assets = await evaluateProject(replay.project, portraitGold, { mode: 'offline-replay' });
    const pair = assets.portraits[0];
    const axes = Object.fromEntries(PORTRAIT_AXES.map(axis => [axis, axis === 'face' ? 'mismatch' : 'unknown'])) as PortraitReview['axes'];
    const review = { characterId: pair.characterId, baseline: pair.baseline, candidate: pair.candidate,
      origin: 'manual' as const, axes, reviewer: '人工', note: '人脸冲突测试' };
    const result = await evaluateProject(replay.project, portraitGold, { mode: 'offline-replay',
      portraitReviews: [review, { ...review, candidate: '0'.repeat(64) }] });
    expect(result.portraitReviews).toHaveLength(1);
    expect(result.metrics.portraitConsistency).toMatchObject({ denominator: 1, value: 0 });
    expect(result.issues.some(issue => issue.code === 'CHARACTER_DRIFT' && !issue.replayable)).toBe(true);
  });

  it('compares compatible measurements only and keeps the published baseline synthetic', async () => {
    const old = QualityReportSchema.parse(baseline);
    const current = await runCorpus(recording as Parameters<typeof runCorpus>[0]);
    expect(old.private).toBe(false);
    // The old prompt wire format must not be compared as the same experiment.
    expect(qualityReportDelta(QualityReportSchema.parse(archived), current)).toBeNull();
    expect(qualityReportDelta(QualityReportSchema.parse(previous), current)).toBeNull();
    expect(qualityReportDelta(QualityReportSchema.parse(preDirection),current)).toBeNull();
    expect(qualityReportDelta(QualityReportSchema.parse(preDialogue),current)).toBeNull();
    expect(qualityReportDelta(QualityReportSchema.parse(preCast),current)).toBeNull();
    expect(qualityReportDelta(old, current)?.sourceIntegrity).toBe(0);
    expect(qualityReportDelta(old, current)?.backgroundContentMatch).toBeNull();
    expect(qualityReportDelta(old, { ...current, configurationFingerprint: 'f'.repeat(64) })).toBeNull();
    expect(qualityReportDelta(old, { ...current, rules: 'changed' })).toBeNull();
  });
});
