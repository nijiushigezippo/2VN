import mossWorkflowJson from './moss-workflow.json';
import mossEditWorkflowJson from './moss-edit-workflow.json';
import { inspectUiContamination } from './image-prompt';
import type { ImagePromptSpec } from './image-prompt';
import {
  COMFY_WORKFLOW_MAX_BYTES,
  COMFY_MAX_SEED,
  MOSS_EDIT_IMAGE_BINDING_INPUT,
  MOSS_EDIT_IMAGE_BINDING_NODE_ID,
  MOSS_EDIT_NEGATIVE_INPUT,
  MOSS_EDIT_NEGATIVE_NODE_ID,
  MOSS_EDIT_OUTPUT_NODE_ID,
  MOSS_EDIT_POSITIVE_INPUT,
  MOSS_EDIT_POSITIVE_NODE_ID,
  MOSS_EDIT_SEED_BINDING,
  MOSS_NEGATIVE_INPUT,
  MOSS_NEGATIVE_NODE_ID,
  MOSS_ORIGINAL_OUTPUT_NODE_ID,
  MOSS_POSITIVE_INPUT,
  MOSS_POSITIVE_NODE_ID,
  MOSS_SEED_BINDINGS,
  MOSS_UPSCALED_OUTPUT_NODE_ID
} from './comfy-constants';

export interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: unknown;
}

export type ComfyWorkflow = Record<string, ComfyNode>;

export interface ComfyBinding {
  nodeId: string;
  input: string;
}

export interface ComfyBindings {
  positiveNodeId: string;
  positiveInput: string;
  negativeNodeId?: string;
  negativeInput?: string;
  outputNodeId: string;
  seedBindings?: ComfyBinding[];
  /** 参考图 LoadImage 字段；参考图上传后按顺序注入。 */
  imageBindings?: ComfyBinding[];
}

export interface ComfyConfigLike extends ComfyBindings {
  workflowSource: 'builtin' | 'imported';
  workflow: unknown;
  seedBindings: ComfyBinding[];
  preset?: 'moss-t2i' | 'moss-edit';
}

export interface WorkflowValidationResult {
  ok: boolean;
  errors: string[];
}

export interface ImportedWorkflow {
  workflow: ComfyWorkflow;
  nodeCount: number;
}

export interface ComfySummary {
  source: string;
  nodeCount: number;
  positive: string;
  negative: string;
  seeds: string;
  output: string;
}

export const MOSS_BINDINGS: Required<Omit<ComfyBindings, 'seedBindings' | 'imageBindings'>> & { seedBindings: ComfyBinding[] } = {
  positiveNodeId: MOSS_POSITIVE_NODE_ID,
  positiveInput: MOSS_POSITIVE_INPUT,
  negativeNodeId: MOSS_NEGATIVE_NODE_ID,
  negativeInput: MOSS_NEGATIVE_INPUT,
  outputNodeId: MOSS_UPSCALED_OUTPUT_NODE_ID,
  seedBindings: MOSS_SEED_BINDINGS.map(item => ({ ...item }))
};

export const MOSS_EDIT_BINDINGS: Required<Omit<ComfyBindings, 'seedBindings' | 'imageBindings'>> & {
  seedBindings: ComfyBinding[];
  imageBindings: ComfyBinding[];
} = {
  positiveNodeId: MOSS_EDIT_POSITIVE_NODE_ID,
  positiveInput: MOSS_EDIT_POSITIVE_INPUT,
  negativeNodeId: MOSS_EDIT_NEGATIVE_NODE_ID,
  negativeInput: MOSS_EDIT_NEGATIVE_INPUT,
  outputNodeId: MOSS_EDIT_OUTPUT_NODE_ID,
  seedBindings: [{ nodeId: MOSS_EDIT_SEED_BINDING.nodeId, input: MOSS_EDIT_SEED_BINDING.input }],
  imageBindings: [{ nodeId: MOSS_EDIT_IMAGE_BINDING_NODE_ID, input: MOSS_EDIT_IMAGE_BINDING_INPUT }]
};

export function getBuiltinWorkflow(): ComfyWorkflow {
  return structuredClone(mossWorkflowJson as unknown as ComfyWorkflow);
}

export function getBuiltinEditWorkflow(): ComfyWorkflow {
  return structuredClone(mossEditWorkflowJson as unknown as ComfyWorkflow);
}

export function resolveWorkflow(config: Pick<ComfyConfigLike, 'workflowSource' | 'workflow' | 'preset'>): ComfyWorkflow {
  if (config.workflowSource === 'imported' && isComfyWorkflowObject(config.workflow)) {
    return config.workflow;
  }
  return config.preset === 'moss-edit' ? getBuiltinEditWorkflow() : getBuiltinWorkflow();
}

export function isComfyWorkflowObject(value: unknown): value is ComfyWorkflow {
  return workflowShapeErrors(value).length === 0;
}

export function workflowShapeErrors(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return ['工作流必须是 ComfyUI API 格式的 JSON 对象'];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return ['工作流不包含任何节点'];
  const errors: string[] = [];
  for (const [nodeId, node] of entries) {
    if (!nodeId.trim()) {
      errors.push('存在空的节点 ID');
      continue;
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      errors.push(`节点 ${nodeId} 不是有效对象`);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.class_type !== 'string' || !record.class_type.trim()) {
      errors.push(`节点 ${nodeId} 缺少 class_type`);
    }
    if (!record.inputs || typeof record.inputs !== 'object' || Array.isArray(record.inputs)) {
      errors.push(`节点 ${nodeId} 缺少 inputs 对象`);
    }
  }
  return errors;
}

