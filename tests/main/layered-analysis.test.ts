import { describe, expect, it } from 'vitest';
import { applyPortraitRepair, enrollVerifiedPortraits, portraitRepairs, requeuePortraits } from '../../src/shared/portrait-queue';
import { recoverPortraitDrafts } from '../../src/shared/portrait-repair';
import { bootstrapWorldBible } from '../../src/shared/worldbible';
import { mergeSelectedCharacters } from '../../src/shared/character-identity';
import type { ReadingPreparationProgress } from '../../src/shared/bridge';
import { applySceneRepair, requeueScenes, sceneRepairs } from '../../src/shared/scene-repair';
import { repairScenePrompt, retryCharacterPrompt, retryLayeredDialogue, retrySceneEnvironment, retryScenePrompt, runLayeredAnalysis } from '../../src/main/layered-analysis';
import { prepareReadingSequence } from '../../src/main/reading-preparation';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { sourceBatches } from '../../src/main/analysis-batches';
import { AppSettingsSchema, CharacterSchema, DialogueLineSchema, SceneSchema, TextProviderConfigSchema } from '../../src/shared/schema';
import { applyCharacterPromptRetry, applyReadingPreparation, approveReadingCharacter, approveReadingPlan, bookSourceFingerprint, getBookPreparationPending, getReadingAssetQueue, selectReadingCharacters } from '../../src/shared/reading-flow';
import { resolvePresentationBackground } from '../../src/shared/presentation-scene';
import { assetSourceFingerprint } from '../../src/shared/portrait-cutout';
import { buildImagePrompt, getReadablePortraitTarget, previewBasePortraitPrompt } from '../../src/shared/visual-workflow';
import { addApprovedExpression, approvedBaseProject, approvedScene, DESIGN, PORTRAIT, STYLE } from '../helpers/visual-fixture';
import benchmarks from '../helpers/pipeline-benchmark.json';

const ref = (index: number, quote: string) => ({ paragraphId: `p-${index}`, quote });
const config = TextProviderConfigSchema.parse({ baseUrl: 'http://127.0.0.1:8000/v1', model: 'test-model' });

function fixture() {
  const project = createProject(benchmarks[0].source, '回归样本');
  project.visualStyle = { ...project.visualStyle, ...STYLE };
  return project;
}

const pureEnvironment = {
  description: '青石值班室内有木桌、石墙和一扇窗',
  layout: '后方一扇窗，木桌沿墙摆放，前景开阔', camera: '平视中景广角',
  objects: ['木桌', '窗户'], ambient: '安静', timeOfDay: '不明', lighting: '窗边柔和光线',
  weather: '不明', materials: ['青石', '木材'], inferredAdditions: []
};

function service(factsResponse?: { facts?: unknown; locations?: unknown[] }, overrides: {
  identities?: unknown[];
  factsFailure?: (anthropic: boolean) => Response;
  recoveredLocations?: unknown[];
  environment?: (ids: string[], user: string) => unknown;
  design?: (user: string) => unknown;
  closeups?: unknown[];
  staging?: string;
} = {}) {
  let broken = true;
  const calls: string[] = [];
  const outputBudgets: number[] = [];
  const fetchFn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    outputBudgets.push(body.max_completion_tokens ?? body.max_tokens);
    const system: string = body.system ?? body.messages[0].content;
    const user: string = body.messages.at(-1).content;
    let payload: unknown;
    if (system.startsWith('只提取')) {
      calls.push('facts');
      if (overrides.factsFailure) return overrides.factsFailure(!!body.system);
      payload = factsResponse ?? { facts: [
        { kind: 'event', frames: ['current', 'flashback', 'dream'], certainty: 'explicit',
          evidence: ref(2, '小岑回忆起她梦见银色走廊') },
        { kind: 'location', frames: ['current'], certainty: 'explicit', evidence: ref(0, '小岑走进青石值班室') }
      ], locations: [
        { name: '青石值班室', frame: 'current', entry: ref(0, '小岑走进青石值班室'), through: 'p-3' },
        { name: '银色走廊', frame: 'dream', entry: ref(2, '她梦见银色走廊'), through: 'p-2' }
      ] };
    } else if (system.startsWith('只补提')) {
      calls.push('locations');
      payload = { locations: overrides.recoveredLocations ?? [] };
    } else if (system.startsWith('只识别')) {
      calls.push('identity');
      payload = { identities: overrides.identities ?? (factsResponse ? [] : [{ name: '小岑', evidence: ref(0, '小岑走进青石值班室'), presence: 'present' }]) };
    } else if (system.includes('视觉小说场景导演') && overrides.staging) {
      calls.push('staging');
      const {source}=JSON.parse(user);
      payload={timeline:[{from:source[0].id,through:source.at(-1).id,location:overrides.staging,
        frame:'current',kind:'establish',quote:source[0].text,reason:'事件现场'}]};
    } else if (system.startsWith('只把原文转换成可演出的剧本行')) {
      calls.push('dialogue');
      const { context } = JSON.parse(user);
      payload = { dialogueLines: context.catalog.paragraphs.map((part: {
        paragraphId: string;
        fragments: { anchors: { fragmentId: string; type: string }[] }[];
      }) => ({
        paragraphId: part.paragraphId,
        anchors: part.fragments.flatMap(f => f.anchors).map(candidate => ({ ...candidate,
          ...(candidate.type === 'dialogue' && context.known.length
            ? { speakerId: context.known[0].id, speakerName: '小岑' } : {}) }))
      })) };
    } else if (system.includes('背景环境整理助手')) {
      calls.push('environment');
      const ids = [...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(match => match[1]);
      payload = overrides.environment ? overrides.environment(ids, user) :
        { environments: ids.map(sceneId => ({ sceneId, environment: pureEnvironment })) };
    } else if (system.includes('角色视觉设计助手')) {
      calls.push('design');
      payload = overrides.design ? overrides.design(user) : PORTRAIT;
    } else if (system.includes('原文核对员')) {
      payload={reviews:JSON.parse(user).entries.map((entry:{id:string})=>({id:entry.id,matchesSource:true}))};
    } else if (system.startsWith('只规划')) {
      calls.push('director');
      payload = broken ? { missing: true } : { shotProposals: [{
        kind: 'keep_current_shot', narrativeLayer: 'current', start: ref(1, '值班员小岑说'),
        end: ref(3, '她把钥匙放在桌上')
      }], ...(overrides.closeups ? { closeups: overrides.closeups } : {}) };
    } else throw new Error('Unexpected stage');
    if (body.system) return Response.json({ content: [{ type: 'text', text: JSON.stringify(payload) }],
      stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 } });
    return Response.json({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 } });
  };
  return { fetchFn, calls, outputBudgets, recover: () => { broken = false; } };
}

