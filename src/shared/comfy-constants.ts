export const COMFY_DEFAULT_BASE_URL = 'http://127.0.0.1:8188';
export const COMFY_GENERATION_TIMEOUT_MS = 15 * 60 * 1000;
export const COMFY_TEST_TIMEOUT_MS = 8000;
export const COMFY_WORKFLOW_MAX_BYTES = 5 * 1024 * 1024;
export { IMAGE_MAX_FILE_SIZE_BYTES as COMFY_MAX_IMAGE_BYTES } from './constants';
export const COMFY_MAX_SEED = 0xffffffff;

export const MOSS_POSITIVE_NODE_ID = '57';
export const MOSS_POSITIVE_INPUT = 'value';
export const MOSS_NEGATIVE_NODE_ID = '36';
export const MOSS_NEGATIVE_INPUT = 'text';
export const MOSS_ORIGINAL_OUTPUT_NODE_ID = '9';
export const MOSS_UPSCALED_OUTPUT_NODE_ID = '51';

export const MOSS_SEED_BINDINGS = [
  { nodeId: '31', input: 'seed' },
  { nodeId: '46', input: 'seed' }
] as const;

export const MOSS_UPSCALED_SAVE_NODE = '51';
export const MOSS_ORIGINAL_SAVE_NODE = '9';

// 官方原生 MOSS 图像编辑（reference edit）API 工作流的固定绑定。
export const MOSS_EDIT_POSITIVE_NODE_ID = '39';
export const MOSS_EDIT_POSITIVE_INPUT = 'prompt';
export const MOSS_EDIT_NEGATIVE_NODE_ID = '36';
export const MOSS_EDIT_NEGATIVE_INPUT = 'prompt';
export const MOSS_EDIT_OUTPUT_NODE_ID = '9';
export const MOSS_EDIT_SEED_BINDING = { nodeId: '37', input: 'seed' } as const;
export const MOSS_EDIT_IMAGE_BINDING_NODE_ID = '8';
export const MOSS_EDIT_IMAGE_BINDING_INPUT = 'image';
export const MOSS_EDIT_IMAGE_BINDINGS = [
  { nodeId: MOSS_EDIT_IMAGE_BINDING_NODE_ID, input: MOSS_EDIT_IMAGE_BINDING_INPUT }
] as const;
