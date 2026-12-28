import { describe, expect, it, vi } from 'vitest';
import { proposeCharacterDesign, proposeVisualStyle, sampleStyleParagraphs } from '../../src/main/visual-proposals';
import { TextProviderConfigSchema } from '../../src/shared/schema';
import { applyDesignProposal, applyStyleProposal } from '../../src/shared/visual-workflow';
import {
  approvedStyle,
  baseProject,
  PORTRAIT,
  withCharacter
} from '../helpers/visual-fixture';

const config = TextProviderConfigSchema.parse({
  baseUrl: 'http://127.0.0.1:8888/v1',
  model: 'fixture-text',
  timeoutMs: 300000
});

function reply(content: unknown) {
  return new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }]
  }), { headers: { 'content-type': 'application/json' } });
}

function longNovel(paragraphs: number) {
  const project = baseProject(Array.from({ length: paragraphs }, (_, index) =>
    `段落${index}：${'雨'.repeat(300)}`).join('\n'));
  project.novel.chapters = Array.from({ length: paragraphs }, (_, index) => ({
    id: `ch-${index}`,
    title: `第${index + 1}章`,
    paragraphStartIdx: index,
    paragraphEndIdx: index + 1
  }));
  return project;
}

describe('bounded whole-book style sampling', () => {
  it('caps paragraphs and characters while keeping first/last and full-book coverage', () => {
    const project = longNovel(120);
    const { samples, coverage } = sampleStyleParagraphs(project);
    expect(samples.length).toBeLessThanOrEqual(48);
    expect(samples.reduce((total, sample) => total + sample.text.length, 0)).toBeLessThanOrEqual(14000);
    expect(samples[0].id).toBe('p-0');
    expect(samples.at(-1)?.id).toBe('p-119');
    expect(samples.every(sample => project.novel.paragraphs.some(paragraph => paragraph.id === sample.id))).toBe(true);
    expect(coverage).toContain('全书共 120 段');
    expect(coverage).toContain('本次抽样');
    expect(coverage).toContain('p-0');
    expect(coverage).toContain('p-119');
    expect(coverage).toContain('均匀抽样');
  });

  it('includes chapter boundaries when they fit and reports an honest bound otherwise', () => {
    const small = longNovel(20);
    small.novel.chapters = [
      { id: 'ch-0', title: '第一章', paragraphStartIdx: 0, paragraphEndIdx: 10 },
      { id: 'ch-1', title: '第二章', paragraphStartIdx: 10, paragraphEndIdx: 20 }
    ];
    expect(sampleStyleParagraphs(small).coverage).toContain('各章边界');
    expect(sampleStyleParagraphs(longNovel(120)).coverage).not.toContain('各章边界');
  });
});