describe('portrait repair', () => {
  const respond = (payload: unknown) => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
  });
  const characterId = 'char-hualong';
  const identity = { name: '画龙', presence: 'present' as const, evidence: ref(0, '画龙') };
  function original() {
    const book = createProject('名单中有画龙。\n画龙说：“好。”后来才换上红衣。', '立绘修复');
    book.visualStyle = { ...book.visualStyle, ...STYLE };
    return book;
  }
  function failed() {
    const book = original();
    book.characters = [CharacterSchema.parse({ id: characterId, name: identity.name })];
    book.storyState = { facts: [], conflicts: [], identities: [{ characterId, presence: identity.presence,
      evidence: { ...identity.evidence }, appearance: [], provisional: false }], windows: [{ start: 0, end: 2,
      fingerprint: 'legacy', reports: [{ stage: 'design', targetId: characterId, status: 'failed', failure: 'format',
        reason: '立绘草稿未通过原文核对。缺乏制服依据。', attempts: 2, requests: 4, elapsedMs: 0,
        estimated: false, cached: false, inputTokens: 0, outputTokens: 0 }] }], bookPreparation: {
      totalWindows: 1, sourceFingerprint: bookSourceFingerprint(book), pending: [], visualReviews: {},
      sourceChecks: [{ start: 0, end: 2, facts: true, coverage: true, identity: true, closeups: true }]
    } };
    return book;
  }

  it.each(['accepted', 'refused', 'malformed'])('reviews a neutral replacement after two rejections: %s', async outcome => {
    const book = original();
    const base = service({ facts: [] }, { identities: [identity] });
    const requests: string[] = [];
    const reviews: string[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      if (system.startsWith('逐段核对')) return respond({ checkedParagraphIds: ['p-0', 'p-1'], locations: [], identities: [] });
      if (system.includes('角色视觉设计助手')) {
        requests.push(user);
        return respond({ portraitPrompt: requests.length === 1 ? '佩戴警徽，穿藏蓝制服。' : '肩上有队徽，穿制服夹克。' });
      }
      if (system.includes('原文核对员')) {
        const row = JSON.parse(user).entries[0];
        reviews.push(user);
        if (reviews.length === 3 && outcome === 'malformed') return respond({});
        return respond({ reviews: [{ id: row.id, matchesSource: reviews.length === 3 && outcome === 'accepted',
          reason: '制服缺乏原文依据' }] });
      }
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(book, 0, 2, config, '', { wholeBook: true, fetchFn });
    expect(requests).toHaveLength(2);
    expect(reviews).toHaveLength(3);
    expect(requests[1]).toContain('制服缺乏原文依据');
    expect(requests[1]).toContain('佩戴警徽');
    expect(requests.join() + reviews.join()).not.toContain('红衣');
    expect(reviews[2]).not.toMatch(/制服|警徽|队徽/);
    const draft = validateProject(JSON.parse(JSON.stringify(applyReadingPreparation(book, result))));
    const { id, visualDesign } = draft.characters[0];
    expect(visualDesign.portraitPrompt).toContain('单人半身像');
    const plan = approveReadingPlan(draft);
    const accepted = outcome === 'accepted';
    expect(!!visualDesign.pendingPortraitReview).toBe(!accepted);
    expect(!!draft.storyState?.bookPreparation?.visualReviews?.[id]).toBe(accepted);
    expect(getReadingAssetQueue(plan).map(t => t.id)).toEqual(accepted ? [id] : []);
    const ready = accepted ? plan : approveReadingCharacter(plan, id);
    expect(getReadingAssetQueue(ready).map(t => t.id)).toEqual([id]);
    expect(ready.characters[0].visualDesign.pendingPortraitReview).toBeUndefined();
    expect(buildImagePrompt(ready, { type: 'character', id }).positive).not.toMatch(/制服|警徽|队徽|红衣/);
  });

  it('repairs old audit failures once and preserves user work, unrelated failures and missing evidence', () => {
    const book = failed();
    const patched = recoverPortraitDrafts(book);
    expect(patched.characters[0].visualDesign).toMatchObject({ version: 1, pendingPortraitReview: true });
    expect(recoverPortraitDrafts(patched)).toBe(patched);
    expect(book.characters[0].visualDesign.version).toBe(0);
    const character = book.characters[0];
    character.prompt = '保留我的提示词';
    expect(recoverPortraitDrafts(book)).toBe(book);
    character.prompt = '';
    character.visualDesign.version = 2;
    expect(recoverPortraitDrafts(book)).toBe(book);
    character.visualDesign.version = 0;
    book.storyState!.windows[0].reports[0].reason = '其他格式错误';
    expect(recoverPortraitDrafts(book)).toBe(book);
    book.storyState!.windows[0].reports[0].reason = '立绘草稿未通过原文核对';
    book.storyState!.identities[0].evidence.quote = '原文没有这句话';
    expect(recoverPortraitDrafts(book)).toBe(book);
  });

  function deferredBook() {
    const book = failed();
    book.readingPlan = { ...book.readingPlan, startIdx: 0, endIdx: 2, status: 'draft' };
    return recoverPortraitDrafts(approveReadingPlan(book));
  }

  it('automatically repairs in-scope drafts once, and queues the reviewed version automatically', async () => {
    const book = deferredBook();
    expect(portraitRepairs(book).map(c => c.id)).toEqual([characterId]);
    const retry = await retryCharacterPrompt(book, characterId, config, '', new AbortController().signal, async (_, init) => {
      const [system] = JSON.parse(String(init?.body)).messages;
      return respond(system.content.includes('原文核对员')
        ? { reviews: [{ id: characterId, matchesSource: true }] } : PORTRAIT);
    });
    const repaired = validateProject(JSON.parse(JSON.stringify(applyPortraitRepair(book, retry))));
    expect(portraitRepairs(repaired)).toEqual([]);
    expect(() => applyPortraitRepair(repaired, retry)).toThrow(/变更/);
    expect(repaired.characters[0].visualDesign.portraitRepair).toBeUndefined();
    expect(getReadingAssetQueue(repaired).map(t => t.id)).toEqual([characterId]);
    expect(repaired.readingPlan.approvedAt).toBe(book.readingPlan.approvedAt);
    expect(enrollVerifiedPortraits(repaired)).toBe(repaired);
    const legacy = applyCharacterPromptRetry(book, retry);
    expect(getReadingAssetQueue(enrollVerifiedPortraits(legacy)).map(t => t.id)).toEqual([characterId]);
    legacy.characters[0].visualDesign.portraitRepair = 'verified';
    expect(getReadingAssetQueue(enrollVerifiedPortraits(legacy)).map(t => t.id)).toEqual([characterId]);
    legacy.characters[0].visualDesign.portraitPrompt = '已经修改的外观描述';
    expect(enrollVerifiedPortraits(legacy)).toBe(legacy);
  });

  it('remembers exhausted repairs after reopen and only requeues them on demand', async () => {
    const book = deferredBook();
    const result = await retryCharacterPrompt(book, characterId, config, '', new AbortController().signal, async () => respond({}));
    const exhausted = validateProject(JSON.parse(JSON.stringify(applyPortraitRepair(book, result))));
    expect(portraitRepairs(exhausted)).toEqual([]);
    expect(portraitRepairs(exhausted, true)).toHaveLength(1);
    expect(enrollVerifiedPortraits(exhausted)).toBe(exhausted);
    expect(portraitRepairs(requeuePortraits(exhausted))).toHaveLength(1);
    expect(getReadingAssetQueue(exhausted)).toEqual([]);
  });

  it('skips user drafts, unsupported identities, inactive plans and text-only projects', () => {
    const book = deferredBook();
    expect(portraitRepairs({ ...book, readingMode: 'text' })).toEqual([]);
    expect(portraitRepairs({ ...book, readingPlan: { ...book.readingPlan, status: 'draft' } })).toEqual([]);
    const c = book.characters[0];
    expect(portraitRepairs({ ...book, characters: [{ ...c, artDraft: '用户手稿' }] })).toEqual([]);
    expect(portraitRepairs({ ...book, characters: [{ ...c, visualDesign: { ...c.visualDesign, status: 'edited' } }] })).toEqual([]);
    book.storyState!.identities[0].presence = 'mentioned';
    expect(portraitRepairs(book)).toEqual([]);
  });

  it('repairs a single-character request and never retries a cancelled request', async () => {
    const book = recoverPortraitDrafts(failed());
    const repaired = '短发，浅灰素面上衣，双肩自然放松。';
    const controller = new AbortController();
    let calls = 0;
    const retry = () => retryCharacterPrompt(book, characterId, config, '', controller.signal, async () => {
      calls++;
      if (calls === 5) controller.abort();
      return calls % 2 ? respond({ portraitPrompt: calls === 3 ? repaired : '身穿藏蓝色警服，佩戴警徽。' })
        : respond({ reviews: [{ id: characterId, matchesSource: calls === 4, reason: '无警服依据' }] });
    });
    const updated = applyCharacterPromptRetry(book, await retry());
    expect(calls).toBe(4);
    expect(updated.characters[0].visualDesign.portraitPrompt).toBe(repaired);
    expect(updated.characters[0].visualDesign.pendingPortraitReview).toBeUndefined();
    expect(updated.storyState?.bookPreparation?.visualReviews?.[characterId]).toBeTruthy();
    await expect(retry()).rejects.toThrow(/取消/);
    expect(calls).toBe(5);
  });
});

