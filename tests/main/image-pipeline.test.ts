import { describe, expect, it, vi } from 'vitest';
import { generateImageAsset } from '../../src/main/image-pipeline';
import { AppSettingsSchema, MOSS_EDIT_DEFAULT_CONFIG } from '../../src/shared/schema';
import {
  addApprovedExpression,
  approvedBaseProject,
  approvedScene,
  withCharacter,
  baseProject,
  testCutout
} from '../helpers/visual-fixture';
import { editObjectInfo } from '../helpers/comfy-fixture';
import type { PortraitMattingProcessor } from '../../src/main/portrait-matting';
import { IMAGE_PROMPT_TEMPLATE_VERSION } from '../../src/shared/image-prompt';
import { buildImagePrompt } from '../../src/shared/visual-workflow';

/** Production matting contract is always exercised; only the CPU model is faked. */
function fakeMatting(): PortraitMattingProcessor {
  return {
    ensureAvailable: async () => {},
    process: async input => testCutout(input.sourceDataUrl)
  };
}

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json' }
});

function settings(patch: Record<string, unknown> = {}) {
  return AppSettingsSchema.parse({
    schemaVersion: 1,
    imageProvider: {
      enabled: true,
      protocol: 'openai-images',
      baseUrl: 'https://images.example.com/v1',
      model: 'fixture-image',
      timeoutMs: 5000,
      comfyuiReference: MOSS_EDIT_DEFAULT_CONFIG,
      ...patch
    }
  });
}

