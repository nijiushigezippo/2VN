import { describe, expect, it } from 'vitest';
import type { ImageTarget, Project } from '../../src/shared/schema';
import {
  buildAssetPrompt,
  buildImagePrompt,
  getGenerationBlockReason,
  getGenerationContext,
  getReadablePortrait,
  getScenePromptBlockReason,
  updateCharacterDesign,
  updateVisualStyle
} from '../../src/shared/visual-workflow';
import {
  addApprovedExpression,
  approvedBaseProject,
  approvedScene,
  DESIGN
} from '../helpers/visual-fixture';
import { approveReadingPlan } from '../../src/shared/reading-flow';
import { buildEnvironmentPrompt, sceneEnvironmentOf } from '../../src/shared/scene-environment';

const NOTE_SENTINEL = 'AUDIT_NOTE_MUST_NOT_RENDER_7F3A';
const STYLE_NOTE_SENTINEL = 'STYLE_NOTE_MUST_NOT_RENDER_91BC';
const SOURCE_SENTINEL = 'SOURCE_DESCRIPTION_MUST_NOT_RENDER_D2E4';
const CHAR_PROMPT_SENTINEL = 'OLD_CHAR_PROMPT_MUST_NOT_RENDER_A5C6';
const UNKNOWN_SENTINEL = 'UNKNOWN_METADATA_MUST_NOT_RENDER_0B71';
const NAME_SENTINEL = 'CHARACTER_NAME_MUST_NOT_RENDER_83F2';
const BOOK_TITLE_SENTINEL = 'BOOK_TITLE_MUST_NOT_RENDER_4C9D';
const ASSET_ID_SENTINEL = 'asset-id-must-not-render-5e20';
const CONTEXT_SENTINEL = 'IN_FLIGHT_CONTEXT_TOKEN_MUST_STAY_STABLE';