describe('layered preparation', () => {
  it.each(['present', 'mentioned'] as const)('retries one %s character prompt without changing the cast', async presence => {
    const project = createProject('有人提起二哥。\n二哥后来换了一件红衣。', '单角色提示词');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    project.characters = [CharacterSchema.parse({ id: 'char-brother', name: '二哥' }),
      CharacterSchema.parse({ id: 'char-other', name: '其他人' })];
    project.storyState = { facts: [], identities: [{ characterId: 'char-brother', presence,
      provisional: false, evidence: ref(0, '二哥'), appearance: [] }], conflicts: [], windows: [], bookPreparation: {
      totalWindows: 1, sourceFingerprint: bookSourceFingerprint(project), pending: [],
      sourceChecks: [{ start: 0, end: 2, facts: true, coverage: true, identity: true, closeups: true }]
    } };
    const requests: string[] = [];
    const fetchFn: typeof fetch = async (_, init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      const system = messages[0].content;
      const user = messages.at(-1).content;
      requests.push(user);
      const payload = system.includes('原文核对员') ? { reviews: [{ id: 'char-brother', matchesSource: true }] } : PORTRAIT;
      return Response.json({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] });
    };
    expect(getBookPreparationPending(project)).toEqual([]);
    const signal = new AbortController().signal;
    const retry = await retryCharacterPrompt(project, 'char-brother', config, '', signal, fetchFn);
    const updated = applyCharacterPromptRetry(project, retry);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('[p-0]');
    expect(requests.join()).not.toContain('红衣');
    expect(updated.characters[0].visualDesign).toMatchObject({ ...PORTRAIT, status: 'unreviewed' });
    expect(updated.characters[1]).toBe(project.characters[1]);
    expect(updated.storyState?.identities).toBe(project.storyState.identities);
    expect(selectReadingCharacters(updated, 0, 2).map(item => item.id)).toEqual(presence === 'present' ? ['char-brother'] : []);
    expect(getBookPreparationPending(updated)).toEqual([]);
  });
  const locationFact = { kind: 'location', frames: ['current'], certainty: 'explicit', subject: '青石值班室',
    evidence: ref(0, '小岑走进青石值班室') };

  it('prepares a portrait for a mentioned character promoted by a verified line of dialogue',async()=>{
    const provider=service(undefined,{identities:[{name:'小岑',presence:'mentioned',evidence:ref(0,'小岑')}]});
    provider.recover();
    const updated=await runLayeredAnalysis(fixture(),0,4,config,'',{signal:new AbortController().signal,fetchFn:provider.fetchFn});
    expect(updated.storyState?.identities[0].presence).toBe('mentioned');
    expect(selectReadingCharacters(updated,0,4).map(c=>c.name)).toContain('小岑');
    expect(updated.characters.find(c=>c.name==='小岑')?.visualDesign.portraitPrompt).toBeTruthy();
    expect(provider.calls.indexOf('design')).toBeGreaterThan(provider.calls.indexOf('dialogue'));
  });
  it('keeps a grounded insert when the director omits only its prompt', async () => {
    const provider = service(undefined, { closeups: [{ start: ref(3, '她把钥匙放在桌上'),
      end: ref(3, '她把钥匙放在桌上'), focus: '钥匙', presentation: 'full' }] });
    provider.recover();
    const project = await runLayeredAnalysis(fixture(), 0, 4, config, '', {
      signal: new AbortController().signal, fetchFn: provider.fetchFn
    });
    expect(project.scenes.find(s => s.closeup)).toMatchObject({ prompt: '', cgPresentation: 'full', promptStatus: 'unreviewed' });
    expect(sceneRepairs(approveReadingPlan(project)).map(s => s.closeupFocus)).toContain('钥匙');
  });

  it('compiles director closeups into approved illustration scenes', async () => {
    const project = fixture();
    const provider = service(undefined, {
      closeups: [{
        start: ref(3, '她把钥匙放在桌上'),
        end: ref(3, '她把钥匙放在桌上'),
        focus: '钥匙',
        visualPrompt: '木桌上的钥匙特写，冷光从窗口照进来，背景虚化，金属表面有磨损痕迹',
        props: ['钥匙'],
        presentation: 'closeup'
      }]
    });
    provider.recover();
    const result = await runLayeredAnalysis(project, 0, 4, config, '', {
      signal: new AbortController().signal, fetchFn: provider.fetchFn
    });
    const closeup = result.scenes.find(scene => scene.closeup === true);
    expect(closeup).toMatchObject({
      type: 'illustration',
      paragraphStartIdx: 3,
      paragraphEndIdx: 4,
      cgPresentation: 'closeup',
      closeupFocus: '钥匙',
      promptStatus: 'approved',
      promptVersion: 1,
      requiredObjects: ['钥匙']
    });
    expect(closeup?.prompt).toContain('钥匙特写');
  });

  it('keeps showing the pending facts request after style validation and eventually returns the reading plan', async () => {
    const project = fixture();
    project.visualStyle = createProject('测试。', '测试').visualStyle;
    const provider = service();
    provider.recover();
    let unblockFacts!: () => void;
    const waiting = new Promise<void>(resolve => { unblockFacts = resolve; });
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      if (messages[0].content.includes('全书风格审阅助手')) {
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(STYLE) } }] });
      }
      if (messages[0].content.startsWith('只提取')) await waiting;
      return provider.fetchFn(url, init);
    };
    const updates: ReadingPreparationProgress[] = [];
    let overlap!: () => void;
    const styleFinished = new Promise<void>(resolve => { overlap = resolve; });
    const result = prepareReadingSequence(project, 0, 4, config, '', { fetchFn, onProgress: event => {
      updates.push(event);
      if (event.message.startsWith('全书风格已校验')) overlap();
    } });
    try {
      await styleFinished;
      expect(updates.at(-1)).toMatchObject({ stage: 'facts', completed: 0, total: 0 });
      expect(updates.at(-1)?.message).toContain('正在等待模型响应');
    } finally {
      unblockFacts();
    }
    const applied = applyReadingPreparation(project, await result);
    expect(applied.scenes[0].prompt).toContain('青石值班室');
    expect(applied.characters[0].visualDesign.portraitPrompt).toBe(PORTRAIT.portraitPrompt);
    expect(updates.at(-1)).toMatchObject({ stage: 'analysis', completed: 1, total: 1 });
  });

  it.each(['openai-chat', 'anthropic-messages'] as const)('recovers grounded backgrounds after a truncated facts response using %s', async protocol => {
    const project = createProject('积雪盖住了台阶。她看到女生宿舍楼下多了一个雪人。\n\n她讲起昨晚梦见银色走廊。', '场景补提');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const location = { name: '女生宿舍楼下', frame: 'current', entry: ref(0, '她看到女生宿舍楼下多了一个雪人'), through: 'p-1' };
    const provider = service(undefined, {
      identities: [],
      factsFailure: anthropic => Response.json(anthropic
        ? { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"facts":[' }] }
        : { choices: [{ finish_reason: 'length', message: { content: '{"facts":[' } }] }),
      staging:'女生宿舍楼下',
      recoveredLocations: [location, { name: '银色走廊', frame: 'current', entry: ref(1, '银色走廊') }],
      environment: (ids, user) => {
        expect(user).toContain('积雪盖住了台阶');
        expect(user).not.toContain('银色走廊');
        return { environments: ids.map(sceneId => ({ sceneId, environment: { ...pureEnvironment,
          description: '女生宿舍楼下的积雪与台阶', objects: ['台阶', '门廊'], weather: '雪' } })) };
      }
    });
    const result = await prepareReadingSequence(project, 0, 2, { ...config, protocol, maxTokens: 1000000 }, '', { fetchFn: provider.fetchFn });
    const applied = applyReadingPreparation(project, result);
    expect(applied.scenes).toEqual([expect.objectContaining({ location: '女生宿舍楼下', prompt: expect.stringContaining('积雪与台阶'),
      evidenceRefs: [location.entry] })]);
    expect(applied.novel).toEqual(project.novel);
    expect(provider.calls).toEqual(['facts', 'facts', 'facts', 'locations', 'identity', 'staging', 'dialogue', 'environment']);
    expect(provider.outputBudgets).toEqual([16384, 16384, 16384, 8192, 16384, 16384, 16384, 16384]);
    const reports = applied.storyState?.windows[0].reports;
    expect(reports?.find(report => report.stage === 'facts')).toMatchObject({ failure: 'output_limit', requests: 3, reason: expect.stringContaining('16384') });
    expect(reports?.find(report => report.stage === 'locations')).toMatchObject({ status: 'degraded', accepted: 1, rejected: 1, requests: 1 });
  });

  it('reports an HTTP rate limit without persisting the response body or sending a location retry', async () => {
    const provider = service(undefined, { identities: [], factsFailure: () => new Response('private-provider-detail', { status: 429 }) });
    const result = await prepareReadingSequence(fixture(), 0, 4, config, 'private-key', { fetchFn: provider.fetchFn });
    const reports = result.project.storyState?.windows[0].reports;
    expect(reports?.find(report => report.stage === 'facts')).toMatchObject({ failure: 'http', httpStatus: 429, requests: 1,
      reason: expect.stringContaining('HTTP 429') });
    expect(JSON.stringify(reports)).not.toContain('private-');
    expect(provider.calls).not.toContain('locations');
    expect(result.project.scenes).toEqual([]);
  });

  it('creates usable prompt drafts from a silent character and an anchored setting before any analysis history exists', async () => {
    const project = createProject('雨落窗檐。小岑走进青石值班室。后来墙上挂起一幅蓝画。\n\n小岑换下后来才出现的墨绿衣服。', '首个窗口');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const designInputs: string[] = [];
    const environmentInputs: string[] = [];
    const provider = service({ facts: null, locations: [
      { name: '青石值班室', frame: 'current', entry: locationFact.evidence, through: null, transition: null }
    ] }, {
      identities: [{ name: '小岑', evidence: locationFact.evidence, presence: 'present', appearance: null, aliases: null }],
      design: user => {
        designInputs.push(user);
        return designInputs.length === 1 ? { portraitPrompt: '' } : PORTRAIT;
      },
      environment: (ids, user) => {
        environmentInputs.push(user);
        return { environments: ids.map(sceneId => ({ sceneId, environment: pureEnvironment })) };
      }
    });
    const result = await prepareReadingSequence(project, 0, 1, config, '', { fetchFn: provider.fetchFn });
    const applied = applyReadingPreparation(project, result);
    const [character] = selectReadingCharacters(applied, 0, 1);
    expect(character.visualDesign).toMatchObject({ ...PORTRAIT, status: 'unreviewed' });
    expect(character.appearanceFacts).toEqual([]);
    expect(applied.dialogueLines[0].segments?.every(segment => !segment.speakerId)).toBe(true);
    expect(designInputs).toHaveLength(2);
    expect(designInputs[1]).toContain('[p-0] 雨落窗檐。小岑走进青石值班室。');
    expect(designInputs[1]).not.toContain('墨绿衣服');
    expect(environmentInputs[0]).toContain('雨落窗檐。小岑走进青石值班室');
    expect(environmentInputs[0]).not.toContain('蓝画');
    expect(applied.scenes[0]).toMatchObject({ prompt: expect.stringContaining('青石值班室'), promptStatus: 'unreviewed' });
    const preview = previewBasePortraitPrompt(applied, character.id);
    expect(preview.positive).toContain(DESIGN.face);
    expect(preview.positive).not.toContain(DESIGN.designNotes);
    expect(buildImagePrompt(approveReadingPlan(applied), { type: 'character', id: character.id })).toEqual(preview);
    expect(applied.novel).toEqual(project.novel);
  });

  it('continues character design when the facts layer fails and excludes mention-only identities', async () => {
    const project = createProject('小岑默然站立，等候白姐。', '身份独立验证');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const provider = service({ facts: null }, { identities: [
      { name: '小岑', evidence: ref(0, '小岑默然站立'), presence: 'present' },
      { name: '白姐', evidence: ref(0, '等候白姐'), presence: 'mentioned' }
    ] });
    const result = await prepareReadingSequence(project, 0, 1, config, '', { fetchFn: provider.fetchFn });
    expect(result.project.scenes).toEqual([]);
    expect(selectReadingCharacters(result.project, 0, 1).map(character => character.name)).toEqual(['小岑']);
    expect(result.project.characters.find(character => character.name === '小岑')?.visualDesign.portraitPrompt).toBe(PORTRAIT.portraitPrompt);
    expect(provider.calls).toEqual(['facts', 'facts', 'locations', 'identity', 'dialogue', 'design']);
  });

  it.each([true, false])('retries only the invalid environment, without losing the valid one (repair succeeds: %s)', async repairSucceeds => {
    const project = createProject('小岑走进青石值班室。\n\n北侧的档案室里堆放纸箱。', '并行环境');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const pending: string[][] = [];
    const provider = service({ facts: [], locations: [
      { name: '青石值班室', frame: 'current', entry: locationFact.evidence, through: 'p-1' },
      { name: '档案室', frame: 'current', entry: ref(1, '北侧的档案室里堆放纸箱') }
    ] }, { environment: (ids, user) => {
      pending.push(ids);
      const archive = ids.at(-1)!;
      if (pending.length === 1) return { environments: [
        { sceneId: ids[0], environment: pureEnvironment },
        { sceneId: archive, environment: { ...pureEnvironment, description: '两个人站在档案室里说话' } }
      ] };
      expect(user).toContain('人物动作');
      return { environments: repairSucceeds ? [{ sceneId: archive, environment: { ...pureEnvironment,
        description: '档案室的铁柜和成排纸箱', objects: ['铁柜', '纸箱'] } }] : [] };
    } });
    const result = await prepareReadingSequence(project, 0, 2, config, '', { fetchFn: provider.fetchFn });
    expect(result.project.scenes).toHaveLength(2);
    const [existing, archive] = result.project.scenes;
    expect(pending).toEqual([[existing.id, archive.id], [archive.id]]);
    expect(existing.prompt).toContain('青石值班室');
    if (repairSucceeds) expect(archive.prompt).toContain('档案室');
    else expect(archive.prompt).toBe('');
    expect(resolvePresentationBackground(result.project, 1).scene?.id).toBe(existing.id);
    expect(result.project.storyState?.windows[0].reports.find(report => report.stage === 'environment'))
      .toMatchObject({ requests: 2, accepted: repairSucceeds ? 2 : 1, rejected: repairSucceeds ? 0 : 1 });
  });

  it.each(['openai-chat', 'anthropic-messages'] as const)('carries a verified location and its prompt into the reading plan using %s', async protocol => {
    const project = fixture();
    const provider = service({ facts: [], locations: [{ name: '校园青石值班室', sourceName: '青石值班室', frame: 'current',
      entry: locationFact.evidence, through: 'p-3' }] }, {staging:'青石值班室'});
    provider.recover();
    const progress: string[] = [];
    const prepared = await prepareReadingSequence(project, 0, 4, { ...config, protocol }, '', {
      fetchFn: provider.fetchFn, onProgress: event => {
        if (progress.at(-1) !== event.stage) progress.push(event.stage);
      }
    });
    const applied = applyReadingPreparation(project, prepared);
    expect(applied.scenes).toEqual([expect.objectContaining({ location: '青石值班室', paragraphEndIdx: 4,
      prompt: expect.stringContaining('青石值班室'), promptStatus: 'unreviewed', evidenceRefs: [locationFact.evidence] })]);
    expect(applied.scenes[0].prompt).not.toContain('校园');
    expect(applied.scenes[0].prompt).not.toContain('小岑');
    expect(provider.calls).toEqual(['facts', 'identity', 'staging', 'dialogue', 'environment', 'director']);
    expect(progress).toEqual(['style', ...provider.calls, 'analysis']);
  });

  it.each([
    { label: 'omitted', locations: undefined },
    { label: 'empty', locations: [] },
    { label: 'unanchored', locations: [{ name: '校园青石值班室', frame: 'current', entry: locationFact.evidence, through: 'p-3' }] }
  ])('uses a verified location fact when the scene proposal is $label', async ({ locations }) => {
    const provider = service({ facts: [locationFact], locations });
    provider.recover();
    const result = await runLayeredAnalysis(fixture(), 0, 4, config, '', { signal: new AbortController().signal, fetchFn: provider.fetchFn });
    expect(result.scenes).toEqual([expect.objectContaining({ location: '青石值班室', paragraphEndIdx: 1,
      prompt: expect.stringContaining('青石值班室'), evidenceRefs: [locationFact.evidence] })]);
    expect(provider.calls.filter(stage => stage === 'facts' || stage === 'environment')).toEqual(['facts', 'environment']);
  });

  it('does not restore a dream or a made-up location as the current backdrop', async () => {
    const provider = service({ facts: [{ ...locationFact, subject: '银色走廊', evidence: ref(2, '银色走廊') }],
      locations: [{ name: '校园青石值班室', sourceName: '北楼值班室', frame: 'current',
        entry: locationFact.evidence, through: 'p-3' }] });
    provider.recover();
    const result = await runLayeredAnalysis(fixture(), 0, 4, config, '', { signal: new AbortController().signal, fetchFn: provider.fetchFn });
    expect(result.scenes).toEqual([]);
    expect(provider.calls).not.toContain('environment');
    expect(result.storyState?.windows[0].reports.find(report => report.stage === 'facts'))
      .toMatchObject({ status: 'degraded', reason: expect.stringContaining('1 个地点未通过') });
  });

  it('isolates a failing director and retries with cached validated upstream stages', async () => {
    const start = fixture();
    const provider = service();
    const options = { signal: new AbortController().signal, fetchFn: provider.fetchFn, textOnly: true };
    const first = await runLayeredAnalysis(start, 0, 4, config, '', options);
    expect(provider.calls).toEqual(['facts', 'identity', 'dialogue', 'director', 'director']);
    expect(first.storyState?.facts.find(f => f.frames.includes('dream'))?.certainty).toBe('claimed');
    expect(first.storyState?.facts.some(f => f.frames.length === 3)).toBe(true);
    expect(resolvePresentationBackground(first, 2).scene?.location).toBe('青石值班室');
    expect(first.dialogueLines.find(line => line.paragraphId === 'p-1')?.segments)
      .toEqual(expect.arrayContaining([expect.objectContaining({ speakerName: '小岑' })]));
    const report = first.storyState?.windows[0].reports.find(stage => stage.stage === 'director');
    expect(report).toMatchObject({ status: 'failed', requests: 2, attempts: 2, inputTokens: 200, outputTokens: 40, estimated: false });
    provider.recover();
    const second = await runLayeredAnalysis(first, 0, 4, config, '', options);
    expect(provider.calls.slice(5)).toEqual(['director']);
    expect(second.visualShots).toHaveLength(1);
    expect(second.storyState?.windows[0].reports.filter(stage => stage.cached).map(stage => stage.stage))
      .toEqual(['style', 'facts', 'identity', 'dialogue']);
    expect(validateProject(second).novel).toEqual(start.novel);
  });

  it('requires confirmation for a newly prepared window', async () => {
    const project = fixture();
    const fetchFn: typeof fetch = async () => Response.json({ choices: [{ message: {
      content: '{"facts":[],"locations":[],"identities":[],"dialogueLines":[],"shotProposals":[]}'
    } }] });
    const result = await prepareReadingSequence(project, 0, 4, config, '', { fetchFn });
    const applied = applyReadingPreparation(project, result);
    expect(applied.readingPlan.status).toBe('draft');
    expect(applied.novel).toEqual(project.novel);
  });

  it.each(['classic', 'layered'])('loads settings and approved assets saved with the previous %s flag', async analysisMode => {
    const settings = AppSettingsSchema.parse({ schemaVersion: 1, analysisMode, readingEngine: 'classic', textProvider: config });
    expect(settings).not.toHaveProperty('analysisMode');
    expect(settings.readingEngine).toBe('classic');
    expect(settings.textProvider).toEqual(config);
    const original = approvedScene(approvedBaseProject());
    const approved = approveReadingPlan(original);
    const project = validateProject(JSON.parse(JSON.stringify({ ...approved, readingPlan: { ...approved.readingPlan, analysisMode } })));
    expect(project.readingPlan.status).toBe('approved');
    expect(project.readingPlan).not.toHaveProperty('analysisMode');
    const provider = service({ facts: [], locations: [] });
    provider.recover();
    const prepared = await prepareReadingSequence(project, 0, project.novel.paragraphs.length, settings.textProvider, '', {
      fetchFn: provider.fetchFn
    });
    const applied = applyReadingPreparation(project, prepared);
    expect(applied.readingPlan.status).toBe('draft');
    expect(applied.scenes[0]).toEqual(project.scenes[0]);
    expect(applied.characters[0].basePortrait).toEqual(project.characters[0].basePortrait);
    expect(applied.novel).toEqual(project.novel);
    expect(provider.calls).toContain('facts');
  });

  it('retries only the selected dialogue and compiles lossless source segments', async () => {
    const project = fixture();
    const provider = service();
    const line = await retryLayeredDialogue(project, 'p-1', config, '', new AbortController().signal, provider.fetchFn);
    const paragraph = project.novel.paragraphs[1];
    expect(provider.calls).toEqual(['dialogue']);
    expect(line.paragraphId).toBe(paragraph.id);
    expect(line.segments?.map(segment => paragraph.text.slice(segment.start, segment.end)).join('')).toBe(paragraph.text);
  });

  it('retries a non-current scene environment on demand', async () => {
    const project = createProject('她梦到隔壁宿舍一位女生被杀害。', '梦境场景');
    project.scenes = [SceneSchema.parse({
      id: 'scene-7900', paragraphStartIdx: 0, paragraphEndIdx: 1,
      location: '隔壁宿舍', narrativeFrame: 'dream', type: 'background',
      evidenceRefs: [ref(0, '隔壁宿舍一位女生被杀害')]
    })];
    const provider = service();
    const scene = await retrySceneEnvironment(project, 'scene-7900', config, '',
      new AbortController().signal, provider.fetchFn);
    expect(provider.calls).toEqual(['environment']);
    expect(scene.environment?.description).toBeTruthy();
    expect(scene.prompt.length).toBeGreaterThan(0);
    expect(scene.promptStatus).toBe('unreviewed');
    expect(scene.promptVersion).toBe(1);
    expect(scene.image).toBeNull();
  });

  it('drafts a missing illustration prompt without requesting a background environment', async () => {
    const project = fixture();
    project.scenes = [SceneSchema.parse({ id: 'scene-1', type: 'illustration', closeup: true,
      paragraphStartIdx: 0, paragraphEndIdx: 1, evidenceRefs: [ref(0, '小岑走进青石值班室')] })];
    const fetchFn: typeof fetch = async (_, init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      expect(messages[0].content).toContain('剧情插画');
      expect(JSON.parse(messages.at(-1).content).source).toBe('小岑走进青石值班室');
      return Response.json({ choices: [{ message: { content: '{"visualPrompt":"平视中景，小岑推开值班室的门。"}' }, finish_reason: 'stop' }] });
    };
    const result = await retryScenePrompt(project, 'scene-1', config, '', new AbortController().signal, fetchFn);
    expect(result.scene).toMatchObject({ type: 'illustration', closeup: true, prompt: '平视中景，小岑推开值班室的门。',
      promptStatus: 'unreviewed', promptVersion: 1 });
    expect(result.scene.environment).toBeUndefined();
    expect(project.scenes[0].prompt).toBe('');
  });

  it('checks an abbreviated place against the actual text before painting in a flashback', async () => {
    const project = createProject('十年前，他在校园。\n她跪在停车场附近的一座桥下。\n夜色降临。','地点核对');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const provider = service({ facts: [], locations: [
      { name: '停车场附近的桥下', frame:'flashback', entry:ref(1,'她跪在停车场附近的一座桥下'), through:'p-2' }
    ] });
    provider.recover();
    const result = await runLayeredAnalysis(project,0,3,config,'',{
      signal:new AbortController().signal,fetchFn:provider.fetchFn
    });
    expect(result.scenes.find(s=>s.type==='background' && s.paragraphStartIdx===1)).toMatchObject({
      location:'停车场附近的一座桥下', narrativeFrame:'flashback', paragraphEndIdx:3
    });
  });

  it('creates a flashback background from a cue region and generates its environment', async () => {
    const project = createProject('50年前，长沙镖子岭。\n四个土夫子蹲在土丘上。', '插叙背景');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const provider = service({
      facts: [{ kind: 'event', frames: ['flashback'], certainty: 'explicit', evidence: ref(0, '50年前，长沙镖子岭。') }],
      locations: [{ name: '土丘', sourceName: '土丘', frame: 'flashback', entry: ref(1, '土丘') }]
    });
    provider.recover();
    const result = await runLayeredAnalysis(project, 0, 2, config, '', {
      signal: new AbortController().signal, fetchFn: provider.fetchFn
    });
    const scene = result.scenes.find(item => item.location === '土丘');
    expect(scene).toMatchObject({ narrativeFrame: 'flashback', promptStatus: 'unreviewed' });
    expect(scene?.environment?.description).toBeTruthy();
    expect(scene?.prompt.length).toBeGreaterThan(0);
  });

  it('shares the carried frame with a later batch and recovers its grounded location', async () => {
    const project = createProject([
      '50年前，长沙镖子岭。', '众人等了一会。', '他把绳子向盗洞里拉去。', '他喊：“去镇上的客栈吧！”',
      '回到现在。她坐在书房里。', '她翻开一本书。'
    ].join('\n'), '回忆续段');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const framesByStage = new Map<string, unknown>();
    const fetchFn: typeof fetch = async (_, init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      const system = messages[0].content;
      const user = messages.at(-1).content;
      let payload: unknown;
      if (system.startsWith('只提取') || system.startsWith('只补提') || system.startsWith('逐段核对')) {
        const { source, context } = JSON.parse(user);
        framesByStage.set(system.slice(0, 4), context.sourceFrames);
        expect(source.map((part: { id: string }) => part.id)).toEqual(['p-2', 'p-3', 'p-4', 'p-5']);
        if (system.startsWith('只提取')) payload = { facts: [], locations: [] };
        else if (system.startsWith('只补提')) payload = { locations: [
          { name: '盗洞', frame: 'current', entry: ref(2, '把绳子向盗洞里拉去'), through: 'p-5' },
          { name: '客栈', frame: 'source', entry: ref(3, '去镇上的客栈吧') },
          { name: '盗洞', frame: 'dream', entry: ref(2, '把绳子向盗洞里拉去') }
        ] };
        else payload = { checkedParagraphIds: source.map((part: { id: string }) => part.id), identities: [],
          locations: [{ name: '书房', frame: 'source', entry: ref(4, '她坐在书房里'), through: 'p-5' }] };
      } else if (system.startsWith('只识别')) payload = { identities: [] };
      else if (system.startsWith('只把原文转换')) payload = { dialogueLines: [] };
      else if (system.startsWith('只规划')) payload = { shotProposals: [] };
      else if (system.includes('背景环境整理助手')) {
        const ids = [...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(match => match[1]);
        payload = { environments: ids.map(sceneId => ({ sceneId, environment: pureEnvironment })) };
      } else {
        expect(system).toContain('原文核对员');
        payload = { reviews: JSON.parse(user).entries.map(({ id }: { id: string }) => ({ id, matchesSource: true })) };
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] });
    };
    const result = await runLayeredAnalysis(project, 2, 6, config, '', {
      signal: new AbortController().signal, fetchFn, visualReviews: new Map(), forceReanalysis: true
    });
    expect(framesByStage.size).toBe(3);
    for (const hints of framesByStage.values()) {
      expect(hints).toMatchObject({
        'p-2': { initial: 'flashback', changes: [] },
        'p-4': { initial: 'flashback', changes: [{ frame: 'current', cue: '回到现在' }] }
      });
    }
    expect(result.scenes.map(({ location, narrativeFrame, paragraphEndIdx, prompt }) =>
      [location, narrativeFrame, paragraphEndIdx, !!prompt])).toEqual([
      ['盗洞', 'flashback', 5, true], ['书房', 'current', 6, true]
    ]);
    expect(result.storyState?.windows[0].reports.find(report => report.stage === 'locations')?.locationRejections)
      .toMatchObject([{ location: '客栈', code: 'quote_not_narration' },
        { code: 'frame_mismatch', proposedFrame: 'dream', sourceFrame: 'flashback' }]);
  });

  it('preserves later dialogue when preparing an earlier gap', async () => {
    const project = fixture();
    const existing = DialogueLineSchema.parse({ paragraphId: 'p-3', speakerId: null, speakerName: null, emotion: null, isNarration: true });
    project.dialogueLines = [existing];
    const provider = service({ facts: [] });
    provider.recover();
    const prepared = await prepareReadingSequence(project, 0, 2, config, '', { fetchFn: provider.fetchFn });
    expect(prepared.project.dialogueLines.map(line => line.paragraphId)).toEqual(['p-0', 'p-1', 'p-3']);
    expect(prepared.project.dialogueLines.at(-1)).toEqual(existing);
  });

  it('reanalyzes a verified old book with stable source IDs and persists why each location failed', async () => {
    const project = createProject('她望着车站。车站仍开着。\n　 \n后来，她走进书房。', '旧项目');
    project.visualStyle = { ...project.visualStyle, ...STYLE, status: 'approved' };
    project.storyState = { facts: [], identities: [], conflicts: [], windows: [], bookPreparation: {
      totalWindows: 1, sourceFingerprint: bookSourceFingerprint(project), pending: [],
      sourceChecks: [{ start: 0, end: 3, facts: true, coverage: true, identity: true, closeups: true }]
    } };
    project.dialogueLines = [DialogueLineSchema.parse({ paragraphId: 'p-0', isNarration: true,
      speakerId: null, speakerName: null, emotion: null,
      presentationDiagnostic: { status: 'degraded', reason: '旧标注降级' } })];
    const requests: string[] = [];
    const fetchFn: typeof fetch = async (_, init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      const system = messages[0].content;
      const user = JSON.parse(messages.at(-1).content);
      expect(user.source.map((paragraph: { id: string }) => paragraph.id)).toEqual(['p-0', 'p-2']);
      let payload: unknown;
      if (system.startsWith('只提取')) {
        requests.push('facts');
        payload = { facts: [], locations: [
          { name: '车站', frame: 'current', entry: ref(0, '车站') },
          { name: '车站', frame: 'current', entry: ref(0, '一座不存在的车站') },
          { name: '工厂', frame: 'current', entry: ref(0, '车站仍开着') },
          { name: '车站', frame: 'dream', entry: ref(0, '车站仍开着') },
          { name: '书房', frame: 'current', entry: ref(2, '走进书房'), through: 'p-9' }
        ] };
      } else if (system.startsWith('只补提')) {
        requests.push('locations');
        payload = { locations: [] };
      } else if (system.startsWith('只识别')) {
        requests.push('identity');
        payload = { identities: [] };
      } else if (system.startsWith('逐段核对')) {
        requests.push('coverage');
        payload = { checkedParagraphIds: ['p-0', 'p-2'], identities: [], locations: [] };
      } else if (system.startsWith('只把原文转换')) {
        requests.push('dialogue');
        payload = { dialogueLines: user.source.map(({ id, text }: { id: string; text: string }) =>
          ({ paragraphId: id, anchors: [{ quote: text, type: 'narration' }] })) };
      } else {
        expect(system).toMatch(/^只规划/u);
        payload = { shotProposals: [] };
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] });
    };
    const saved = validateProject(project);
    await prepareReadingSequence(saved, 0, 3, config, '', { wholeBook: true, fetchFn });
    expect(requests).toEqual([]);
    const prepare = () => prepareReadingSequence(saved, 0, 3, config, '', { wholeBook: true, forceReanalysis: true, fetchFn });
    const result = await prepare();
    expect(requests).toEqual(['facts', 'locations', 'identity', 'coverage', 'dialogue']);
    const restored = validateProject(JSON.parse(JSON.stringify(applyReadingPreparation(saved, result))));
    expect(restored.novel).toEqual(project.novel);
    expect(restored.dialogueLines.map(line => [line.paragraphId, line.presentationDiagnostic?.status]))
      .toEqual([['p-0', undefined], ['p-2', undefined]]);
    const reports = restored.storyState?.windows[0].reports;
    expect(reports?.find(report => report.stage === 'facts')?.locationRejections).toMatchObject([
      { code: 'quote_ambiguous', paragraphId: 'p-0', quote: '车站' },
      { code: 'quote_missing', paragraphId: 'p-0' },
      { code: 'location_not_in_quote', paragraphId: 'p-0' },
      { code: 'frame_mismatch', paragraphId: 'p-0' },
      { code: 'outside_range', paragraphId: 'p-2', through: 'p-9' }
    ]);
    requests.length = 0;
    await prepare();
    expect(requests).toContain('coverage');
    expect(requests).toContain('dialogue');
  });

  it('recompiles a legacy degraded dialogue line when reusing a verified window', async () => {
    const project = fixture();
    const first = service();
    first.recover();
    const prepared = applyReadingPreparation(project, await prepareReadingSequence(project, 0, 4, config, '', { fetchFn: first.fetchFn }));
    const saved = validateProject(JSON.parse(JSON.stringify(prepared)));
    const stale = { ...saved, dialogueLines: saved.dialogueLines.map((line, index) => index === 0
      ? { ...line, presentationDiagnostic: { status: 'degraded' as const, reason: '锚点 ID 不在原文目录，已降级' } }
      : line) };
    const repair = service();
    repair.recover();
    const result = await runLayeredAnalysis(stale, 0, 4, config, '', {
      signal: new AbortController().signal, fetchFn: repair.fetchFn, reuseSource: true
    });
    expect(repair.calls.filter(stage => stage === 'dialogue')).toHaveLength(1);
    expect(result.dialogueLines.find(line => line.paragraphId === 'p-0')?.presentationDiagnostic).toBeUndefined();
    expect(result.storyState?.windows.at(-1)?.reports.find(report => report.stage === 'dialogue')?.status)
      .toBe('completed');
  });

  it('prepares longer manual ranges in the same pipeline using windows of at most 50 paragraphs', async () => {
    const project = createProject(Array.from({ length: 51 }, (_, i) => `原文第 ${i + 1} 段。`).join('\n\n'), '长范围');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const provider = service({ facts: [] });
    provider.recover();
    const prepared = await prepareReadingSequence(project, 0, 51, config, '', { fetchFn: provider.fetchFn });
    expect(prepared.project.storyState?.windows.map(({ start, end }) => [start, end])).toEqual([[0, 50], [50, 51]]);
    expect(provider.calls.filter(stage => stage === 'facts')).toHaveLength(6);
    expect(prepared.project.dialogueLines.map(line => line.paragraphId)).toEqual(project.novel.paragraphs.map(part => part.id));
    expect(applyReadingPreparation(project, prepared).readingPlan).toMatchObject({ status: 'draft', startIdx: 0, endIdx: 51 });
  });

  it('keeps early and late visual prompts in a 50-paragraph window when three layers truncate large batches', async () => {
    const openings = new Map([[0, '季禾走进青石值班室'], [49, '陈蓉来到竹影书房']]);
    const source = Array.from({ length: 50 }, (_, index) =>
      `${openings.get(index) ?? `原文第 ${index + 1} 段`}。窗边软光照在桌面上。`).join('\n\n');
    const project = createProject(source, '长窗口截断');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const otherStages = service({ facts: [] });
    const calls: { stage: string; ids: string[] }[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const system: string = body.system;
      if (system.includes('背景环境整理助手') &&
          [...body.messages[0].content.matchAll(/"sceneId"\s*:/g)].length > 1) {
        return Response.json({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{' }] });
      }
      const stage = system.startsWith('只提取') ? 'facts' : system.startsWith('只补提') ? 'locations' :
        system.startsWith('只识别') ? 'identity' : undefined;
      if (!stage) return otherStages.fetchFn(url, init);
      const { source: batch } = JSON.parse(body.messages[0].content) as { source: { id: string; text: string }[] };
      const ids = batch.map(part => part.id);
      calls.push({ stage, ids });
      if (batch.length > 6 || (stage === 'identity' && ids.includes('p-13'))) {
        return Response.json({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{' }] });
      }
      const evidence = [...openings].filter(([index]) => ids.includes(`p-${index}`)).map(([index, quote]) => ref(index, quote));
      const payload = stage === 'facts' ? { facts: [] } : stage === 'locations' ? {
        locations: evidence.map(entry => ({ name: entry.paragraphId === 'p-0' ? '青石值班室' : '竹影书房', frame: 'current', entry }))
      } : { identities: evidence.map(proof => ({ name: proof.quote.slice(0, 2), presence: 'present', evidence: proof })) };
      return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(payload) }] });
    };
    const prepared = await prepareReadingSequence(project, 0, 50, { ...config, protocol: 'anthropic-messages' }, '', { fetchFn });
    const applied = applyReadingPreparation(project, prepared);
    expect(applied.novel).toEqual(project.novel);
    expect(applied.readingPlan).toMatchObject({ startIdx: 0, endIdx: 50 });
    expect(selectReadingCharacters(applied, 0, 50).map(character => character.name)).toEqual(['季禾', '陈蓉']);
    expect(applied.characters.every(character => character.visualDesign.portraitPrompt === PORTRAIT.portraitPrompt)).toBe(true);
    expect(applied.scenes.map(scene => scene.evidenceRefs[0].paragraphId)).toEqual(['p-0', 'p-49']);
    expect(applied.scenes.every(scene => !!scene.prompt)).toBe(true);
    for (const stage of ['facts', 'locations', 'identity']) {
      expect(calls.filter(call => call.stage === stage).some(call => call.ids.length === 12)).toBe(true);
      expect(calls.filter(call => call.stage === stage).every(call => call.ids.length <= 12)).toBe(true);
      expect(calls.some(call => call.stage === stage && call.ids.includes('p-49'))).toBe(true);
    }
    expect(applied.storyState?.windows[0].reports.find(report => report.stage === 'identity'))
      .toMatchObject({ status: 'degraded', reason: expect.stringContaining('1 批未完成') });
    expect(applied.storyState?.windows[0].reports.find(report => report.stage === 'environment'))
      .toMatchObject({ status: 'completed', requests: 3, accepted: 2 });
  });

  it('keeps absolute offsets and intact Unicode when a single paragraph exceeds the source batch size', () => {
    const project = createProject('字'.repeat(3199) + '🌧️' + '雪'.repeat(3300), '单段长文');
    const [original] = project.novel.paragraphs;
    const pieces = sourceBatches([original]).flat();
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.map(piece => piece.text).join('')).toBe(original.text);
    for (const piece of pieces) {
      expect(piece.id).toBe(original.id);
      expect(piece.text).toBe(project.novel.fullText.slice(piece.start, piece.end));
      expect(piece.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    }
  });

  it('prepares an entire book, recovers omitted names and places, and replaces conflicting prompts automatically', async () => {
    const length = 397;
    const last = length - 1;
    const narrative = new Map([[0, '季禾走进青石值班室。'], [24, '季禾换上黑色斗篷。'], [last, '陈蓉来到竹影书房。']]);
    const project = createProject(Array.from({ length }, (_, i) =>
      narrative.get(i) ?? `第 ${i + 1} 段的原文。`).join('\n\n'), '整篇核验');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const coverageCalls: string[][] = [];
    const successfulParagraphs = new Set<string>();
    const rejected: string[] = [];
    const retryMessages: string[] = [];
    const output = (payload: unknown) => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
    });
    const fetchFn: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const [system, user] = body.messages.map((item: { content: string }) => item.content);
      if (system.startsWith('逐段核对')) {
        const { source } = JSON.parse(user) as { source: { id: string; text: string }[] };
        const ids = source.map(part => part.id);
        coverageCalls.push(ids);
        const checked = coverageCalls.length === 1 ? ids.slice(1) : ids;
        checked.forEach(id => successfulParagraphs.add(id));
        if (coverageCalls.length === 1) return output({ checkedParagraphIds: checked, identities: [], locations: [] });
        const locations = [];
        const identities = [];
        if (ids.includes('p-0')) {
          locations.push({ name: '青石值班室', frame: 'current', entry: ref(0, '季禾走进青石值班室') });
          identities.push({ name: '季禾', presence: 'present', evidence: ref(0, '季禾走进青石值班室') });
        }
        if (ids.includes('p-24')) identities.push({ name: '季禾', presence: 'present', evidence: ref(24, '季禾换上黑色斗篷'),
          appearance: [{ description: '黑色斗篷', evidence: ref(24, '季禾换上黑色斗篷') }] });
        if (ids.includes(`p-${last}`)) {
          locations.push({ name: '竹影书房', frame: 'current', entry: ref(last, '陈蓉来到竹影书房') });
          identities.push({ name: '陈蓉', presence: 'present', evidence: ref(last, '陈蓉来到竹影书房') });
        }
        return output({ checkedParagraphIds: ids, locations, identities });
      }
      if (system.includes('背景环境整理助手')) {
        const ids = [...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(match => match[1]);
        return output({ environments: ids.map(sceneId => ({
          sceneId, environment: { ...pureEnvironment,
            description: user.includes('栏杆缺乏依据') || user.includes('竹影书房')
              ? '木桌与靠墙的窗户' : '值班室内的高大金色栏杆' }
        })) });
      }
      if (system.includes('角色视觉设计助手') && user.includes('角色：季禾')) {
        return output(user.includes('服装超前') ? PORTRAIT : { portraitPrompt: '乌黑长发，披黑色斗篷和亮银外袍。' });
      }
      if (system.includes('原文核对员')) {
        const { kind, entries } = JSON.parse(user) as { kind: string; entries: { id: string; draft: unknown; evidence: unknown }[] };
        return output({ reviews: entries.map(entry => {
          const draft = JSON.stringify(entry.draft);
          const reason = draft.includes('金色栏杆') ? '栏杆缺乏依据' : draft.includes('亮银外袍') ? '服装超前' : '';
          if (reason) rejected.push(kind);
          return { id: entry.id, matchesSource: !reason, reason };
        }) });
      }
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(project, 0, length, config, '', { wholeBook: true, fetchFn,
      onProgress: event => retryMessages.push(event.message) });
    expect(result.wholeBook).toBe(true);
    expect(result.project.novel).toEqual(project.novel);
    expect(successfulParagraphs).toEqual(new Set(project.novel.paragraphs.map(part => part.id)));
    expect(rejected.sort()).toEqual(['立绘', '背景']);
    expect(coverageCalls[0]).toHaveLength(12);
    expect(coverageCalls[1]).toEqual(['p-0']);
    // This legacy provider returns no timeline. Text verification still succeeds independently.
    const failedWindows = result.project.storyState?.windows.filter(window =>
      window.reports.some(report => report.stage === 'staging' && report.status === 'failed'));
    expect(failedWindows).toHaveLength(34);
    expect(retryMessages.at(-1)).toBe('原文核对完成。场景编排失败 34 窗，未定场 0 处，请查看场景关联。');
    const applied = applyReadingPreparation(project, result);
    expect(applied.storyState?.bookPreparation?.pending).toEqual([]);
    expect(applied.scenes.map(scene => scene.location)).toEqual(['青石值班室', '竹影书房']);
    expect(applied.scenes[0].prompt).not.toContain('金色栏杆');
    const character = applied.characters.find(item => item.name === '季禾')!;
    expect(character.appearanceFacts.some(fact => fact.description === '黑色斗篷')).toBe(true);
    expect(previewBasePortraitPrompt(applied, character.id).positive).not.toMatch(/斗篷|亮银外袍/);
    expect(getReadingAssetQueue(applied)).toEqual([]);
    const approved = approveReadingPlan(applied);
    expect(approved.readingPlan.endIdx).toBe(length);
    const lateCharacter = approved.characters.find(item => item.name === '陈蓉')!;
    expect(getReadingAssetQueue(approved, 0).some(task => task.id === lateCharacter.id)).toBe(false);
    expect(approved.readingPlan.designVersions[lateCharacter.id]).toBe(lateCharacter.visualDesign.version);
    expect(getReadingAssetQueue(approved, last).some(task => task.id === lateCharacter.id)).toBe(false);
    const withoutLateDesign = { ...applied, characters: applied.characters.map(item => item.id === lateCharacter.id
      ? { ...item, visualDesign: { ...item.visualDesign, portraitPrompt: '' } } : item) };
    const withDeferredRole = approveReadingPlan(withoutLateDesign);
    expect(withDeferredRole.readingPlan.designVersions[lateCharacter.id]).toBeUndefined();
    expect(getReadingAssetQueue(withDeferredRole, last).some(task => task.id === lateCharacter.id)).toBe(false);
    const saved = validateProject(JSON.parse(JSON.stringify(approved)));
    const resume = await prepareReadingSequence(saved, 0, length, config, '', { wholeBook: true,
      fetchFn: async () => { throw new Error('已核对的窗口不应重新请求模型'); } });
    expect(resume.project.storyState?.bookPreparation?.pending).toEqual([]);
    expect(resume.project.storyState?.bookPreparation?.verified).toHaveLength(34);
    expect(saved.storyState?.windows).toHaveLength(34);
    expect(resume.project.storyState?.windows).toEqual(saved.storyState?.windows);
  });

  it('keeps an unresolved book window visible and refuses full approval after automatic retries', async () => {
    const project = fixture();
    const base = service({ facts: [] });
    let coverageCalls = 0;
    const progress: ReadingPreparationProgress[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.messages[0].content.startsWith('逐段核对')) {
        coverageCalls++;
        return Response.json({ choices: [{ message: { content: '{"checkedParagraphIds":[],"identities":[],"locations":[]}' }, finish_reason: 'stop' }] });
      }
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(project, 0, 4, config, '', { wholeBook: true, fetchFn,
      onProgress: event => progress.push(event) });
    const applied = applyReadingPreparation(project, result);
    expect(coverageCalls).toBe(6);
    expect(progress.filter(event => event.stage === 'coverage' && event.message.includes('正在等待模型响应'))
      .map(event => event.retry?.attempt)).toContain(2);
    expect(applied.storyState?.bookPreparation?.pending).toEqual([expect.objectContaining({
      start: 0, end: 4, reason: expect.stringContaining('自动重试 2 次后仍未通过')
    })]);
    expect(() => approveReadingPlan(applied)).toThrow(/整篇准备仍有 1 个窗口未完成/);
  });

  it('approves backgrounds and other portraits while deferring an anonymous character, then enrolls only that character', async () => {
    const project = createProject('一个女生走进值班室。\n\n法医打开文件夹。', '缺少立绘提示词');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const place = { name: '值班室', frame: 'current', entry: ref(0, '一个女生走进值班室') };
    const base = service({ facts: [], locations: [place] }, { identities: [
      { name: '一个女生', presence: 'present', evidence: ref(0, '一个女生走进值班室') },
      { name: '法医', presence: 'present', evidence: ref(1, '法医打开文件夹') }
    ] });
    const respond = (payload: unknown) => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
    });
    const requestedDesigns: string[] = [];
    let recovering = false;
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      if (system.startsWith('逐段核对')) return respond({ checkedParagraphIds: ['p-0', 'p-1'], locations: [], identities: [] });
      if (system.includes('原文核对员')) {
        return respond({ reviews: JSON.parse(user).entries.map(({ id }: { id: string }) => ({ id, matchesSource: true })) });
      }
      if (system.includes('角色视觉设计助手')) {
        requestedDesigns.push(user.split('\n')[0]);
        if (user.includes('角色：一个女生')) {
          return respond(recovering ? { portraitPrompt: '及肩黑发，穿浅灰外套，神情平静。' } : {});
        }
      }
      return base.fetchFn(url, init);
    };
    const prepare = (input: typeof project) => prepareReadingSequence(input, 0, 2, config, '', { wholeBook: true, fetchFn });
    const draft = validateProject(applyReadingPreparation(project, await prepare(project)));
    expect(getBookPreparationPending(draft)).toEqual([]);
    const approved = approveReadingPlan(draft);
    const girlId = approved.characters.find(character => character.name === '一个女生')!.id;
    const forensicId = approved.characters.find(character => character.name === '法医')!.id;
    expect(approved.readingPlan.designVersions[forensicId]).toBeDefined();
    expect(getReadingAssetQueue(approved).map(target => target.id)).toEqual([approved.scenes[0].id]);
    recovering = true;
    base.calls.length = 0;
    requestedDesigns.length = 0;
    const retry = await retryCharacterPrompt(approved, girlId, config, '', new AbortController().signal, fetchFn);
    const resumed = applyCharacterPromptRetry(approved, retry);
    expect(resumed.characters.find(character => character.name === '一个女生')?.visualDesign)
      .toMatchObject({ portraitPrompt: '及肩黑发，穿浅灰外套，神情平静。', age: '', face: '', accessories: '' });
    expect(requestedDesigns).toEqual(['角色：一个女生']);
    expect(base.calls).toEqual([]);
    expect(getReadingAssetQueue(resumed).some(target => target.id === girlId)).toBe(false);
    const joined = approveReadingCharacter(resumed, girlId);
    expect(joined.readingPlan.approvedAt).toBe(approved.readingPlan.approvedAt);
    expect(joined.readingPlan.designVersions[girlId]).toBeDefined();
    expect(getReadingAssetQueue(joined).some(target => target.id === girlId)).toBe(false);
    expect(buildImagePrompt(joined, { type: 'character', id: girlId, kind: 'base' }).positive)
      .toContain('及肩黑发，穿浅灰外套，神情平静。');
  });

  it('revalidates an earlier failed window after the same identity is designed later, without accepting a future appearance', async () => {
    const project = createProject(['季禾走进青石值班室。', ...Array.from({ length: 11 }, (_, i) => `第 ${i} 段雨声。`),
      '季禾放下纸页。'].join('\n\n'), '跨窗复验');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const respond = (payload: unknown) => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
    });
    let designCalls = 0;
    const sourceCalls: string[][] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      if (system.includes('角色视觉设计助手')) return respond(++designCalls <= 2 ? {} : PORTRAIT);
      if (system.includes('原文核对员')) return respond({
        reviews: JSON.parse(user).entries.map(({ id }: { id: string }) => ({ id, matchesSource: true }))
      });
      if (system.startsWith('只提取') || system.startsWith('只识别') || system.startsWith('逐段核对')) {
        const ids: string[] = JSON.parse(user).source.map((part: { id: string }) => part.id);
        const opening = ids.includes('p-0');
        const evidence = opening ? ref(0, '季禾走进青石值班室') : ref(12, '季禾放下纸页');
        if (system.startsWith('只提取')) {
          sourceCalls.push(ids);
          return respond({ facts: [], locations: opening ? [{ name: '青石值班室', frame: 'current', entry: evidence }] : [] });
        }
        if (system.startsWith('只识别')) return respond({ identities: [{ name: '季禾', evidence, presence: 'present',
          appearance: [{ description: '头发'.repeat(31), evidence }] }] });
        return respond({ checkedParagraphIds: ids, identities: [], locations: [] });
      }
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(project, 0, 13, config, '', { wholeBook: true, fetchFn });
    const applied = applyReadingPreparation(project, result);
    expect(designCalls).toBe(3);
    expect(sourceCalls.map(batch => batch[0])).toEqual(['p-0', 'p-12']);
    expect(applied.characters).toHaveLength(1);
    expect(applied.characters[0]).toMatchObject({ name: '季禾', baseAppearanceBefore: 1, appearanceFacts: [] });
    expect(applied.storyState?.bookPreparation?.pending).toEqual([]);
    expect(approveReadingPlan(applied).readingPlan.status).toBe('approved');

    const future = { ...applied, characters: applied.characters.map(character => ({
      ...character, baseAppearanceBefore: 13, visualDesign: { ...character.visualDesign, status: 'approved' as const }
    })) };
    expect(getBookPreparationPending(future)).toEqual([]);
    const withDeferredRole = approveReadingPlan(future);
    expect(withDeferredRole.readingPlan.designVersions[future.characters[0].id]).toBeUndefined();
    expect(() => approveReadingCharacter(withDeferredRole, future.characters[0].id)).toThrow(/首次登场后/u);
  });

  it('honours an explicit merge across later windows with the world index active', async () => {
    const project = approvedBaseProject('林溪推门。\n小溪点头。\n小溪放下文件。\n教授在窗前。');
    project.characters.push(CharacterSchema.parse({ id: 'char-other', name: '小溪' }),
      CharacterSchema.parse({ id: 'char-title', name: '教授' }));
    project.worldBible = bootstrapWorldBible(project);
    project.worldBible.enabled = true;
    const merged = validateProject(mergeSelectedCharacters(project, {
      ids: project.characters.map(c => c.id), name: '林溪', designId: 'char-a', portraitId: 'char-a',
      prompt: PORTRAIT.portraitPrompt
    }));
    const provider = service({ facts: [] }, { identities: [
      { name: '小溪', evidence: ref(2, '小溪放下文件。'), presence: 'present' },
      { name: '教授', evidence: ref(3, '教授在窗前。'), presence: 'present' }
    ] });
    const next = await prepareReadingSequence(merged, 2, 4, config, '', { fetchFn: provider.fetchFn });
    expect(next.project.storyState?.identities.find(r => r.evidence.paragraphId === 'p-2')?.characterId).toBe('char-a');
    expect(next.project.characters.some(c => c.name === '小溪')).toBe(false);
    expect(next.project.characters.some(c => c.id !== 'char-a' && c.name === '教授')).toBe(true);
  });

  it('reuses a named character when an earlier window is prepared after a later one', async () => {
    const text = ['苏眉走进会议室。', '苏眉放下文件。'];
    const project = createProject(text.join('\n\n'), '乱序准备');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    let designRequests = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      if (system.startsWith('只识别')) {
        const source = JSON.parse(user).source as { id: string; text: string }[];
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          identities: source.map(part => ({ name: '苏眉', presence: 'present', evidence: { paragraphId: part.id, quote: part.text } }))
        }) } }] });
      }
      if (system.includes('角色视觉设计助手')) designRequests++;
      return base.fetchFn(url, init);
    };
    const later = applyReadingPreparation(project, await prepareReadingSequence(project, 1, 2, config, '', { fetchFn }));
    const id = later.characters[0].id;
    const earlier = applyReadingPreparation(later, await prepareReadingSequence(later, 0, 1, config, '', { fetchFn }));
    expect(earlier.characters.map(character => character.id)).toEqual([id]);
    expect(earlier.storyState?.identities.map(record => [record.evidence.paragraphId, record.characterId]))
      .toEqual([['p-1', id], ['p-0', id]]);
    expect(designRequests).toBe(1);
  });

  it('resolves a sourced title and a full name across windows before requesting another portrait design', async () => {
    const names = ['梁教授', '梁书夜', '梁书夜教授'];
    const text = ['梁教授走到门口。', '她介绍道，这位是国际著名刑侦专家，梁书夜，梁教授。', '梁书夜教授接过文件。'];
    const project = createProject(text.join('\n\n'), '跨窗口称谓');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      if (system.startsWith('只识别')) {
        const source = JSON.parse(user).source as { id: string; text: string }[];
        const identities = source.map(part => ({ name: names[Number(part.id.slice(2))], presence: 'present',
          evidence: { paragraphId: part.id, quote: part.text } }));
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ identities }) } }] });
      }
      return base.fetchFn(url, init);
    };
    const prepare = async (current: typeof project, start: number, end: number) =>
      validateProject(applyReadingPreparation(current, await prepareReadingSequence(current, start, end, config, '', { fetchFn })));
    const first = await prepare(project, 0, 1);
    const id = first.characters[0].id;
    const second = await prepare(first, 1, 2);
    const completed = await prepare(second, 2, 3);
    expect(completed.characters).toHaveLength(1);
    expect(completed.characters[0]).toMatchObject({ id, name: names[0], aliases: [names[1], names[2]] });
    expect(completed.storyState?.identities.map(record => [record.evidence.paragraphId, record.characterId]))
      .toEqual([['p-0', id], ['p-1', id], ['p-2', id]]);
    expect(base.calls.filter(stage => stage === 'design')).toHaveLength(1);
  });

  it('gives coverage evidence the same named ID when the identity stage is a cache hit', async () => {
    const project = createProject('苏眉走进会议室。\n\n苏眉收起文件。', '缓存后补查');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const respond = (payload: unknown) => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
    });
    let coverageReady = false;
    let identityRequests = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const system: string = messages[0].content;
      if (system.startsWith('只识别')) {
        identityRequests++;
        return respond({ identities: [{ name: '苏眉', presence: 'present', evidence: ref(0, '苏眉走进会议室') }] });
      }
      if (system.startsWith('逐段核对')) return respond(coverageReady ? { checkedParagraphIds: ['p-0', 'p-1'], locations: [],
        identities: [{ name: '苏眉', presence: 'present', evidence: ref(1, '苏眉收起文件') }] } : {});
      if (system.includes('原文核对员')) {
        return respond({ reviews: JSON.parse(messages[1].content).entries.map(({ id }: { id: string }) => ({ id, matchesSource: true })) });
      }
      return base.fetchFn(url, init);
    };
    const run = () => runLayeredAnalysis(project, 0, 2, config, '', {
      signal: new AbortController().signal, fetchFn, visualReviews: new Map()
    });
    const first = await run();
    coverageReady = true;
    const repaired = await run();
    expect(identityRequests).toBe(1);
    expect(repaired.characters.map(character => character.id)).toEqual([first.characters[0].id]);
    expect(repaired.storyState?.identities.map(record => record.evidence.paragraphId)).toEqual(['p-0', 'p-1']);
  });

  it('waits and retries a rate-limited window without issuing the other stages during the pause', async () => {
    const project = fixture();
    const base = service({ facts: [] });
    const calls: string[] = [];
    const progress: ReadingPreparationProgress[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const system = messages[0].content as string;
      calls.push(system.slice(0, 3));
      if (calls.length === 1) return Response.json({}, { status: 429 });
      if (system.startsWith('逐段核对')) {
        const { source } = JSON.parse(messages[1].content);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          checkedParagraphIds: source.map((part: { id: string }) => part.id), identities: [], locations: []
        }) } }] });
      }
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(project, 0, 4, config, '', { wholeBook: true, fetchFn,
      onProgress: event => {
        progress.push(event);
        if (event.message.includes('秒后自动重试')) expect(calls).toEqual(['只提取']);
      } });
    expect(progress.find(event => event.message.includes('秒后自动重试'))?.retry).toMatchObject({ attempt: 1, limit: 2 });
    expect(result.project.storyState?.bookPreparation?.pending).toEqual([]);
  });

  it('leaves authorization failures actionable and avoids repeating them across windows', async () => {
    const project = createProject(Array.from({ length: 13 }, (_, i) => `第 ${i} 段。`).join('\n\n'), '鉴权');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    let calls = 0;
    const progress: ReadingPreparationProgress[] = [];
    const result = await prepareReadingSequence(project, 0, 13, config, '', { wholeBook: true,
      fetchFn: async () => { calls++; return Response.json({}, { status: 401 }); },
      onProgress: event => progress.push(event) });
    expect(calls).toBe(1);
    expect(progress.some(event => event.retry)).toBe(false);
    expect(result.project.storyState?.bookPreparation?.pending.map(window => window.reason)).toHaveLength(2);
    expect(result.project.storyState?.bookPreparation?.pending[0].reason).toContain('API 密钥');
  });

  it('cancels during retry backoff and keeps the preceding verified window', async () => {
    const project = createProject(Array.from({ length: 13 }, (_, i) => `第 ${i} 段。`).join('\n\n'), '取消重试');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const controller = new AbortController();
    let limitedRequests = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const { source } = JSON.parse(messages[1].content);
      if (messages[0].content.startsWith('只提取') && source[0].id === 'p-12') {
        limitedRequests++;
        return Response.json({}, { status: 429, headers: { 'Retry-After': '30' } });
      }
      if (messages[0].content.startsWith('逐段核对')) return Response.json({ choices: [{ finish_reason: 'stop',
        message: { content: JSON.stringify({ checkedParagraphIds: source.map((part: { id: string }) => part.id),
          identities: [], locations: [] }) } }] });
      return base.fetchFn(url, init);
    };
    const result = await prepareReadingSequence(project, 0, 13, config, '', {
      wholeBook: true, fetchFn, signal: controller.signal, onProgress: event => {
        if (event.retry && event.message.includes('30 秒后自动重试')) controller.abort();
      }
    });
    expect(limitedRequests).toBe(1);
    expect(result.interrupted).toBe(true);
    expect(result.project.storyState?.bookPreparation?.verified).toHaveLength(1);
  });

  it('resumes only the missing range, preserving the full plan even when optional annotations are rejected', async () => {
    const project = createProject(Array.from({ length: 13 }, (_, index) => `第 ${index + 1} 段下雨。`).join('\n\n'), '断点续补');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const base = service({ facts: [] });
    const respond = (payload: unknown) => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
    });
    let repaired = false;
    const checked: string[][] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const [system, user] = messages.map((item: { content: string }) => item.content);
      const ids = JSON.parse(user).source.map((entry: { id: string }) => entry.id);
      if (system.startsWith('逐段核对')) {
        checked.push(ids);
        return respond({ checkedParagraphIds: ids.includes('p-12') && !repaired ? [] : ids, identities: [], locations: [] });
      }
      if (system.startsWith('只提取')) {
        return respond({ facts: [{ kind: 'event', frames: ['current'], certainty: 'explicit', evidence: ref(0, '原文中不存在') }] });
      }
      if (system.startsWith('只把原文转换成可演出的剧本行')) return respond({ dialogueLines: [] });
      return base.fetchFn(url, init);
    };
    const first = await prepareReadingSequence(project, 0, 13, config, '', { wholeBook: true, fetchFn });
    const stored = validateProject(JSON.parse(JSON.stringify(applyReadingPreparation(project, first))));
    expect(stored.storyState?.bookPreparation?.pending).toEqual([expect.objectContaining({ start: 12, end: 13 })]);
    expect(stored.storyState?.bookPreparation?.verified).toEqual([expect.objectContaining({ start: 0, end: 12 })]);
    repaired = true;
    checked.length = 0;
    const second = await prepareReadingSequence(stored, 0, 13, config, '', { wholeBook: true, fetchFn });
    expect(checked).toEqual([['p-12']]);
    const approved = approveReadingPlan(applyReadingPreparation(stored, second));
    expect(approved.readingPlan).toMatchObject({ startIdx: 0, endIdx: 13, status: 'approved' });
    expect(approved.storyState?.bookPreparation?.pending).toEqual([]);
    expect(approved.novel.fullText).toBe(project.novel.fullText);
  });

  it('keeps one actor for differing quotes around the same speaker while separating other generic roles', async () => {
    const project = createProject('女生说：“来了。”\n\n另一个女生走进青石值班室，学生们散开。', '人物证据');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const provider = service({ facts: [], locations: [{ name: '青石值班室', frame: 'current',
      entry: ref(1, '另一个女生走进青石值班室') }] }, { identities: [
      { name: '女生', presence: 'present', evidence: ref(0, '女生说：“来了。”') },
      { name: '女生', presence: 'present', evidence: ref(0, '女生说') },
      { name: '女生', presence: 'present', evidence: ref(1, '另一个女生走进青石值班室') },
      { name: '学生们', presence: 'present', evidence: ref(1, '学生们散开') }
    ] });
    const result = await runLayeredAnalysis(project, 0, 2, config, '', {
      signal: new AbortController().signal, fetchFn: provider.fetchFn
    });
    const first = result.storyState?.identities.filter(identity => identity.evidence.paragraphId === 'p-0') ?? [];
    expect(first).toHaveLength(2);
    expect(first.every(item => item.presence === 'present')).toBe(true);
    expect(new Set(first.map(item => item.characterId)).size).toBe(1);
    expect(selectReadingCharacters(result, 0, 2).map(character => character.name)).toEqual(['女生', '女生']);
  });

  it('cancels the whole window and does not start downstream model requests', async () => {
    const controller = new AbortController();
    const provider = service();
    const promise = prepareReadingSequence(fixture(), 0, 4, config, '', {
      fetchFn: provider.fetchFn, signal: controller.signal,
      onProgress: event => { if (event.stage === 'facts' && event.message === '正在校验原文证据') controller.abort(); }
    });
    await expect(promise).rejects.toThrow('请求已取消');
    expect(provider.calls).toEqual(['facts']);
  });

  it('returns a full-scope draft and preserves settled windows when the reader stops preparation', async () => {
    const project = createProject(Array.from({ length: 25 }, (_, index) => `第 ${index + 1} 段原文。`).join('\n\n'), '停止整篇准备');
    project.visualStyle = { ...project.visualStyle, ...STYLE };
    const controller = new AbortController();
    const base = service({ facts: [] });
    const checked: string[][] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      if (messages[0].content.startsWith('逐段核对')) {
        const ids = JSON.parse(messages[1].content).source.map((part: { id: string }) => part.id);
        checked.push(ids);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          checkedParagraphIds: ids, identities: [], locations: []
        }) } }] });
      }
      return base.fetchFn(url, init);
    };
    const first = await prepareReadingSequence(project, 0, 25, config, '', { wholeBook: true, signal: controller.signal, fetchFn,
      onProgress: event => { if (event.message.startsWith('第 2/3 个窗口。')) controller.abort(); } });
    expect(first.interrupted).toBe(true);
    const draft = applyReadingPreparation(project, first);
    expect(draft.readingPlan).toMatchObject({ startIdx: 0, endIdx: 25, status: 'draft' });
    expect(draft.storyState?.bookPreparation?.verified).toEqual([expect.objectContaining({ start: 0, end: 12 })]);
    expect(draft.storyState?.bookPreparation?.pending.map(({ start }) => start)).toEqual([12, 24]);
    expect(getReadingAssetQueue(draft)).toEqual([]);
    checked.length = 0;
    const next = await prepareReadingSequence(draft, 0, 25, config, '', { wholeBook: true, fetchFn });
    expect(checked.map(ids => ids[0])).toEqual(['p-12', 'p-24']);
    expect(approveReadingPlan(applyReadingPreparation(draft, next)).readingPlan.endIdx).toBe(25);
  });

  it('drops an approved expression whose recorded base bytes no longer match', () => {
    const project = addApprovedExpression(approvedBaseProject());
    const character = project.characters[0];
    const expression = character.expressionPortraits.happy!;
    expression.meta!.portraitIdentityLock = { baseFingerprint: 'different', referenceFingerprint: assetSourceFingerprint(character.basePortrait!.dataUrl) };
    expect(getReadablePortraitTarget(project, character, 'happy')?.kind).toBe('base');
  });
});