describe('image pipeline provider routing', () => {
  it('generates a base portrait through the configured cloud T2I provider', async () => {
    const project = approvedBaseProject();
    const calls: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname === '/v1/images/generations') return json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
      throw new Error(`unexpected ${url.pathname}`);
    });

    const diagnostics: any[] = [];
    const result = await generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'base' },
      settings(),
      'cloud-key',
      {
        requestId: 'req-base',
        fetchFn: fetchFn as typeof fetch,
        matting: fakeMatting(),
        onDiagnostic: diagnostic => diagnostics.push(diagnostic)
      },
      new AbortController().signal
    );
    expect(calls).toEqual(['/v1/images/generations']);
    expect(result.kind).toBe('base');
    expect(result.asset.meta?.promptTemplateVersion).toBe(IMAGE_PROMPT_TEMPLATE_VERSION);
    expect(diagnostics.find(item => item.stage === 'validated')).toMatchObject({
      provider: 'openai-images',
      routeId: 'openai-images',
      promptType: 'character',
      promptVersion: IMAGE_PROMPT_TEMPLATE_VERSION,
      assetId: 'char-a',
      referenceCount: 0
    });
    expect(JSON.stringify(diagnostics)).not.toContain('cloud-key');
    expect(JSON.stringify(diagnostics)).not.toContain('images.example.com');
    expect(result.asset.meta?.status).toBe('unreviewed');
    expect(result.asset.meta?.styleVersion).toBe(project.visualStyle.version);
    expect(result.asset.meta?.designVersion).toBe(project.characters[0].visualDesign.version);
    expect(result.contextToken).toMatch(/^ctx1:/);
    expect(result.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('blocks explicit and legacy expression requests before contacting the provider or preparing matting', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const matting = { ensureAvailable: vi.fn(), process: vi.fn() };
    const implicit = { type: 'character', id: 'char-a', expression: 'sad' } as const;
    const explicit = { ...implicit, kind: 'expression' } as const;
    for (const target of [implicit, explicit]) {
      await expect(generateImageAsset(approvedBaseProject(), target, settings(), '',
        { requestId: 'req-paused-expression', fetchFn, matting }, new AbortController().signal))
        .rejects.toThrow(/角色表情生成已暂停/);
    }
    expect(fetchFn).not.toHaveBeenCalled();
    expect(matting.ensureAvailable).not.toHaveBeenCalled();
  });

  it('routes derived poses through the separate reference-edit config even when T2I is OpenAI', async () => {
    const project = approvedBaseProject();
    const target = { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' } as const;
    const calls: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname === '/object_info') return json(editObjectInfo());
      if (url.pathname === '/upload/image') return json({ name: 'pipeline-ref.png', subfolder: '', type: 'input' });
      if (url.pathname === '/prompt') return json({ prompt_id: 'pipeline-job' });
      if (url.pathname === '/history/pipeline-job') {
        return json({
          'pipeline-job': {
            outputs: { '9': { images: [{ filename: 'pipeline.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (url.pathname === '/view') {
        return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
      }
      throw new Error(`unexpected ${url.pathname}`);
    });

    const diagnostics: any[] = [];
    const result = await generateImageAsset(
      project,
      target,
      settings(),
      'cloud-key-must-not-be-used-for-comfy',
      {
        requestId: 'req-pose',
        fetchFn: fetchFn as typeof fetch,
        matting: fakeMatting(),
        onDiagnostic: diagnostic => diagnostics.push(diagnostic)
      },
      new AbortController().signal
    );
    expect(calls).not.toContain('/v1/images/generations');
    expect(calls.slice(0, 2)).toEqual(['/object_info', '/upload/image']);
    expect(result.kind).toBe('pose');
    expect(result.pose).toBe('sitting');
    expect(result.asset.meta?.baseId).toBe(project.characters[0].basePortrait?.meta?.id);
    expect(result.asset.meta?.referenceId).toBe(project.characters[0].basePortrait?.meta?.id);
    expect(result.asset.meta?.status).toBe('unreviewed');
    expect(result.asset.meta?.promptTemplateVersion).toBe(IMAGE_PROMPT_TEMPLATE_VERSION);
    const expectedSpec = buildImagePrompt(project, target);
    const validated = diagnostics.find(item => item.stage === 'validated');
    expect(validated.positive).toBe(expectedSpec.positive);
    expect(validated.negative).toBe(expectedSpec.negative);
    expect(validated.promptType).toBe('pose');
    expect(validated.routeId).toBe('moss-edit');
    expect(validated.referenceCount).toBe(1);
    expect(validated.assetId).toBe('char-a');
  });

  it('fails actionably for an unapproved style before making any provider call', async () => {
    const fetchFn = vi.fn();
    const project = withCharacter(baseProject());
    await expect(generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'base' },
      settings(),
      'key',
      { requestId: 'req-blocked', fetchFn: fetchFn as typeof fetch, matting: fakeMatting() },
      new AbortController().signal
    )).rejects.toThrow(/全书风格/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('checks matting availability before any provider call and never retries a failed matte', async () => {
    const project = approvedBaseProject();
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname === '/v1/images/generations') {
        return json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
      }
      throw new Error('unexpected');
    });
    const unavailable = {
      ensureAvailable: async () => { throw new Error('模型尚未准备'); },
      process: async () => testCutout(PNG_A)
    };
    await expect(generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'base' },
      settings(),
      'key',
      { requestId: 'req-no-matting', fetchFn: fetchFn as typeof fetch, matting: unavailable },
      new AbortController().signal
    )).rejects.toThrow(/模型尚未准备/);
    expect(fetchFn).not.toHaveBeenCalled();

    const failing = {
      ensureAvailable: async () => {},
      process: async () => { throw new Error('抠像失败'); }
    };
    await expect(generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'base' },
      settings(),
      'key',
      { requestId: 'req-fail-matte', fetchFn: fetchFn as typeof fetch, matting: failing },
      new AbortController().signal
    )).rejects.toThrow(/抠像失败/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('passes the approved base geometry to pose matting and never mats scenes', async () => {
    const project = approvedBaseProject();
    const seen: Array<{ sourceDataUrl: string; guideGeometry?: unknown }> = [];
    const matting = {
      ensureAvailable: async () => {},
      process: async (input: { sourceDataUrl: string; guideGeometry?: unknown }) => {
        seen.push(input);
        return testCutout(input.sourceDataUrl);
      }
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/object_info') return json(editObjectInfo());
      if (url.pathname === '/upload/image') return json({ name: 'pipeline-ref.png', subfolder: '', type: 'input' });
      if (url.pathname === '/prompt') return json({ prompt_id: 'pipeline-job-2' });
      if (url.pathname === '/history/pipeline-job-2') {
        return json({
          'pipeline-job-2': {
            outputs: { '9': { images: [{ filename: 'pipeline.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (url.pathname === '/view') return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
      throw new Error(`unexpected ${url.pathname}`);
    });
    const result = await generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' },
      settings(),
      'key',
      { requestId: 'req-guide', fetchFn: fetchFn as typeof fetch, matting },
      new AbortController().signal
    );
    expect(result.asset.cutout).toBeDefined();
    expect(seen).toHaveLength(1);
    expect(seen[0].guideGeometry).toEqual(project.characters[0].basePortrait?.cutout?.geometry);

    seen.length = 0;
    const sceneProject = approvedScene(approvedBaseProject());
    const sceneFetch = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const sceneResult = await generateImageAsset(
      sceneProject,
      { type: 'scene', id: sceneProject.scenes[0].id },
      settings(),
      'key',
      { requestId: 'req-scene', fetchFn: sceneFetch as typeof fetch, matting },
      new AbortController().signal
    );
    expect(sceneResult.asset.cutout).toBeUndefined();
    expect(seen).toHaveLength(0);
    expect(sceneFetch).toHaveBeenCalledTimes(1);
  });

  it('never falls back to T2I when the reference edit config has no image binding', async () => {
    const project = addApprovedExpression(approvedBaseProject());
    const fetchFn = vi.fn();
    await expect(generateImageAsset(
      project,
      { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' },
      settings({ comfyuiReference: { ...MOSS_EDIT_DEFAULT_CONFIG, imageBindings: [] } }),
      'cloud-key',
      { requestId: 'req-no-binding', fetchFn: fetchFn as typeof fetch, matting: fakeMatting() },
      new AbortController().signal
    )).rejects.toThrow(/参考图编辑预设/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
