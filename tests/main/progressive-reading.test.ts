import { expect, it } from 'vitest';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { applyReadingPreparation, approveReadingPlan, extendProgressivePlan, getBookPreparationPending,
  getReadingAssetQueue, hasApprovedReadingPlan, needsReadingLookahead } from '../../src/shared/reading-flow';
import { TextProviderConfigSchema, type Project } from '../../src/shared/schema';
import { prepareReadingSequence } from '../../src/main/reading-preparation';
import { STYLE, PORTRAIT } from '../helpers/visual-fixture';
import type { ReadingPreparationProgress } from '../../src/shared/bridge';

const config = TextProviderConfigSchema.parse({
  model: 'deepseek-v4-1-flash-economy-261017[1M]', protocol: 'anthropic-messages',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v1', maxTokens: 1000000
});
const text = Array.from({ length: 912 }, (_, i) =>
  String(i).padStart(3, '0') + '天空晴朗，雨后的树叶还挂着水珠。'.repeat(5).slice(0, 73) + '。').join('\n');

function service(options: { missingCast?: boolean; truncated?: boolean; badChecks?: number; withScene?: boolean; description?: string } = {}) {
  const calls: { stage: string; ids: string[]; thinking?: string; maxTokens: number; sourceChars: number }[] = [];
  let active = 0, peak = 0;
  const fetchFn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const prompt = body.system as string;
    const message = body.messages[0].content as string;
    const data = message.startsWith('{') ? JSON.parse(message) : {};
    const ids = data.source?.map((item: { id: string }) => item.id) ?? [];
    const evidence = { paragraphId: 'p-0', quote: '季禾走进竹影书房' };
    const people = options.withScene && ids.includes('p-0') ? [{ name: '季禾', evidence, presence: 'present' }] : [];
    const locations = people.length ? [{ name: '竹影书房', frame: 'current', entry: evidence }] : [];
    const respond = async (stage: string, value: unknown, truncated = false) => {
      const sourceChars = (data.source ?? []).reduce((n: number, row: { text: string }) => n + row.text.length, 0);
      calls.push({ stage, ids, thinking: body.thinking?.type, maxTokens: body.max_tokens, sourceChars });
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return Response.json({ content: [{ type: 'text', text: JSON.stringify(value) }],
        stop_reason: truncated ? 'max_tokens' : 'end_turn' });
    };
    if (prompt.includes('全书风格审阅助手')) return respond('style', STYLE);
    if (prompt.startsWith('提取小说')) {
      if (options.truncated) {
        options.truncated = false;
        return respond('facts', {}, true);
      }
      return respond('facts', { facts: [], locations, identities: options.missingCast ? undefined : people });
    }
    if (prompt.startsWith('只识别')) return respond('identity', { identities: people });
    if (prompt.startsWith('逐段核对')) {
      if (options.badChecks && options.badChecks-- > 0) return respond('coverage', { checkedParagraphIds: [] });
      return respond('coverage', { checkedParagraphIds: ids, locations: [], identities: [] });
    }
    if (prompt.includes('视觉小说场景导演')) {
      const known=options.withScene;
      const row={from:ids[0],through:ids.at(-1),kind:known ? (data.previous ? 'continue' : 'establish') : 'unknown',
        location:known?'竹影书房':'',frame:'current',quote:data.source[0].text,reason:known?'书房内':'仅有重复的天气描写，地点未定'};
      return respond('staging',{timeline:[row]});
    }
    if (prompt.startsWith('只把原文')) return respond('dialogue', { dialogueLines: data.context.catalog.paragraphs.map(
      (row: any) => ({ paragraphId: row.paragraphId, anchors: row.fragments.flatMap((fragment: any) => fragment.anchors) })) });
    if (prompt.includes('背景环境整理助手')) {
      const scenes = [...message.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)];
      return respond('environment', { environments: scenes.map(([, sceneId]) => ({ sceneId, environment: {
        description: options.description ?? '竹影书房内的深色木架、木桌和窗', layout: '窗居画面左侧，后方木架沿墙排开',
        camera: '平视广角，前景开阔', ambient: '安静清幽', lighting: '窗边柔和光线', timeOfDay: '不明',
        weather: '不明', objects: ['木架', '木桌', '窗户'], materials: ['木材']
      } })) });
    }
    if (prompt.includes('角色视觉设计助手')) return respond('design', PORTRAIT);
    if (prompt.includes('原文核对员')) return respond('review', { reviews: data.entries.map(({ id }: any) => ({ id, matchesSource: true })) });
    if (prompt.startsWith('只规划')) return respond('director', { shotProposals: [] });
    throw new Error('Unexpected request');
  };
  const events: ReadingPreparationProgress[] = [];
  const run = async (project: Project, mode: 'next' | 'full' = 'next', settings = config) => {
    const result = await prepareReadingSequence(project, 0, project.novel.paragraphs.length, settings, '', {
      mode, wholeBook: true, fetchFn, onProgress: event => events.push(event)
    });
    return applyReadingPreparation(project, result);
  };
  return { calls, events, run, peak: () => peak };
}