describe('automatic prompt repair before scene generation', () => {
  function deferred() {
    const p = createProject('木桌上放着钥匙。\n后来出现红衣人。', '复核插图');
    p.visualStyle = { ...p.visualStyle, ...STYLE };
    p.readingMode = 'continuous';
    p.readingPlan = { ...p.readingPlan, startIdx: 0, endIdx: 2, status: 'draft' };
    p.scenes = [SceneSchema.parse({ id: 'scene-1', type: 'illustration', closeup: true,
      paragraphStartIdx: 0, paragraphEndIdx: 1, evidenceRefs: [ref(0, '木桌上放着钥匙')] }),
      SceneSchema.parse({ id: 'scene-2', type: 'background', paragraphStartIdx: 0, paragraphEndIdx: 1,
        location: '木屋', evidenceRefs: [ref(0, '木桌上放着钥匙')] })];
    return approveReadingPlan(p);
  }
  const respond = (payload: unknown) => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
  });

  it('isolates a failed review, feeds back its reason and approves just the corrected illustration', async () => {
    const book = deferred();
    const requests: string[] = [];
    const result = await repairScenePrompt(book, 'scene-1', config, '', new AbortController().signal, async (_, init) => {
      const { messages } = JSON.parse(String(init?.body));
      requests.push(messages.at(-1).content);
      return messages[0].content.includes('原文核对员')
        ? respond({ reviews: [{ id: 'scene-1', matchesSource: requests.length === 4, reason: '多画了箱子' }] })
        : respond({ visualPrompt: requests.length === 1 ? '近景，木桌上放着钥匙和箱子。' : '近景，木桌上放着一把钥匙。' });
    });
    expect(requests).toHaveLength(4);
    expect(requests[2]).toContain('多画了箱子');
    expect(requests.join()).not.toContain('红衣人');
    const next = applySceneRepair(book, result);
    expect(next.readingPlan.deferredSceneIds).toEqual(['scene-2']);
    expect(next.readingPlan.closeupVersions).toEqual({ 'scene-1': 1 });
    expect(getReadingAssetQueue(next).map(t => t.id)).toEqual(['scene-1']);
    expect(buildImagePrompt(next, { type: 'scene', id: 'scene-1' }).positive).not.toContain('箱子');
    expect(() => applySceneRepair(next, result)).toThrow(/变更/);
    expect(() => applySceneRepair(book, { ...result, sourceReviewed: false })).toThrow(/核对/);
    expect(book.scenes[0].prompt).toBe('');
  });

  it('rechecks background source and rejects a stale environment without disturbing the other slots', async () => {
    const book = deferred();
    const provider = service();
    const result = await repairScenePrompt(book, 'scene-2', config, '', new AbortController().signal, async (url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      return messages[0].content.includes('原文核对员') ? respond({ reviews: [{ id: 'scene-2', matchesSource: true }] })
        : provider.fetchFn(url, init);
    });
    expect(result.environmentReview).toBeTruthy();
    expect(() => applySceneRepair(book, { ...result, environmentReview: 'stale' })).toThrow(/不一致/);
    const next = applySceneRepair(book, result);
    expect(next.readingPlan.deferredSceneIds).toEqual(['scene-1']);
    expect(next.readingPlan.sceneVersions).toEqual({ 'scene-2': 1 });
    expect(getReadingAssetQueue(next).map(t => t.id)).toEqual(['scene-2']);
  });

  it('persists exhausted attempts and skips hand edits, explicit rejection and missing evidence', async () => {
    const book = deferred();
    let calls = 0;
    const result = await repairScenePrompt(book, 'scene-1', config, '', new AbortController().signal, async () => {
      calls++;
      return respond({ visualPrompt: '对话框和选项按钮' });
    });
    expect(calls).toBe(2);
    expect(result.repairFailed).toBe(true);
    const exhausted = validateProject(JSON.parse(JSON.stringify(applySceneRepair(book, result))));
    expect(sceneRepairs(exhausted).map(s => s.id)).toEqual(['scene-2']);
    expect(sceneRepairs(requeueScenes(exhausted))).toHaveLength(2);
    expect(getReadingAssetQueue(exhausted)).toEqual([]);
    for (const patch of [{ artDraft: '手工稿' }, { promptStatus: 'edited' as const }, { promptStatus: 'rejected' as const },
      { evidenceRefs: [] }, { imageReplacementReviewRequired: true }]) {
      const changed = { ...book, scenes: book.scenes.map(s => ({ ...s, ...patch })) };
      expect(sceneRepairs(changed)).toEqual([]);
    }
  });
});

