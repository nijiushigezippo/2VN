import { describe, expect, it, vi } from 'vitest';
import { generateImageAsset } from '../../src/main/image-pipeline';
import type { PortraitMattingProcessor } from '../../src/main/portrait-matting';
import {
  AppSettingsSchema,
  MOSS_EDIT_DEFAULT_CONFIG
} from '../../src/shared/schema';
import {
  MOSS_EDIT_POSITIVE_INPUT,
  MOSS_EDIT_POSITIVE_NODE_ID,
  MOSS_POSITIVE_INPUT,
  MOSS_POSITIVE_NODE_ID
} from '../../src/shared/comfy-constants';
import { buildAssetPrompt, buildImagePrompt, updateCharacterDesign, updateVisualStyle } from '../../src/shared/visual-workflow';
import { editObjectInfo } from '../helpers/comfy-fixture';
import { approvedBaseProject, PNG_A, testCutout } from '../helpers/visual-fixture';

const NOTE_SENTINEL = 'ACTUAL_REQUEST_NOTE_SENTINEL_7B4E';
const STYLE_NOTE_SENTINEL = 'ACTUAL_REQUEST_STYLE_NOTE_SENTINEL_1C8D';
const SOURCE_SENTINEL = 'ACTUAL_REQUEST_SOURCE_SENTINEL_AA90';
const NAME_SENTINEL = 'ACTUAL_REQUEST_NAME_SENTINEL_73EF';
const CHAR_PROMPT_SENTINEL = 'ACTUAL_REQUEST_CHAR_PROMPT_SENTINEL_02B6';
const UNKNOWN_SENTINEL = 'ACTUAL_REQUEST_UNKNOWN_SENTINEL_6D41';

const PNG_BYTES = Buffer.from(PNG_A.split(',')[1], 'base64');
const PNG_REFERENCE_BYTES = Buffer.from(PNG_A.split(',')[1], 'base64');

function sentinelProject() {
  let project = approvedBaseProject();
  project = updateVisualStyle(project, { notes: STYLE_NOTE_SENTINEL });
  project = updateCharacterDesign(project, 'char-a', { designNotes: NOTE_SENTINEL });
  return {
    ...project,
    visualStyle: { ...project.visualStyle, sourceDescription: SOURCE_SENTINEL },
    characters: project.characters.map(character => ({
      ...character,
      name: NAME_SENTINEL,
      prompt: CHAR_PROMPT_SENTINEL,
      unknowns: [UNKNOWN_SENTINEL]
    }))
  };
}

function fakeMatting(): PortraitMattingProcessor {
  return {
    ensureAvailable: async () => {},
    process: async input => testCutout(input.sourceDataUrl)
  };
}

function settings(patch: Record<string, unknown> = {}) {
  return AppSettingsSchema.parse({
    schemaVersion: 1,
    imageProvider: {
      enabled: true,
      protocol: 'openai-images',
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'fixture-image',
      timeoutMs: 5000,
      comfyuiReference: MOSS_EDIT_DEFAULT_CONFIG,
      ...patch
    }
  });
}

const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json' }
});

function assertCleanPayload(payload: string) {
  for (const sentinel of [
    NOTE_SENTINEL,
    STYLE_NOTE_SENTINEL,
    SOURCE_SENTINEL,
    NAME_SENTINEL,
    CHAR_PROMPT_SENTINEL,
    UNKNOWN_SENTINEL
  ]) expect(payload).not.toContain(sentinel);
}