function sample() {
  const p = createProject(text, '长篇');
  p.visualStyle = { ...p.visualStyle, ...STYLE };
  return p;
}

it('prepares 71k characters in 7 windows, persists boundaries and never re-requests a verified window', async () => {
  const { run, events, calls } = service();
  const original = sample();
  const opening = await run(original);
  expect(opening.worldBible?.scannedParagraphs).toBe(912);
  expect(opening.readingPlan.endIdx).toBe(46);
  expect(calls.map(c => c.stage)).toEqual(['facts', 'coverage', 'staging', 'staging', 'dialogue', 'director']);
  expect(events.at(-1)).toMatchObject({ total: 7, completed: 1, requests: 6 });
  expect(events.at(-1)?.remainingMs).toBeGreaterThan(0);
  expect(getBookPreparationPending(opening)).toHaveLength(6);
  let current = approveReadingPlan(opening, true);
  expect(needsReadingLookahead(current)).toBe(true);
  for (let i = 1; i < 7; i++) {
    const saved = validateProject(JSON.parse(JSON.stringify(current)));
    const next = await run(saved);
    current = extendProgressivePlan(saved, next);
    expect(hasApprovedReadingPlan(current)).toBe(true);
    expect(needsReadingLookahead(current)).toBe(false);
    if (i === 1) {
      expect(() => extendProgressivePlan(approveReadingPlan(opening, false), next)).toThrow();
      expect(() => extendProgressivePlan({ ...saved, readingPlan: { ...saved.readingPlan, paused: true } }, next)).toThrow();
      expect(needsReadingLookahead({ ...current, readingProgress: { paragraphIdx: 40, timestamp: null } })).toBe(true);
    }
  }
  expect(current.readingPlan.endIdx).toBe(912);
  expect(current.novel).toEqual(original.novel);
  expect(getBookPreparationPending(current)).toEqual([]);
  expect(calls).toHaveLength(42);
  expect(calls.every(row => row.thinking === 'disabled' && row.maxTokens <= 16384)).toBe(true);
  expect(calls.filter(row => row.stage === 'coverage').flatMap(row => row.ids)).toEqual(original.novel.paragraphs.map(p => p.id));
  await run(current, 'full');
  expect(calls).toHaveLength(42);
});

it('retains evidence and visual reviews and limits concurrency to two with a real character and location', async () => {
  const engine = service({ withScene: true });
  const p = createProject('季禾走进竹影书房。\n　\n' + text, '书房');
  const draft = await engine.run(p);
  expect(engine.peak()).toBe(2);
  expect(draft.storyState?.identities[0].evidence.paragraphId).toBe('p-0');
  expect(draft.characters[0].name).toBe('季禾');
  expect(draft.scenes[0].location).toBe('竹影书房');
  expect(engine.calls.filter(item => item.stage === 'review')).toHaveLength(2);
  expect(engine.calls.every(row => !row.ids.includes('p-1'))).toBe(true);
  expect(draft.readingPlan.status).toBe('draft');
  const accepted = approveReadingPlan(draft, true);
  const next = extendProgressivePlan(accepted, await engine.run(accepted));
  expect(next.characters[0].visualDesign).toEqual(accepted.characters[0].visualDesign);
  expect(next.scenes[0].prompt).toBe(accepted.scenes[0].prompt);
  expect(next.sceneDirection?.map(w=>w.rows[0].sceneId)).toEqual([accepted.scenes[0].id,accepted.scenes[0].id]);
  expect(engine.calls.filter(c=>c.stage==='staging')).toHaveLength(2);
  expect(next.novel.fullText).toBe(p.novel.fullText);
});