function linkNodeId(value: unknown): string | null {
  if (Array.isArray(value) && value.length >= 2 && typeof value[0] === 'string' && typeof value[1] === 'number') {
    return value[0];
  }
  return null;
}

function uniqueErrors(errors: string[]): string[] {
  return Array.from(new Set(errors));
}

function bindingErrors(workflow: ComfyWorkflow, bindings: ComfyBindings): string[] {
  const errors: string[] = [];
  const positive = bindings.positiveNodeId?.trim();
  const positiveInput = bindings.positiveInput?.trim();
  if (!positive) errors.push('正向提示词节点 ID 不能为空');
  if (!positiveInput) errors.push('正向提示词输入字段不能为空');
  if (positive && positiveInput) {
    const node = workflow[positive];
    if (!node) {
      errors.push(`正向提示词节点 ${positive} 不存在`);
    } else if (!(positiveInput in node.inputs)) {
      errors.push(`正向提示词节点 ${positive} 没有输入字段 “${positiveInput}”`);
    } else if (linkNodeId(node.inputs[positiveInput]) !== null) {
      errors.push(`正向提示词字段 ${positive}.${positiveInput} 是节点连线，必须是可直接写入的文本字段`);
    } else if (typeof node.inputs[positiveInput] !== 'string') {
      errors.push(`正向提示词字段 ${positive}.${positiveInput} 必须是文本值`);
    }
  }

  const negative = bindings.negativeNodeId?.trim();
  const negativeInput = bindings.negativeInput?.trim();
  if (negative) {
    if (!negativeInput) {
      errors.push('已填写负向提示词节点 ID，但输入字段为空');
    } else {
      const node = workflow[negative];
      if (!node) {
        errors.push(`负向提示词节点 ${negative} 不存在`);
      } else if (!(negativeInput in node.inputs)) {
        errors.push(`负向提示词节点 ${negative} 没有输入字段 “${negativeInput}”`);
      } else if (linkNodeId(node.inputs[negativeInput]) !== null) {
        errors.push(`负向提示词字段 ${negative}.${negativeInput} 是节点连线，必须是可直接写入的文本字段`);
      } else if (typeof node.inputs[negativeInput] !== 'string') {
        errors.push(`负向提示词字段 ${negative}.${negativeInput} 必须是文本值`);
      }
    }
  }

  const output = bindings.outputNodeId?.trim();
  if (!output) {
    errors.push('输出节点 ID 不能为空');
  } else {
    const node = workflow[output];
    if (!node) {
      errors.push(`输出节点 ${output} 不存在`);
    } else if (!('images' in node.inputs)) {
      errors.push(`输出节点 ${output} 没有 images 输入，无法作为图像输出节点`);
    }
  }

  const seedKeys = new Set<string>();
  for (const seed of bindings.seedBindings ?? []) {
    const nodeId = seed.nodeId?.trim();
    const input = seed.input?.trim();
    if (!nodeId && !input) continue;
    if (!nodeId) {
      errors.push('种子映射的节点 ID 不能为空');
      continue;
    }
    if (!input) {
      errors.push(`种子节点 ${nodeId} 的输入字段不能为空`);
      continue;
    }
    seedKeys.add(`${nodeId}.${input}`);
    const node = workflow[nodeId];
    if (!node) {
      errors.push(`种子节点 ${nodeId} 不存在`);
    } else if (!(input in node.inputs)) {
      errors.push(`种子节点 ${nodeId} 没有输入字段 “${input}”`);
    } else if (linkNodeId(node.inputs[input]) !== null) {
      errors.push(`种子字段 ${nodeId}.${input} 是节点连线，必须是数字字段`);
    } else if (typeof node.inputs[input] !== 'number') {
      errors.push(`种子字段 ${nodeId}.${input} 必须是数字值`);
    }
  }

  const textKeys = new Set<string>();
  if (positive && positiveInput) textKeys.add(`${positive}.${positiveInput}`);
  if (negative && negativeInput) textKeys.add(`${negative}.${negativeInput}`);

  for (const binding of bindings.imageBindings ?? []) {
    const nodeId = typeof binding.nodeId === 'string' ? binding.nodeId.trim() : '';
    const input = typeof binding.input === 'string' ? binding.input.trim() : '';
    if (!nodeId) {
      errors.push('参考图绑定的节点 ID 不能为空');
      continue;
    }
    if (!input) {
      errors.push(`参考图节点 ${nodeId} 的输入字段不能为空`);
      continue;
    }
    if (textKeys.has(`${nodeId}.${input}`) || seedKeys.has(`${nodeId}.${input}`)) {
      errors.push(`参考图绑定 ${nodeId}.${input} 与提示词或种子字段冲突`);
      continue;
    }
    const node = workflow[nodeId];
    if (!node) {
      errors.push(`参考图节点 ${nodeId} 不存在`);
    } else if (node.class_type !== 'LoadImage') {
      errors.push(`参考图节点 ${nodeId} 必须是 LoadImage 节点`);
    } else if (!(input in node.inputs)) {
      errors.push(`参考图节点 ${nodeId} 没有输入字段 “${input}”`);
    } else if (linkNodeId(node.inputs[input]) !== null) {
      errors.push(`参考图字段 ${nodeId}.${input} 是节点连线，必须是可直接写入的文件名字段`);
    } else if (typeof node.inputs[input] !== 'string') {
      errors.push(`参考图字段 ${nodeId}.${input} 必须是文件名字符串`);
    }
  }

  return errors;
}