describe('actual image provider request payloads use the prompt whitelist', () => {
  it('sends cloud OpenAI Images exactly the shared UI preview prompt, without review notes or names', async () => {
    const project = sentinelProject();
    const target = { type: 'character' as const, id: 'char-a', kind: 'base' as const };
    const expectedPrompt = buildAssetPrompt(project, target);
    let sentPrompt = '';
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(new URL(String(input)).pathname).toBe('/v1/images/generations');
      const body = JSON.parse(String(init?.body));
      sentPrompt = body.prompt;
      return json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
    });

    const result = await generateImageAsset(project, target, settings(), 'cloud-key', {
      requestId: 'prompt-clean-cloud',
      fetchFn: fetchFn as typeof fetch,
      matting: fakeMatting()
    }, new AbortController().signal);

    expect(sentPrompt).toBe(expectedPrompt);
    expect(sentPrompt).toBe(buildImagePrompt(project, target).positive);
    expect(sentPrompt).toContain('清秀柔和的脸型，杏眼');
    expect(sentPrompt).not.toContain('不要添加原文未提及的伤疤');
    const spec = buildImagePrompt(project, target);
    expect(spec.negative).toContain('不要添加原文未提及的伤疤');
    expect(spec.negative).toContain('文字、水印');
    expect(sentPrompt).not.toContain('应避免：');
    assertCleanPayload(sentPrompt);
    expect(result.asset.dataUrl).toBe(`data:image/png;base64,${PNG_BYTES.toString('base64')}`);
    expect(result.asset.cutout?.dataUrl).toBe(testCutout(result.asset.dataUrl).dataUrl);
  });

  it('sends a local ComfyUI T2I workflow a clean positive prompt and no review metadata', async () => {
    const project = sentinelProject();
    const target = { type: 'character' as const, id: 'char-a', kind: 'base' as const };
    const expectedPrompt = buildAssetPrompt(project, target);
    let submittedGraph: Record<string, any> | null = null;
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/prompt') {
        submittedGraph = JSON.parse(String(init?.body)).prompt;
        return json({ prompt_id: 'clean-t2i' });
      }
      if (path === '/history/clean-t2i') {
        return json({
          'clean-t2i': {
            outputs: { '51': { images: [{ filename: 'clean-t2i.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (path === '/view') return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
      throw new Error(`unexpected ${path}`);
    });

    expect(submittedGraph).toBeNull();
    const result = await generateImageAsset(
      project,
      target,
      settings({
        protocol: 'comfyui',
        comfyui: { baseUrl: 'http://127.0.0.1:8188', timeoutMs: 5000 },
        comfyuiReference: MOSS_EDIT_DEFAULT_CONFIG
      }),
      '',
      { requestId: 'prompt-clean-comfy-t2i', fetchFn: fetchFn as typeof fetch, matting: fakeMatting() },
      new AbortController().signal
    );

    expect(submittedGraph![MOSS_POSITIVE_NODE_ID].inputs[MOSS_POSITIVE_INPUT]).toBe(expectedPrompt);
    assertCleanPayload(JSON.stringify(submittedGraph));
    expect(result.kind).toBe('base');
    expect(result.asset.cutout).toBeDefined();
  });

  it('sends local ComfyUI reference editing a clean prompt and uploads the approved reference bytes', async () => {
    const project = sentinelProject();
    const target = { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' } as const;
    const expectedPrompt = buildAssetPrompt(project, target);
    let promptNode = '';
    let uploadedBytes: ArrayBuffer | null = null;
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/object_info') return json(editObjectInfo());
      if (path === '/upload/image') {
        const form = init?.body as FormData;
        const file = form.get('image') as File;
        uploadedBytes = await file.arrayBuffer();
        expect(file.type).toBe('image/png');
        return json({ name: 'clean-ref.png', subfolder: '', type: 'input' });
      }
      if (path === '/prompt') {
        const graph = JSON.parse(String(init?.body)).prompt;
        promptNode = graph[MOSS_EDIT_POSITIVE_NODE_ID].inputs[MOSS_EDIT_POSITIVE_INPUT];
        assertCleanPayload(JSON.stringify(graph));
        return json({ prompt_id: 'clean-ref' });
      }
      if (path === '/history/clean-ref') {
        return json({
          'clean-ref': {
            outputs: { '9': { images: [{ filename: 'clean-ref.png', subfolder: '', type: 'output' }] } },
            status: { status_str: 'success', completed: true }
          }
        });
      }
      if (path === '/view') return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
      throw new Error(`unexpected ${path}`);
    });

    const result = await generateImageAsset(
      project,
      target,
      settings(),
      '',
      { requestId: 'prompt-clean-comfy-ref', fetchFn: fetchFn as typeof fetch, matting: fakeMatting() },
      new AbortController().signal
    );

    expect(promptNode).toBe(expectedPrompt);
    expect(promptNode).toContain('只把角色姿态调整为“坐姿”');
    assertCleanPayload(promptNode);
    expect(uploadedBytes).not.toBeNull();
    expect(Buffer.from(uploadedBytes!).equals(PNG_REFERENCE_BYTES)).toBe(true);
    expect(result.kind).toBe('pose');
    expect(result.asset.cutout).toBeDefined();
    expect(result.asset.dataUrl).toBe(`data:image/png;base64,${PNG_BYTES.toString('base64')}`);
  });
});