describe('style proposals', () => {
  it('returns a bounded, evidence-backed draft that cannot approve itself', async () => {
    const project = longNovel(60);
    const sampled = sampleStyleParagraphs(project).samples[0].id;
    const fetchFn = vi.fn(async () => reply({
      genre: '古风',
      era: '架空',
      rendering: '水彩与数字绘画结合',
      palette: '青灰与浅蓝',
      evidenceParagraphIds: [sampled],
      sourceDescription: '覆盖全书代表段落',
      status: 'approved',
      version: 99
    }));

    const result = await proposeVisualStyle(project, config, '', new AbortController().signal, fetchFn as typeof fetch);
    expect(result.projectId).toBe(project.id);
    expect(result.sourceVersion).toBe(project.visualStyle.version);
    expect(result.reviewContextToken).toMatch(/^proposal-style-v1-/);
    expect(result.style.status).toBe('unreviewed');
    expect(result.style.version).toBe(0);
    expect(result.style.evidenceParagraphIds).toEqual([sampled]);
    const request = JSON.parse(String(fetchFn.mock.calls[0][1]!.body));
    expect(request.messages[1].content).toContain(`[${sampled}]`);
    // 正常主进程提案自带有效令牌，可直接应用；应用是纯函数，不额外调用文本模型。
    expect(applyStyleProposal(project, result).visualStyle.evidenceParagraphIds).toEqual([sampled]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('rejects evidence outside the sampled set and content-free proposals', async () => {
    const project = longNovel(60);
    const sampledIds = new Set(sampleStyleParagraphs(project).samples.map(sample => sample.id));
    const unsampled = project.novel.paragraphs.find(paragraph => !sampledIds.has(paragraph.id))!.id;
    const outsideSample = vi.fn(async () => reply({
      genre: '古风', rendering: '水彩', evidenceParagraphIds: [unsampled]
    }));
    await expect(proposeVisualStyle(project, config, '', new AbortController().signal, outsideSample as typeof fetch))
      .rejects.toThrow(/抽样之外/);

    const unknownEvidence = vi.fn(async () => reply({
      genre: '古风', rendering: '水彩', evidenceParagraphIds: ['p-999']
    }));
    await expect(proposeVisualStyle(project, config, '', new AbortController().signal, unknownEvidence as typeof fetch))
      .rejects.toThrow(/未知段落/);

    const insufficient = vi.fn(async () => reply({
      rendering: '水彩', evidenceParagraphIds: ['p-0']
    }));
    await expect(proposeVisualStyle(project, config, '', new AbortController().signal, insufficient as typeof fetch))
      .rejects.toThrow(/内容不足/);

    const noEvidence = vi.fn(async () => reply({
      genre: '古风', rendering: '水彩'
    }));
    await expect(proposeVisualStyle(project, config, '', new AbortController().signal, noEvidence as typeof fetch))
      .rejects.toThrow(/证据/);
  });
});

describe('character design proposals', () => {
  it('accepts one paragraph, rejects alternate looks, and ignores unsolicited model metadata', async () => {
    const project = approvedStyle(withCharacter(baseProject()));
    const send = (body: unknown) => vi.fn<typeof fetch>().mockResolvedValue(reply(body));
    const signal = new AbortController().signal;
    const invalid = send({ portraitPrompt: '室内穿西装；冬季外出加大衣' });
    await expect(proposeCharacterDesign(project, 'char-a', config, '', signal, invalid, { requireComplete: true }))
      .rejects.toThrow(/立绘提示词.*一个固定状态/u);
    const request = JSON.parse(String(invalid.mock.calls[0][1]?.body));
    expect(request.messages[0].content).toContain('同一画面中只出现一次');
    expect(request.messages[0].content).not.toMatch(/"age"|"hair"|"clothing"/);
    const valid = send({ portraitPrompt: '藏青外套内搭浅灰衬衫', designNotes: '其他场合也可能穿大衣' });
    await expect(proposeCharacterDesign(project, 'char-a', config, '', signal, valid, { requireComplete: true }))
      .resolves.toMatchObject({ design: { portraitPrompt: '藏青外套内搭浅灰衬衫', designNotes: '', status: 'unreviewed' } });
    await expect(proposeCharacterDesign(project, 'char-a', config, '', signal,
      send({ portraitPrompt: '乌黑及肩直发，穿深灰外套，不佩戴耳环或项链' }), { requireComplete: true })).resolves.toBeDefined();
    await expect(proposeCharacterDesign(project, 'char-a', config, '', signal,
      send({ portraitPrompt: '深灰外套，无耳环或戴银质胸针' }), { requireComplete: true })).rejects.toThrow(/固定状态/u);
  });

  it('does not feed scene weather into the upstream character design brief', async () => {
    const project = approvedStyle(withCharacter(baseProject()), {
      rendering: '写实电影感，雪景与走廊构图', texture: '雪粒粗粝，衣物纹理', lighting: '冬季雪地反光',
      palette: '冷灰、雪白、青蓝', region: '上海，雨中的街道'
    });
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => reply(PORTRAIT));
    await proposeCharacterDesign(project, 'char-a', config, '', new AbortController().signal, request);
    const user = JSON.parse(String(request.mock.calls[0][1]?.body)).messages[1].content;
    expect(user).toMatch(/上海.*写实电影感.*冷灰.*纯白.*衣物纹理/);
    expect(user).not.toMatch(/雪|走廊|雨中的街道/);
  });

  it('requires an approved style before proposing', async () => {
    const project = withCharacter(baseProject());
    await expect(proposeCharacterDesign(project, 'char-a', config, '', new AbortController().signal))
      .rejects.toThrow(/全书风格/);
  });

  it('uses analyzed facts within the analyzed range only and forces draft status', async () => {
    const project = approvedStyle(withCharacter(baseProject([
      '林溪第一次出现，穿浅蓝衣裙。',
      '第二段。',
      '第三段。',
      '第四段。',
      '第五段。',
      '第六段。',
      '第七段。',
      '第八段。',
      '第九段。',
      '未来剧情：林溪其实是敌国间谍。'
    ].join('\n'))));
    project.analysisHistory = [{ timestamp: new Date().toISOString(), chunkStartIdx: 0, chunkEndIdx: 3, success: true, errorMessage: null }];

    const fetchFn = vi.fn(async () => reply({
      ...PORTRAIT,
      status: 'approved',
      version: 8
    }));
    const result = await proposeCharacterDesign(project, 'char-a', config, '', new AbortController().signal, fetchFn as typeof fetch);
    expect(result.projectId).toBe(project.id);
    expect(result.characterId).toBe('char-a');
    expect(result.styleVersion).toBe(project.visualStyle.version);
    expect(result.designVersion).toBe(project.characters[0].visualDesign.version);
    expect(result.reviewContextToken).toMatch(/^proposal-design-v1-/);
    expect(result.design.status).toBe('unreviewed');
    expect(result.design.version).toBe(0);
    expect(applyDesignProposal(project, result).characters[0].visualDesign.portraitPrompt).toBe(PORTRAIT.portraitPrompt);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const request = JSON.parse(String(fetchFn.mock.calls[0][1]!.body));
    const user = request.messages[1].content;
    expect(user).toContain('林溪第一次出现');
    expect(user).toContain('已分析范围');
    expect(user).not.toContain('敌国间谍');
    expect(user).not.toContain('[p-9]');
    expect(user).not.toContain('[p-8]');
  });

  it('rejects empty or identity-only portrait paragraphs', async () => {
    const project = approvedStyle(withCharacter(baseProject('林溪出现。\n第二段。')));
    project.analysisHistory = [{ timestamp: new Date().toISOString(), chunkStartIdx: 0, chunkEndIdx: 1, success: true, errorMessage: null }];
    const fetchFn = vi.fn(async () => reply({ portraitPrompt: '一个女生。' }));
    await expect(proposeCharacterDesign(project, 'char-a', config, '', new AbortController().signal, fetchFn as typeof fetch))
      .rejects.toThrow(/具体可见/);
  });
});
