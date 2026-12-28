import { describe, expect, it } from 'vitest';
import { CharacterSchema } from '../../src/shared/schema';
import type { Project, SceneEnvironment } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import {
  emptySceneEnvironment,
  environmentContaminationProblems,
  scenePromptContaminationProblems
} from '../../src/shared/scene-environment';

const project: Project = {
  ...createProject('第一段，窗外下着雨。\n第二段，房间里很安静。', '环境边界测试', 'utf-8'),
  characters: [
    CharacterSchema.parse({ id: 'char-liang', name: '梁教授', aliases: ['梁老师'] }),
    CharacterSchema.parse({ id: 'char-baijingyu', name: '白景玉', aliases: [] })
  ]
};

function sceneWith(description: string, patch: Partial<SceneEnvironment> = {}) {
  return {
    environment: {
      ...emptySceneEnvironment(),
      description,
      ...patch
    }
  };
}

function environmentProblems(text: string): string[] {
  return environmentContaminationProblems(sceneWith(text), project);
}

function promptProblems(text: string): string[] {
  return scenePromptContaminationProblems(text, project);
}

describe('pure environment: legitimate place names and architecture vocabulary', () => {
  it.each([
    '警察局会议室',
    '教授办公室',
    '人字形屋顶',
    '服装店',
    '山峦剪影',
    '警察局外的安静街道'
  ])('accepts the real source location %s in environment data and edited prompts', location => {
    expect(environmentProblems(location)).toEqual([]);
    expect(promptProblems(`场景背景：${location}，午后光线柔和，空间安静。`)).toEqual([]);
  });

  it('still rejects actual occupation-based people when contextual cues are present', () => {
    for (const text of ['一名警察站在门口', '女助理站在桌边', '教授坐在办公桌前', '侦探正在勘察现场']) {
      const env = environmentProblems(text);
      const prompt = promptProblems(`场景背景：${text}。`);
      expect(env.length).toBeGreaterThan(0);
      expect(prompt.length).toBeGreaterThan(0);
    }
  });
});

describe('pure environment: negation and fixed layout clauses', () => {
  it.each([
    '无人物',
    '画面中没有任何人物',
    '画面中没有任何人物，只剩安静院落',
    'no people',
    'no people, empty room',
    'police station',
    'standing lamp',
    'police station with a standing lamp'
  ])('accepts the wholly negative or environmental clause %s', text => {
    expect(environmentProblems(text)).toEqual([]);
    expect(promptProblems(`场景背景：${text}。`)).toEqual([]);
  });

  it.each([
    '为人物立绘与对话保留可读空间',
    '人物立绘与对话保留可读空间',
    '为人物立绘保留空间',
    '为角色保留可读空间',
    '前景干净，为人物立绘与对话保留可读空间'
  ])('accepts the fixed layout instruction %s', text => {
    expect(environmentProblems(text)).toEqual([]);
    expect(promptProblems(`场景背景：安静的室内。${text}。`)).toEqual([]);
  });
});

