import { describe, expect, it } from 'vitest';
import { buildCharacterPrompt } from '../../src/shared/prompts';

describe('prompts: buildCharacterPrompt', () => {
  it('keeps renderable facts and suggestions while leaving names, unknowns and metadata out', () => {
    const p = buildCharacterPrompt({
      name: '林溪',
      appearanceFacts: [{ description: '蓝衣' }, { description: '油纸伞' }],
      visualSuggestions: ['温婉'],
      unknowns: ['年龄']
    });
    // 名字可能被模型当作画面文字渲染；未知信息不是可渲染事实，均不得进入提示词。
    expect(p).not.toContain('林溪');
    expect(p).not.toContain('年龄');
    expect(p).toContain('蓝衣');
    expect(p).toContain('油纸伞');
    expect(p).toContain('温婉');
  });
});