const ALL_ROLE_TARGETS: ImageTarget[] = [
  { type: 'character', id: 'char-a', kind: 'base' },
  { type: 'character', id: 'char-a', kind: 'expression', expression: 'happy' },
  { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' },
  { type: 'character', id: 'char-a', kind: 'face' },
  { type: 'character', id: 'char-a', kind: 'front' },
  { type: 'character', id: 'char-a', kind: 'side' },
  { type: 'character', id: 'char-a', kind: 'back' }
];

function withReviewSentinels(): Project {
  let project = approvedBaseProject();
  // 仅备注编辑必须保留批准/版本；这些 sentinel 只存在于审核/元数据，不得进入图片请求。
  project = updateVisualStyle(project, { notes: STYLE_NOTE_SENTINEL });
  project = { ...project, visualStyle: { ...project.visualStyle, sourceDescription: SOURCE_SENTINEL } };
  project = updateCharacterDesign(project, 'char-a', { designNotes: NOTE_SENTINEL });
  project = {
    ...project,
    title: BOOK_TITLE_SENTINEL,
    characters: project.characters.map(character => character.id === 'char-a' ? {
      ...character,
      name: NAME_SENTINEL,
      prompt: CHAR_PROMPT_SENTINEL,
      unknowns: [UNKNOWN_SENTINEL],
      visualSuggestions: [UNKNOWN_SENTINEL],
      aliases: [UNKNOWN_SENTINEL],
      basePortrait: character.basePortrait
        ? { ...character.basePortrait, meta: character.basePortrait.meta ? { ...character.basePortrait.meta, id: ASSET_ID_SENTINEL } : character.basePortrait.meta }
        : character.basePortrait,
      reviewerAuditMetadata: UNKNOWN_SENTINEL
    } : character)
  };
  return project;
}

function allPromptStrings(prompts: string[]): string {
  return prompts.join('\n---\n');
}

describe('image prompt field whitelist', () => {
  it('shows the submission failure before approving a background draft and accepts a rebuilt environment prompt', () => {
    const project = approvedScene(approvedBaseProject());
    const scene = project.scenes[0];
    const dirty = {
      ...project,
      scenes: [{ ...scene, prompt: '积雪覆盖空地，画面中央的物件旁可以看见一位女人。', promptStatus: 'edited' as const }]
    };
    const problem = getScenePromptBlockReason(dirty, scene.id);
    expect(problem).toContain('女人');
    const skipped = approveReadingPlan(dirty);
    expect(skipped.readingPlan.deferredSceneIds).toEqual([scene.id]);
    expect(skipped.readingPlan.sceneVersions[scene.id]).toBeUndefined();
    expect(skipped.scenes[0].promptStatus).toBe('edited');
    const approvedDraft = { ...dirty, scenes: [{ ...dirty.scenes[0], promptStatus: 'approved' as const }] };
    expect(getGenerationBlockReason(approvedDraft, { type: 'scene', id: scene.id })).toBe(problem);
    const rebuilt = { ...dirty, scenes: [{ ...dirty.scenes[0], prompt: buildEnvironmentPrompt(sceneEnvironmentOf(scene)) }] };
    expect(getScenePromptBlockReason(rebuilt, scene.id)).toBeNull();
    expect(approveReadingPlan(rebuilt).readingPlan.sceneVersions[scene.id]).toBe(scene.promptVersion);
  });

  it.each(['大学女生宿舍', '女子宿舍', 'women’s dormitory'])('keeps the setting %s while rejecting people beside it', location => {
    const project = approvedScene(approvedBaseProject());
    const scene = project.scenes[0];
    project.characters[0].name = '女生';
    scene.prompt = `雪后的${location}，砖墙和门廊都能看到积雪。`;
    const target = { type: 'scene' as const, id: scene.id };
    expect(getScenePromptBlockReason(project, scene.id)).toBeNull();
    expect(buildImagePrompt(project, target).positive).toContain(location);
    scene.prompt += '有个女生站在门口。';
    expect(getScenePromptBlockReason(project, scene.id)).toContain('女生');
  });

  it('keeps all review-only sentinels out of every role target prompt', () => {
    const project = withReviewSentinels();
    const prompts = ALL_ROLE_TARGETS.map(target => buildAssetPrompt(project, target));
    const payload = allPromptStrings(prompts);

    for (const sentinel of [
      NOTE_SENTINEL,
      STYLE_NOTE_SENTINEL,
      SOURCE_SENTINEL,
      CHAR_PROMPT_SENTINEL,
      UNKNOWN_SENTINEL,
      NAME_SENTINEL,
      BOOK_TITLE_SENTINEL,
      ASSET_ID_SENTINEL
    ]) expect(payload, sentinel).not.toContain(sentinel);

    expect(payload).not.toMatch(/designNotes|sourceDescription|evidenceParagraphIds|reviewerAuditMetadata/);
    expect(prompts).toHaveLength(7);
    for (const target of ALL_ROLE_TARGETS) {
      const prompt = buildAssetPrompt(project, target);
      const spec = buildImagePrompt(project, target);
      expect(prompt).toBe(spec.positive);
      if (target.kind === 'expression' || target.kind === 'pose') {
        expect(prompt).not.toContain(DESIGN.face);
        expect(prompt).not.toContain(DESIGN.clothing);
        expect(prompt).toContain('保持同一角色的脸型');
      } else {
        expect(prompt).toContain(DESIGN.face);
        expect(prompt).toContain(DESIGN.clothing);
      }
      // avoid 与全书 negativePrompt 是负向约束，只进入 negative。
      expect(spec.negative).toContain(DESIGN.avoid);
      expect(spec.negative).toContain('文字、水印');
      expect(spec.positive).not.toContain('应避免：');
      expect(spec.positive).not.toContain('需要避免：');
    }
    for (const target of ALL_ROLE_TARGETS.slice(0, 3)) {
      const prompt = prompts[ALL_ROLE_TARGETS.indexOf(target)];
      expect(prompt).toContain('腰部以上');
      expect(prompt).toContain('纯白色 #FFFFFF');
    }
  });

  it('keeps style notes and scene narrative/cast metadata out of pure-environment prompts', () => {
    let project = approvedScene(approvedBaseProject());
    project = updateVisualStyle(project, { notes: STYLE_NOTE_SENTINEL });
    project = {
      ...project,
      title: BOOK_TITLE_SENTINEL,
      scenes: project.scenes.map(scene => ({
        ...scene,
        summary: `场景剧情摘要 ${UNKNOWN_SENTINEL}`,
        presentCharacters: [NAME_SENTINEL],
        requiredObjects: [`剧情道具 ${UNKNOWN_SENTINEL}`]
      }))
    };
    const prompt = buildAssetPrompt(project, { type: 'scene', id: 'scene-1' });
    const spec = buildImagePrompt(project, { type: 'scene', id: 'scene-1' });
    expect(prompt).toContain('场景背景：');
    expect(prompt).not.toMatch(/对话框|对话文字|立绘|UI|字幕|文字框|截图/);
    expect(spec.negative).toContain('人物');
    expect(spec.negative).toContain('对话框');
    expect(prompt).not.toContain(STYLE_NOTE_SENTINEL);
    expect(prompt).not.toContain(UNKNOWN_SENTINEL);
    expect(prompt).not.toContain(NAME_SENTINEL);
    expect(prompt).not.toContain(BOOK_TITLE_SENTINEL);
  });

  it('does not invent unrelated scars, tattoos, crime, illness, or wheelchairs for a normal character', () => {
    let project = approvedBaseProject();
    project = {
      ...project,
      visualStyle: { ...project.visualStyle, notes: STYLE_NOTE_SENTINEL, negativePrompt: '文字、水印、现代物件' },
      characters: project.characters.map(character => ({
        ...character,
        appearanceFacts: [{ description: '浅蓝色衣裙，乌黑长发，随身携带半旧油纸伞', evidenceParagraphIds: ['p-0'] }],
        visualDesign: {
          ...character.visualDesign,
          accessories: '半旧油纸伞',
          avoid: '无',
          designNotes: NOTE_SENTINEL
        }
      }))
    };
    const prompt = buildAssetPrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
    expect(prompt).toContain('浅蓝色衣裙');
    expect(prompt).toContain('半旧油纸伞');
    expect(prompt).not.toMatch(/轮椅|伤疤|纹身|犯罪记录|疾病|伤痕/);
    expect(prompt).not.toContain(NOTE_SENTINEL);
  });

  it('omits standalone unknown placeholders without rewriting meaningful descriptions or explicit negatives', () => {
    let project = approvedBaseProject();
    project = {
      ...project,
      visualStyle: { ...project.visualStyle, palette: '不详' },
      characters: project.characters.map(character => ({
        ...character,
        appearanceFacts: [
          { description: '浅蓝色衣裙，乌黑长发', evidenceParagraphIds: ['p-0'] },
          { description: '原文未明确', evidenceParagraphIds: ['p-0'] },
          { description: '年代不详的玉佩', evidenceParagraphIds: ['p-0'] }
        ],
        visualDesign: {
          ...character.visualDesign,
          age: '不详',
          body: '待补充',
          accessories: '无饰品'
        }
      }))
    };
    const prompt = buildAssetPrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
    expect(prompt).not.toContain('年龄感：不详');
    expect(prompt).not.toContain('体型：待补充');
    expect(prompt).not.toContain('主色调：不详');
    expect(prompt).not.toContain('原文未明确');
    // 只丢弃整字段占位；真实描述中的“不详”与明确的“无饰品”原样保留。
    expect(prompt).toContain('年代不详的玉佩');
    expect(prompt).toContain('无饰品');
    expect(prompt).toContain('浅蓝色衣裙，乌黑长发');
  });

  it('preserves explicit source-fact props and seating/body facts', () => {
    let project = approvedBaseProject();
    project = {
      ...project,
      characters: project.characters.map(character => ({
        ...character,
        appearanceFacts: [{
          description: '因腿部旧伤使用轮椅行动，膝上常放一根白色长杖',
          evidenceParagraphIds: ['p-0']
        }]
      }))
    };
    const prompt = buildAssetPrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
    expect(prompt).toContain('轮椅');
    expect(prompt).toContain('白色长杖');
    expect(prompt).toContain('旧伤');
  });
});

describe('note-only edits are review metadata only', () => {
  it('updates notes without changing approval, versions, image readability, cutouts or context', () => {
    let project = addApprovedExpression(approvedBaseProject());
    const styleVersion = project.visualStyle.version;
    const designVersion = project.characters[0].visualDesign.version;
    const context = getGenerationContext(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    });
    const cutout = project.characters[0].expressionPortraits.happy?.cutout?.dataUrl;

    project = updateVisualStyle(project, { notes: STYLE_NOTE_SENTINEL });
    project = updateCharacterDesign(project, 'char-a', { designNotes: NOTE_SENTINEL });

    expect(project.visualStyle.status).toBe('approved');
    expect(project.visualStyle.version).toBe(styleVersion);
    expect(project.visualStyle.notes).toBe(STYLE_NOTE_SENTINEL);
    expect(project.characters[0].visualDesign.status).toBe('approved');
    expect(project.characters[0].visualDesign.version).toBe(designVersion);
    expect(project.characters[0].visualDesign.designNotes).toBe(NOTE_SENTINEL);
    expect(getReadablePortrait(project, project.characters[0], 'happy')?.cutout?.dataUrl).toBe(cutout);
    expect(getGenerationContext(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    })).toBe(context);
    expect(context).not.toContain(CONTEXT_SENTINEL); // context is version/dependency based, never notes
  });

  it('still invalidates and bumps versions for face, clothing, and rendering edits', () => {
    const start = addApprovedExpression(approvedBaseProject());
    const designVersion = start.characters[0].visualDesign.version;
    const styleVersion = start.visualStyle.version;

    const faceEdit = updateCharacterDesign(start, 'char-a', { face: '更圆润的脸型与深色眼睛' });
    expect(faceEdit.characters[0].visualDesign.status).toBe('unreviewed');
    expect(faceEdit.characters[0].visualDesign.version).toBe(designVersion + 1);
    expect(getReadablePortrait(faceEdit, faceEdit.characters[0], 'happy')).toBeNull();

    const clothingEdit = updateCharacterDesign(start, 'char-a', { clothing: '深红色斗篷' });
    expect(clothingEdit.characters[0].visualDesign.status).toBe('unreviewed');
    expect(clothingEdit.characters[0].visualDesign.version).toBe(designVersion + 1);

    const renderingEdit = updateVisualStyle(start, { rendering: '厚涂油画质感' });
    expect(renderingEdit.visualStyle.status).toBe('unreviewed');
    expect(renderingEdit.visualStyle.version).toBe(styleVersion + 1);
    expect(getReadablePortrait(renderingEdit, renderingEdit.characters[0], 'happy')).toBeNull();
  });
});