function graphErrors(workflow: ComfyWorkflow, outputNodeId: string): string[] {
  const errors: string[] = [];
  for (const [nodeId, node] of Object.entries(workflow)) {
    for (const [input, value] of Object.entries(node.inputs ?? {})) {
      const linked = linkNodeId(value);
      if (linked === null) continue;
      if (!workflow[linked]) errors.push(`节点 ${nodeId}.${input} 引用了不存在的节点 ${linked}`);
    }
  }

  // Detect dependency cycles and collect nodes reachable from the selected output.
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (nodeId: string): void => {
    const current = state.get(nodeId);
    if (current === 'done') return;
    if (current === 'visiting') {
      errors.push(`工作流依赖图存在循环，涉及节点 ${nodeId}`);
      return;
    }
    state.set(nodeId, 'visiting');
    const node = workflow[nodeId];
    if (node) {
      for (const value of Object.values(node.inputs ?? {})) {
        const linked = linkNodeId(value);
        if (linked && workflow[linked]) visit(linked);
      }
    }
    state.set(nodeId, 'done');
  };
  visit(outputNodeId);
  return errors;
}

export function reachableNodeIds(workflow: ComfyWorkflow, outputNodeId: string): Set<string> {
  const reachable = new Set<string>();
  const stack = [outputNodeId];
  while (stack.length > 0) {
    const nodeId = stack.pop()!;
    if (reachable.has(nodeId) || !workflow[nodeId]) continue;
    reachable.add(nodeId);
    for (const value of Object.values(workflow[nodeId].inputs ?? {})) {
      const linked = linkNodeId(value);
      if (linked) stack.push(linked);
    }
  }
  return reachable;
}

export interface DiagnosticNodeRef {
  nodeId: string;
  classType: string;
  /** Model/LoRA display name only; never a path, URL or uploaded media file name. */
  name?: string;
}

export type ReferenceMode = 'none' | 'approved-role';

export interface WorkflowSubmissionOptions {
  /** When present, the prompt is an image-built contract spec rather than a raw string. */
  promptSpec?: Pick<ImagePromptSpec, 'positive' | 'negative' | 'type' | 'version'>;
  /** Number of already vetted reference images the caller intends to upload. */
  referenceCount?: number;
  /** Derived from the target: base/background/CG have none; derived character assets are approved-role. */
  referenceMode?: ReferenceMode;
  workflowSource?: 'builtin' | 'imported';
  preset?: 'moss-t2i' | 'moss-edit';
}

export interface WorkflowSubmissionAnalysis {
  ok: boolean;
  errors: string[];
  warnings: string[];
  routeId: string;
  samplerId: string | null;
  cfg: number | null;
  positiveNodeId: string;
  negativeNodeId: string | null;
  /** Text that is actually wired into the sampler after the request workflow is built. */
  mappedPositive: string;
  mappedNegative: string;
  negativeWritable: boolean;
  negativeReason: string | null;
  positiveTextNodes: DiagnosticNodeRef[];
  negativeTextNodes: DiagnosticNodeRef[];
  extraTextNodes: DiagnosticNodeRef[];
  loraNodes: DiagnosticNodeRef[];
  controlNodes: DiagnosticNodeRef[];
  referenceNodes: DiagnosticNodeRef[];
  referenceCount: number | null;
  modelId: string | null;
}

const SAMPLER_CLASS = /^KSampler(?:Advanced)?$/i;
const CONTROL_CLASS =
  /(?:IPAdapter|ControlNet|ControlLora|T2IAdapter|InstantID|PuLID|FaceID|StyleModelApply|CLIPVision|FluxRedux|\bRedux\b)/i;
const LORA_CLASS = /LoraLoader/i;
const TEXT_CONDITION_CLASS = /(?:CLIPTextEncode|TextEncode|Conditioning)/i;
const TEXT_PROVIDER_CLASS = /(?:PrimitiveString|String|Text|Prompt|Conditioning)/i;
const PROMPT_INPUT_KEY = /(?:text|prompt|caption|string|^value$|^positive$|^negative$|^content$|^[a-d]$)/i;
const REFERENCE_SOURCE_CLASS = /(?:Load.*(?:Image|Mask|Video)|InputImage|ImageFrom(?:Path|URL|File))/i;

function isSamplerClass(value: string): boolean {
  return SAMPLER_CLASS.test(value);
}

function nodeIdList(ids: Iterable<string>): string[] {
  return Array.from(new Set(ids)).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return a.localeCompare(b);
  });
}

function ancestorNodeIds(workflow: ComfyWorkflow, root: string): Set<string> {
  const result = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const nodeId = stack.pop()!;
    if (result.has(nodeId) || !workflow[nodeId]) continue;
    result.add(nodeId);
    for (const value of Object.values(workflow[nodeId].inputs ?? {})) {
      const linked = linkNodeId(value);
      if (linked) stack.push(linked);
    }
  }
  return result;
}