describe('pure environment: UI/dialogue layout metadata is not people chatting', () => {
  it.each([
    '平视中景广角，小院门位于画面右侧，左侧与下方保留立绘和对话空间',
    '为底部对话框留白',
    '画面下方预留对话框区域',
    '底部预留对话框区域',
    '为底部对话框预留空间',
    '画面下方为对话框预留可读空间',
    '前景为对话文字留白',
    '为对白框留白',
    '下方预留文本框区域',
    '右侧留出立绘叠加区域',
    '画面底部预留对话框区域供立绘叠加',
    '左侧与下方为人物立绘和对话框保留空间',
    '人物立绘与对话保留可读空间',
    '为角色保留可读空间',
    '画面下方留白用于对话框，前景保持干净',
    'leave bottom space for a dialogue box, keep the foreground clean',
    'reserved foreground area for portrait overlays, empty room'
  ])('accepts the legitimate layout phrase %s in environment data and edited prompts', text => {
    expect(environmentProblems(text)).toEqual([]);
    expect(promptProblems(`场景背景：${text}。`)).toEqual([]);
  });

  it.each([
    '不绘制对话框',
    '不包含人物对话',
    '画面中不出现人物或无人物对话',
    '不绘制任何对话框或文字'
  ])('accepts the explicit UI/person negative %s', text => {
    expect(environmentProblems(text)).toEqual([]);
    expect(promptProblems(`场景背景：${text}。`)).toEqual([]);
  });

  it.each([
    '人物对话',
    '角色对话',
    '角色保留对话内容',
    '二人对话',
    '两人正在对话',
    '两个人正在对话',
    '两个男子正在对话',
    '两个男子穿着西装',
    '女子身着浅蓝色衣裙',
    '三个少女低声交谈',
    '站着交谈',
    '围桌对话',
    '众人围坐聊天',
    '他们正在讨论',
    '人们相互争吵'
  ])('still rejects the actual human dialogue/action %s', text => {
    const env = environmentProblems(text);
    const prompt = promptProblems(`场景背景：${text}。`);
    expect(env.length).toBeGreaterThan(0);
    expect(prompt.length).toBeGreaterThan(0);
  });

  it('does not whitelist a whole clause merely because it contains 留白/对话框/对话空间', () => {
    for (const text of [
      '对话框旁的男子正在交谈',
      '留白处站着一个人',
      '对话空间旁有少女微笑',
      '画面下方留白，人物站立',
      '画面下方留白；梁教授站立'
    ]) {
      expect(environmentProblems(text).length).toBeGreaterThan(0);
      expect(promptProblems(`场景背景：${text}。`).length).toBeGreaterThan(0);
    }
  });

  it('rejects a real person action in the same clause as a layout instruction, with or without punctuation', () => {
    for (const text of [
      '为对话框留白，梁教授站立',
      '为对话框留白梁教授站立',
      '底部预留对话框区域，两个男子正在对话',
      '底部预留对话框区域两个男子正在对话',
      '为对话框留白二人对话',
      '底部预留对话框区域人物对话',
      '为对话框留白站着交谈',
      '为对话框留白围桌对话',
      '人物立绘与对话留白人物对话'
    ]) {
      const env = environmentProblems(text);
      const prompt = promptProblems(`场景背景：${text}。`);
      expect(env.length).toBeGreaterThan(0);
      expect(prompt.length).toBeGreaterThan(0);
    }
  });

  it('keeps known character names and IDs blocked inside layout-looking text', () => {
    for (const text of ['为梁教授立绘留白', '为白景玉与对话留白', '为 char-baijingyu 立绘留白']) {
      const expected = text.includes('梁教授') ? '梁教授' : '白景玉';
      expect(environmentProblems(text).join('；')).toContain(expected);
      expect(promptProblems(`场景背景：${text}。`).join('；')).toContain(expected);
    }
  });
});

describe('pure environment: raw positive clauses cannot hide behind a negative', () => {
  it.each(['，', ',', '。', '.', '；', ';', '：', ':', '！', '!', '？', '?', '\n'])(
    'rejects an ASCII/CJK punctuation-separated positive clause (%j) in environment data',
    separator => {
      const text = `无人物${separator}梁教授站立`;
      const problems = environmentProblems(text);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join('；')).toContain('梁教授');
    }
  );

  it.each(['，', ',', '。', '.', '；', ';', '：', ':', '！', '!', '？', '?', '\n'])(
    'rejects an ASCII/CJK punctuation-separated positive clause (%j) in edited prompts',
    separator => {
      const problems = promptProblems(`场景背景：无人物${separator}梁教授站立。`);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join('；')).toContain('梁教授');
    }
  );

  it('rejects explicit English human/action descriptions without rejecting environmental noun phrases', () => {
    const problems = promptProblems('场景背景：empty room, no people, a man standing at the desk.');
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('；')).toContain('man');

    expect(promptProblems('场景背景：police station interior, standing lamp near the counter.')).toEqual([]);
    expect(promptProblems('场景背景：no people, empty room.')).toEqual([]);
  });

  it('keeps a known cast identity or ID blocked even when it directly follows a negator', () => {
    const names = [
      environmentProblems('无白景玉'),
      environmentProblems('无人物，白景玉站立'),
      promptProblems('场景背景：无人物，白景玉站立。'),
      environmentProblems('没有人物 char-baijingyu'),
      promptProblems('场景背景：没有人物 char-baijingyu。')
    ];
    expect(names[0].join('；')).toContain('白景玉');
    expect(names[1].join('；')).toContain('白景玉');
    expect(names[2].join('；')).toContain('白景玉');
    expect(names[3].join('；')).toContain('白景玉');
  });
});