it('continues past a bad background without reprocessing the opening or silently approving it on resume', async () => {
  const engine = service({ withScene: true, description: '竹影书房窗外出现人影。' });
  const p = createProject('季禾走进竹影书房。\n' + text, '跳过背景');
  const draft = await engine.run(p);
  const id = draft.scenes[0].id;
  const book = draft.storyState!.bookPreparation!;
  // V0.3.3 可能保存了已通过原文检查但被画面卡住的窗口。
  book.pending.unshift({ start: 0, end: draft.readingPlan.endIdx, reason: '背景正向提示词包含人物元素「人影」' });
  expect(getBookPreparationPending(draft).some(row => row.start === 0)).toBe(false);
  const approved = validateProject(JSON.parse(JSON.stringify(approveReadingPlan(draft, true))));
  expect(approved.readingPlan.deferredSceneIds).toEqual([id]);
  expect(approved.readingPlan.designVersions[approved.characters[0].id]).toBeDefined();
  expect(getReadingAssetQueue(approved, 0).map(row => row.id)).not.toContain(approved.characters[0].id);
  const next = extendProgressivePlan(approved, await engine.run(approved));
  expect(hasApprovedReadingPlan(next)).toBe(true);
  expect(next.readingPlan.endIdx).toBeGreaterThan(approved.readingPlan.endIdx);
  expect(next.readingPlan.sceneVersions[id]).toBeUndefined();
  expect(next.novel.fullText).toBe(p.novel.fullText);
  expect(engine.calls.filter(row => row.stage === 'environment')).toHaveLength(1);
  expect(engine.calls.filter(row => row.stage === 'coverage' && row.ids.includes('p-0'))).toHaveLength(1);
});

it('falls back to identity extraction, splits truncated source and keeps short-output windows smaller', async () => {
  const { run, calls } = service({ missingCast: true, truncated: true });
  const draft = await run(sample(), 'next', { ...config, maxTokens: 4096, thinkingMode: 'enabled' });
  expect(draft.storyState?.bookPreparation?.pace).toBe('balanced');
  expect(calls.filter(item => item.stage === 'facts')).toHaveLength(3);
  expect(calls.filter(item => item.stage === 'identity')).toHaveLength(1);
  expect(calls.every(item => item.thinking === 'enabled')).toBe(true);
  expect(hasApprovedReadingPlan(approveReadingPlan(draft))).toBe(true);
});
it('retries missing checks only and never approves incomplete coverage', async () => {
  const { run, calls } = service({ badChecks: 10 });
  const failed = await run(sample());
  expect(calls.filter(c => c.stage === 'facts')).toHaveLength(1);
  expect(calls.filter(c => c.stage === 'coverage').length).toBeGreaterThan(1);
  expect(calls.some(c => c.stage === 'director')).toBe(false);
  expect(() => approveReadingPlan(failed)).toThrow(/未完成/);
});

it('bounds dialogue and direction requests even for a single unbroken paragraph', async () => {
  const { run, calls } = service();
  const p = createProject('“出发吧。”' + text.slice(0, 12500).replaceAll('\n', '') + '。她喊道：“到站了。”', '长段');
  p.visualStyle = { ...p.visualStyle, ...STYLE };
  const result = await run(p);
  expect(calls.every(row => row.sourceChars <= 3600)).toBe(true);
  expect(calls.filter(row => row.stage === 'director').length).toBeGreaterThan(1);
  expect(result.novel).toEqual(p.novel);
  expect(result.dialogueLines).toHaveLength(1);
  const speech = result.dialogueLines[0].segments?.filter(part => part.type === 'dialogue');
  expect(speech?.map(part => p.novel.fullText.slice(part.start, part.end)).join('')).toMatch(/出发吧.*到站了/);
  expect(validateProject(result).novel.paragraphs).toHaveLength(1);
});

it('stops immediately on credentials errors and respects cancellation while rate limited', async () => {
  for (const code of [401, 429]) {
    const p = sample();
    const controller = new AbortController();
    let calls = 0;
    const sequence = prepareReadingSequence(p, 0, p.novel.paragraphs.length, config, '', {
      mode: 'next', wholeBook: true, signal: controller.signal,
      fetchFn: async () => { calls++; return new Response('', { status: code, headers: { 'retry-after': '20' } }); },
      onProgress(event) { if (event.retry) controller.abort(); }
    });
    if (code === 429) await expect(sequence).rejects.toThrow(/取消/);
    else expect((await sequence).project.storyState?.bookPreparation?.pending[0].reason).toContain('401');
    expect(calls).toBe(1);
  }
});