/** Depth from the selected output; the sampler closest to the output is the one whose image is saved. */
function outputDepths(workflow: ComfyWorkflow, outputNodeId: string): Map<string, number> {
  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [{ id: outputNodeId, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (depths.has(current.id) || !workflow[current.id]) continue;
    depths.set(current.id, current.depth);
    for (const value of Object.values(workflow[current.id].inputs ?? {})) {
      const linked = linkNodeId(value);
      if (linked && !depths.has(linked)) queue.push({ id: linked, depth: current.depth + 1 });
    }
  }
  return depths;
}

function promptStrings(node: ComfyNode | undefined): string[] {
  if (!node) return [];
  return Object.entries(node.inputs).flatMap(([input, value]) =>
    PROMPT_INPUT_KEY.test(input) && typeof value === 'string' && value.trim() ? [value] : []);
}

function collectTextNodes(workflow: ComfyWorkflow, branch: Set<string>): DiagnosticNodeRef[] {
  return nodeIdList(branch)
    .filter(nodeId => {
      const node = workflow[nodeId];
      if (!node) return false;
      return TEXT_CONDITION_CLASS.test(node.class_type) || TEXT_PROVIDER_CLASS.test(node.class_type) ||
        Object.keys(node.inputs).some(input => /text|prompt|caption/i.test(input));
    })
    .map(nodeId => ({ nodeId, classType: workflow[nodeId].class_type }));
}

function readBoundText(workflow: ComfyWorkflow, nodeId: string | null, input: string | null): string {
  if (!nodeId || !input) return '';
  const value = workflow[nodeId]?.inputs?.[input];
  return typeof value === 'string' ? value : '';
}

function imageLinkInputs(node: ComfyNode): Array<{ input: string; sourceNodeId: string }> {
  const result: Array<{ input: string; sourceNodeId: string }> = [];
  for (const [input, value] of Object.entries(node.inputs ?? {})) {
    if (!/image/i.test(input) || /strength/i.test(input)) continue;
    const linked = linkNodeId(value);
    if (linked) result.push({ input, sourceNodeId: linked });
  }
  return result;
}

function modelIdentity(workflow: ComfyWorkflow, active: Set<string>): string | null {
  for (const nodeId of nodeIdList(active)) {
    const node = workflow[nodeId];
    if (!node) continue;
    const value = node.inputs?.unet_name ?? node.inputs?.ckpt_name;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function inferReferenceMode(
  options: WorkflowSubmissionOptions,
  bindings: ComfyBindings
): ReferenceMode {
  if (options.referenceMode) return options.referenceMode;
  const type = options.promptSpec?.type;
  if (type === 'background' || type === 'event_cg' || type === 'ui_asset') return 'none';
  if (type === 'expression' || type === 'pose') return 'approved-role';
  if (type === 'character') return (options.referenceCount ?? 0) > 0 ? 'approved-role' : 'none';
  return (bindings.imageBindings ?? []).length > 0 ? 'approved-role' : 'none';
}

/**
 * Independent inspection of the *actual* submitted graph.
 *
 * The positive and negative channels are resolved separately from the sampler inputs,
 * walking each branch to its own ancestors. A binding that merely exists somewhere
 * below the output (e.g. wired only into the negative channel) is therefore rejected.
 * Negative text is marked writable only when an explicit connected negative condition
 * feeds a sampler with CFG > 1. Imported layouts without that signal keep no negative
 * and receive an actionable warning instead of a silent misroute.
 */
export function analyzeWorkflowSubmission(
  workflow: ComfyWorkflow,
  bindings: ComfyBindings,
  options: WorkflowSubmissionOptions = {}
): WorkflowSubmissionAnalysis {
  const errors: string[] = [];
  const warnings: string[] = [];
  const outputNodeId = bindings.outputNodeId?.trim() ?? '';
  const positiveNodeId = bindings.positiveNodeId?.trim() ?? '';
  const positiveInput = bindings.positiveInput?.trim() ?? '';
  const negativeNodeId = bindings.negativeNodeId?.trim() || null;
  const negativeInput = bindings.negativeInput?.trim() || null;
  const referenceMode = inferReferenceMode(options, bindings);
  const routeId = options.workflowSource === 'imported'
    ? 'imported'
    : options.preset === 'moss-edit'
      ? 'moss-edit'
      : options.preset === 'moss-t2i'
        ? 'moss-t2i'
        : 'custom';

  const active = reachableNodeIds(workflow, outputNodeId);
  const depths = outputDepths(workflow, outputNodeId);
  const samplerIds = nodeIdList(active).filter(nodeId => isSamplerClass(workflow[nodeId]?.class_type ?? ''));
  const primarySampler = samplerIds.length > 0
    ? samplerIds.slice().sort((a, b) =>
        (depths.get(a) ?? Number.MAX_SAFE_INTEGER) - (depths.get(b) ?? Number.MAX_SAFE_INTEGER)
      )[0]
    : null;

  let cfg: number | null = null;
  let positiveBranch = new Set<string>();
  let negativeBranch = new Set<string>();
  const positiveSource = primarySampler
    ? linkNodeId(workflow[primarySampler]?.inputs?.positive)
    : null;
  const negativeSource = primarySampler
    ? linkNodeId(workflow[primarySampler]?.inputs?.negative)
    : null;
  if (primarySampler) {
    const sampler = workflow[primarySampler];
    const rawCfg = sampler?.inputs?.cfg;
    if (typeof rawCfg === 'number' && Number.isFinite(rawCfg)) cfg = rawCfg;
    positiveBranch = positiveSource ? ancestorNodeIds(workflow, positiveSource) : new Set<string>();
    negativeBranch = negativeSource ? ancestorNodeIds(workflow, negativeSource) : new Set<string>();
  }

  if (!primarySampler) {
    errors.push(`输出节点 ${outputNodeId || '?'} 的依赖图中没有可识别的 KSampler，无法确认提示词实际进入采样器。`);
  } else {
    if (!positiveSource) {
      errors.push(`采样器 ${primarySampler} 没有连接正向条件，正向提示词不会进入实际采样。`);
    } else if (!positiveBranch.has(positiveNodeId)) {
      if (negativeBranch.has(positiveNodeId)) {
        errors.push(`正向提示词节点 ${positiveNodeId} 实际连接在采样器 ${primarySampler} 的负向分支，正向文本不会进入正向条件。`);
      } else {
        errors.push(`正向提示词节点 ${positiveNodeId} 不在采样器 ${primarySampler} 的正向条件依赖图中，提示词不会影响结果。`);
      }
    }
    if (negativeNodeId && negativeSource && !negativeBranch.has(negativeNodeId)) {
      if (positiveBranch.has(negativeNodeId)) {
        errors.push(`负向提示词节点 ${negativeNodeId} 实际连接在采样器 ${primarySampler} 的正向分支，负向文本不会进入负向条件。`);
      } else {
        errors.push(`负向提示词节点 ${negativeNodeId} 不在采样器 ${primarySampler} 的负向条件依赖图中。`);
      }
    }
  }

  let negativeWritable = false;
  let negativeReason: string | null = null;
  if (!negativeNodeId) {
    negativeReason = '工作流未配置负向提示词绑定';
  } else if (!negativeSource) {
    negativeReason = `采样器 ${primarySampler ?? '?'} 没有连接负向条件分支`;
  } else if (!negativeBranch.has(negativeNodeId)) {
    negativeReason = `负向提示词节点 ${negativeNodeId} 不在实际负向条件分支中`;
  } else if (cfg === null) {
    negativeReason = '采样器的 CFG 未知，无法确认负向条件是否生效';
  } else if (!(cfg > 1)) {
    negativeReason = `采样器 CFG 为 ${cfg}（不大于 1），负向条件不会生效`;
  } else {
    negativeWritable = true;
  }

  if (negativeNodeId && !negativeSource && options.workflowSource === 'builtin') {
    errors.push(`内置工作流 ${primarySampler ?? '?'} 的负向条件分支未连接，无法确认负向提示词映射。`);
  }
  if (options.promptSpec) {
    if (!negativeWritable && options.promptSpec.negative.trim()) {
      warnings.push(`负向提示词未提交：${negativeReason ?? '没有可用的负向条件'}。`);
    }
    if (!negativeSource) {
      warnings.push('当前工作流没有负向条件信号，将只提交正向提示词。');
    }
  }

  const allPositiveAncestors = new Set(positiveBranch);
  for (const samplerId of samplerIds) {
    const source = linkNodeId(workflow[samplerId].inputs.positive);
    if (source) for (const nodeId of ancestorNodeIds(workflow, source)) allPositiveAncestors.add(nodeId);
  }
  const positiveTextNodes = collectTextNodes(workflow, allPositiveAncestors);
  const negativeTextNodes = collectTextNodes(workflow, negativeBranch);
  const extraTextNodes = nodeIdList([
    ...positiveTextNodes.map(item => item.nodeId),
    ...negativeTextNodes.map(item => item.nodeId)
  ]).filter(nodeId => nodeId !== positiveNodeId && nodeId !== negativeNodeId)
    .map(nodeId => ({ nodeId, classType: workflow[nodeId].class_type }));

  // Raw string prompts keep historical semantics, but constant/joined conditions are
  // always inspected: they are graph-level contamination, not user-reviewed prompt text.
  for (const nodeRef of extraTextNodes) {
    const isPositiveBranchNode = positiveTextNodes.some(item => item.nodeId === nodeRef.nodeId);
    if (!isPositiveBranchNode) continue;
    for (const text of promptStrings(workflow[nodeRef.nodeId])) {
      const ui = inspectUiContamination(text);
      if (ui.contaminated && ui.token) {
        errors.push(
          `提示词连接/常量文本节点 ${nodeRef.nodeId} (${nodeRef.classType}) 混入界面术语「${ui.token}」，`
          + '会把游戏界面画进画面；请删除该正向常量，或把界面排除写入负向。'
        );
      }
    }
  }

  const mappedPositive = readBoundText(workflow, positiveNodeId || null, positiveInput || null);
  if (options.promptSpec && options.promptSpec.type !== 'ui_asset') {
    const ui = inspectUiContamination(mappedPositive);
    if (ui.contaminated) {
      errors.push(
        `实际提交的正向提示词混入界面术语「${ui.token ?? 'UI'}」：${ui.message}`
      );
    }
  }

  const mappedNegative = negativeNodeId && negativeSource && negativeBranch.has(negativeNodeId)
    ? readBoundText(workflow, negativeNodeId, negativeInput)
    : negativeSource
      ? (promptStrings(workflow[negativeTextNodes[0]?.nodeId ?? ''])[0] ?? '')
      : '';

  const boundReferenceIds = (bindings.imageBindings ?? [])
    .map(binding => binding.nodeId?.trim())
    .filter((nodeId): nodeId is string => Boolean(nodeId));
  const referenceNodes = nodeIdList(active)
    .filter(nodeId => REFERENCE_SOURCE_CLASS.test(workflow[nodeId].class_type))
    .map(nodeId => ({ nodeId, classType: workflow[nodeId].class_type }));

  if (referenceMode === 'none') {
    if (referenceNodes.length > 0) {
      errors.push(
        `背景/事件 CG/基准图目标不允许启用未审核的图像条件；工作流中仍有活动 LoadImage 节点 `
        + `${referenceNodes.map(item => item.nodeId).join('、')}。请改用纯文生图工作流。`
      );
    }
    if (boundReferenceIds.length > 0) {
      errors.push('当前目标不允许参考图输入，但工作流仍配置了 LoadImage 参考图绑定。');
    }
  } else {
    if (options.referenceCount !== undefined && options.referenceCount !== boundReferenceIds.length) {
      errors.push(
        `参考图数量（${options.referenceCount}）与工作流输入绑定（${boundReferenceIds.length}）不一致。`
      );
    }
    const unbound = referenceNodes.filter(item => !boundReferenceIds.includes(item.nodeId));
    if (unbound.length > 0) {
      errors.push(
        `工作流存在未绑定的额外参考图节点 ${unbound.map(item => item.nodeId).join('、')}；`
        + '只允许已审核参考图进入已配置的 LoadImage 输入。'
      );
    }
    const allowed = new Set(boundReferenceIds);
    const inspectedNodes = nodeIdList(new Set([...positiveBranch, ...negativeBranch]))
      .map(nodeId => workflow[nodeId])
      .filter((node): node is ComfyNode => Boolean(node));
    for (const node of inspectedNodes) {
      for (const imageInput of imageLinkInputs(node)) {
        const roots = ancestorNodeIds(workflow, imageInput.sourceNodeId);
        if (rootIdsIntersect(roots, allowed).size === 0) {
          errors.push(
            `图像条件 ${imageInput.input} 来自未绑定/未审核的图像分支 ${imageInput.sourceNodeId}；`
            + '只允许已审核参考图路径。'
          );
        }
      }
    }
    if (options.referenceCount === 0 && options.promptSpec
      && (options.promptSpec.type === 'expression' || options.promptSpec.type === 'pose')) {
      errors.push('参考图目标缺少已审核参考图，不能回退到纯文生图。');
    }
  }

  const controlNodes: DiagnosticNodeRef[] = nodeIdList(active)
    .filter(nodeId => {
      const node = workflow[nodeId];
      if (!node) return false;
      if (CONTROL_CLASS.test(node.class_type)) return true;
      return Object.keys(node.inputs ?? {}).some(input => /control|ipadapter|instantid|pulid|faceid/i.test(input));
    })
    .map(nodeId => ({ nodeId, classType: workflow[nodeId].class_type }));
  if (controlNodes.length > 0) {
    errors.push(
      `工作流启用了未审核的 IPAdapter/ControlNet 类条件节点 `
      + `${controlNodes.map(item => `${item.nodeId}(${item.classType})`).join('、')}；`
      + '背景/CG/基准图与角色编辑只允许已审核的 LoadImage 参考图路径。'
    );
  }

  const loraNodes: DiagnosticNodeRef[] = nodeIdList(active)
    .filter(nodeId => LORA_CLASS.test(workflow[nodeId]?.class_type ?? ''))
    .map(nodeId => {
      const node = workflow[nodeId];
      const loraName = node.inputs?.lora_name;
      return {
        nodeId,
        classType: node.class_type,
        ...(typeof loraName === 'string' && loraName.trim() ? { name: loraName.trim() } : {})
      };
    });

  return {
    ok: errors.length === 0,
    errors: uniqueErrors(errors),
    warnings: uniqueErrors(warnings),
    routeId,
    samplerId: primarySampler,
    cfg,
    positiveNodeId,
    negativeNodeId,
    mappedPositive,
    mappedNegative,
    negativeWritable,
    negativeReason,
    positiveTextNodes,
    negativeTextNodes,
    extraTextNodes,
    loraNodes,
    controlNodes,
    referenceNodes,
    referenceCount: options.referenceCount ?? null,
    modelId: modelIdentity(workflow, active)
  };
}

function rootIdsIntersect(roots: Set<string>, allowed: Set<string>): Set<string> {
  const found = new Set<string>();
  for (const nodeId of allowed) {
    if (roots.has(nodeId)) found.add(nodeId);
  }
  return found;
}

export function validateWorkflowTemplate(workflow: unknown, bindings: ComfyBindings): WorkflowValidationResult {
  const shape = workflowShapeErrors(workflow);
  if (shape.length > 0) return { ok: false, errors: shape };
  const typed = workflow as ComfyWorkflow;
  const errors = [...bindingErrors(typed, bindings)];
  const outputNodeId = bindings.outputNodeId?.trim();
  if (outputNodeId && typed[outputNodeId]) {
    const reachable = reachableNodeIds(typed, outputNodeId);
    errors.push(...graphErrors(typed, outputNodeId));
    if (bindings.positiveNodeId && !reachable.has(bindings.positiveNodeId.trim())) {
      errors.push(`正向提示词节点 ${bindings.positiveNodeId} 不在输出节点 ${outputNodeId} 的依赖图中，提示词不会影响结果`);
    }
    for (const binding of bindings.imageBindings ?? []) {
      const nodeId = typeof binding.nodeId === 'string' ? binding.nodeId.trim() : '';
      if (nodeId && typed[nodeId] && !reachable.has(nodeId)) {
        errors.push(`参考图节点 ${nodeId} 不在输出节点 ${outputNodeId} 的依赖图中，上传的参考图不会影响结果`);
      }
    }
    // Resolve the actual sampler branches independently; a node merely reachable from
    // the output is not proof that it feeds the positive channel.
    const submission = analyzeWorkflowSubmission(typed, bindings);
    errors.push(...submission.errors);
  }
  const unique = uniqueErrors(errors);
  return { ok: unique.length === 0, errors: unique };
}

export function validateComfyConfig(config: ComfyConfigLike): WorkflowValidationResult {
  if (config.workflowSource === 'imported' && !isComfyWorkflowObject(config.workflow)) {
    const shape = workflowShapeErrors(config.workflow);
    return {
      ok: false,
      errors: [`已选择导入的工作流，但当前没有有效模板`, ...shape]
    };
  }
  const result = validateWorkflowTemplate(resolveWorkflow(config), config);
  if ((config.imageBindings ?? []).length > 1) {
    result.ok = false;
    result.errors.push('当前版本只支持一个参考图输入，请仅保留一个 LoadImage 图像绑定');
  }
  if (config.preset === 'moss-edit' && (config.imageBindings ?? []).length === 0) {
    result.ok = false;
    result.errors.push('参考图编辑预设必须至少配置一个 LoadImage 输入绑定');
  }
  return result;
}

export function pruneWorkflowToOutput(workflow: ComfyWorkflow, outputNodeId: string): ComfyWorkflow {
  const reachable = reachableNodeIds(workflow, outputNodeId);
  const result: ComfyWorkflow = {};
  for (const nodeId of Array.from(reachable).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return a.localeCompare(b);
  })) {
    result[nodeId] = structuredClone(workflow[nodeId]);
  }
  return result;
}

export interface BuildRequestWorkflowOptions extends WorkflowSubmissionOptions {
  /**
   * Explicit negative text from a raw-string caller. When a `promptSpec` is supplied,
   * its negative is used instead. Either way it is written only if the inspected
   * sampler has a connected negative branch and CFG > 1.
   */
  negative?: string;
}

export function buildRequestWorkflow(
  template: ComfyWorkflow,
  bindings: ComfyBindings,
  prompt: string,
  seedMode: 'random' | 'fixed' = 'random',
  fixedSeed = 0,
  randomSeed: () => number = () => Math.floor(Math.random() * (COMFY_MAX_SEED + 1)),
  options: BuildRequestWorkflowOptions = {}
): ComfyWorkflow {
  const validation = validateWorkflowTemplate(template, bindings);
  if (!validation.ok) throw new Error(`工作流配置无效：${validation.errors.join('；')}`);

  const workflow = pruneWorkflowToOutput(template, bindings.outputNodeId.trim());
  const positiveNodeId = bindings.positiveNodeId.trim();
  workflow[positiveNodeId].inputs[bindings.positiveInput.trim()] = prompt;

  const appliedSeed = seedMode === 'fixed'
    ? Math.max(0, Math.floor(fixedSeed))
    : Math.max(0, Math.floor(randomSeed()));
  for (const seed of bindings.seedBindings ?? []) {
    const nodeId = seed.nodeId?.trim();
    const input = seed.input?.trim();
    if (!nodeId || !input || !workflow[nodeId]) continue;
    workflow[nodeId].inputs[input] = appliedSeed;
  }

  // Validate the built request (not the untouched template) so the scan sees the
  // exact positive text that would be submitted.
  const analysis = analyzeWorkflowSubmission(workflow, bindings, options);
  if (!analysis.ok) throw new Error(`工作流提交校验失败：${analysis.errors.join('；')}`);

  const negativeText = options.promptSpec ? options.promptSpec.negative : options.negative;
  if (negativeText !== undefined && analysis.negativeWritable) {
    const negativeNodeId = bindings.negativeNodeId?.trim();
    const negativeInput = bindings.negativeInput?.trim();
    if (negativeNodeId && negativeInput && workflow[negativeNodeId]) {
      workflow[negativeNodeId].inputs[negativeInput] = negativeText;
    }
  }
  return workflow;
}

/**
 * 将已经上传到 ComfyUI 的参考图文件名写入 LoadImage 标量输入。
 * 图片数量必须与绑定数量一致；绝不静默忽略不匹配的输入。
 */
export function applyReferenceBindings(
  workflow: ComfyWorkflow,
  bindings: ComfyBinding[],
  referenceNames: string[]
): ComfyWorkflow {
  if (referenceNames.length !== bindings.length) {
    throw new Error(`参考图数量（${referenceNames.length}）与工作流输入绑定（${bindings.length}）不一致`);
  }
  for (let index = 0; index < bindings.length; index++) {
    const nodeId = bindings[index].nodeId?.trim();
    const input = bindings[index].input?.trim();
    if (!nodeId || !input) throw new Error('参考图绑定节点 ID 与输入字段不能为空');
    const node = workflow[nodeId];
    if (!node) throw new Error(`参考图节点 ${nodeId} 不存在`);
    if (node.class_type !== 'LoadImage') throw new Error(`参考图节点 ${nodeId} 必须是 LoadImage 节点`);
    const current = node.inputs[input];
    if (linkNodeId(current) !== null || typeof current !== 'string') {
      throw new Error(`参考图字段 ${nodeId}.${input} 必须是可直接写入的文件名字段`);
    }
    node.inputs[input] = referenceNames[index];
  }
  return workflow;
}

export function missingNodeClasses(workflow: ComfyWorkflow, objectInfo: unknown): string[] {
  if (!objectInfo || typeof objectInfo !== 'object' || Array.isArray(objectInfo)) {
    return ['ComfyUI /object_info 返回格式无效'];
  }
  const info = objectInfo as Record<string, unknown>;
  const classes = new Set(Object.values(workflow).map(node => node.class_type));
  return Array.from(classes)
    .filter(className => !info[className])
    .sort()
    .map(className => `缺少节点类 ${className}（可能未安装对应自定义节点）`);
}

export function modelChoiceMismatches(workflow: ComfyWorkflow, objectInfo: unknown, runtimeBindings: ComfyBinding[] = []): string[] {
  if (!objectInfo || typeof objectInfo !== 'object' || Array.isArray(objectInfo)) return [];
  const info = objectInfo as Record<string, any>;
  const errors: string[] = [];
  for (const [nodeId, node] of Object.entries(workflow)) {
    const classInfo = info[node.class_type];
    const required = classInfo?.input?.required;
    const optional = classInfo?.input?.optional;
    if (!required && !optional) continue;
    for (const [inputName, rawValue] of Object.entries(node.inputs ?? {})) {
      // Uploaded files are injected after validation; placeholder names are not models.
      if (runtimeBindings.some(binding => binding.nodeId === nodeId && binding.input === inputName)) continue;
      if (typeof rawValue !== 'string') continue;
      const spec = required?.[inputName] ?? optional?.[inputName];
      if (!Array.isArray(spec)) continue;
      const choices = spec[0] === 'COMBO' ? spec[1]?.options : spec[0];
      if (!Array.isArray(choices) || choices.length === 0) continue;
      if (!choices.every(choice => typeof choice === 'string')) continue;
      if (!choices.includes(rawValue)) {
        errors.push(`节点 ${nodeId} (${node.class_type}) 的 ${inputName} 值 “${rawValue}” 不在可用列表中，可能未安装对应模型/节点选项`);
      }
    }
  }
  return uniqueErrors(errors);
}

export function parseApiWorkflowText(text: string): ImportedWorkflow {
  if (typeof text !== 'string' || !text.trim()) throw new Error('工作流文件为空');
  if (text.length > COMFY_WORKFLOW_MAX_BYTES) throw new Error('工作流 JSON 超过 5MB 限制');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('工作流文件不是有效 JSON');
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const maybeCanvas = parsed as Record<string, unknown>;
    if (Array.isArray(maybeCanvas.nodes) || Array.isArray(maybeCanvas.links)) {
      throw new Error(
        '这是 ComfyUI 画布工作流（包含 nodes/links），不是 API 格式。请在 ComfyUI 中使用“工作流 → 导出（API）”（或菜单“Save (API Format)”）导出 api.json，再导入该文件。'
      );
    }
  }
  const shape = workflowShapeErrors(parsed);
  if (shape.length > 0) {
    throw new Error(`不是有效的 ComfyUI API 格式：${shape.join('；')}`);
  }
  const workflow = parsed as ComfyWorkflow;
  return { workflow, nodeCount: Object.keys(workflow).length };
}