it('carries verified setting context into the next analysis window with an independently grounded location', async () => {
  const project = createProject('她走进书房。\n她打开信封。\n众人在茶楼喝茶。\n天黑了。','续读窗口');
  project.visualStyle = { ...project.visualStyle, ...STYLE };
  const first = await runLayeredAnalysis(project,0,2,config,'',{
    signal:new AbortController().signal,fetchFn:service({facts:[],locations:[
      {name:'书房',frame:'current',entry:ref(0,'她走进书房'),settingRole:'establish'}
    ]}).fetchFn
  });
  const provider = service({facts:[],locations:[
    {name:'茶楼',frame:'current',entry:ref(2,'众人在茶楼喝茶'),through:'p-3',settingRole:'establish'}
  ]});
  let previous;
  const result = await runLayeredAnalysis(first,2,4,config,'',{
    signal:new AbortController().signal,fetchFn:async(url,init)=>{
      const input = JSON.parse(String(init?.body));
      if (input.messages[0].content.startsWith('只提取')) previous=JSON.parse(input.messages.at(-1).content).context.previousSetting;
      return provider.fetchFn(url,init);
    }
  });
  expect(previous).toMatchObject({location:'书房',through:'p-1'});
  expect(result.sceneTimeline?.windows).toHaveLength(2);
  expect(result.scenes.find(s=>s.location==='茶楼')?.settingRole).toBe('establish');
  expect(result.sceneTimeline?.windows[1]).toMatchObject({previousSceneId:first.scenes[0].id,
    sceneId:result.scenes.find(s=>s.location==='茶楼')?.id,continuity:'change'});
});