export function prepareWorkflowForStorage(workflow: ComfyWorkflow, bindings: ComfyBindings): ComfyWorkflow {
  const stored = structuredClone(workflow);
  const positiveNodeId = bindings.positiveNodeId?.trim();
  const positiveInput = bindings.positiveInput?.trim();
  if (positiveNodeId && positiveInput && stored[positiveNodeId] && typeof stored[positiveNodeId].inputs[positiveInput] === 'string') {
    stored[positiveNodeId].inputs[positiveInput] = '';
  }
  return stored;
}

export function describeComfyConfig(config: ComfyConfigLike): ComfySummary {
  const workflow = resolveWorkflow(config);
  const nodeCount = Object.keys(workflow).length;
  const source = config.workflowSource === 'imported'
    ? '导入的 ComfyUI API 工作流'
    : config.preset === 'moss-edit'
      ? '内置原生 MOSS 参考图编辑模板'
      : '内置 MOSS 文生图模板';
  const outputLabel = config.outputNodeId === MOSS_ORIGINAL_OUTPUT_NODE_ID
    ? '原始 MOSS 输出（SaveImage 节点 9，较快）'
    : config.outputNodeId === MOSS_UPSCALED_OUTPUT_NODE_ID
      ? 'SeedVR2 放大输出（SaveImage 节点 51，较慢）'
      : `SaveImage 节点 ${config.outputNodeId}`;
  const negative = config.negativeNodeId?.trim()
    ? `${config.negativeNodeId.trim()}.${config.negativeInput?.trim() || '?'}`
    : '未配置';
  const configuredSeeds = (config.seedBindings ?? []).filter(item => item.nodeId.trim() || item.input.trim());
  return {
    source,
    nodeCount,
    positive: `${config.positiveNodeId.trim()}.${config.positiveInput.trim()}`,
    negative,
    seeds: configuredSeeds.length > 0
      ? configuredSeeds.map(item => `${item.nodeId}.${item.input}`).join('、')
      : '未配置',
    output: outputLabel
  };
}
