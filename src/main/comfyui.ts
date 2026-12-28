import { randomUUID } from 'node:crypto';
import type { ComfyUIConfig, ImageProviderProtocol } from '../shared/schema';
import type { ImageGenerationPhase } from '../shared/bridge';
import {
  analyzeWorkflowSubmission,
  applyReferenceBindings,
  buildRequestWorkflow,
  type BuildRequestWorkflowOptions,
  type ComfyBindings,
  type ComfyWorkflow,
  type DiagnosticNodeRef,
  type ReferenceMode,
  missingNodeClasses,
  modelChoiceMismatches,
  pruneWorkflowToOutput,
  resolveWorkflow,
  validateComfyConfig
} from '../shared/comfy-workflow';
import type { ImagePromptSpec } from '../shared/image-prompt';
import { COMFY_MAX_IMAGE_BYTES, COMFY_TEST_TIMEOUT_MS } from '../shared/comfy-constants';
import {
  buildEndpointUrl,
  dataUrlFromBase64,
  isValidDataImageUrl,
  normalizeBaseUrl,
  sanitizeErrorMessage
} from '../shared/url-utils';

export type ImageDiagnosticStage = 'validated' | 'queued' | 'completed' | 'failed';

/**
 * Sanitized, loggable view of the actual request. It intentionally never contains
 * API keys, endpoints, uploaded file names, data URLs or stack traces.
 */
export interface ImageSubmissionDiagnostic {
  provider: ImageProviderProtocol;
  stage: ImageDiagnosticStage;
  routeId: string;
  positive: string;
  negative?: string;
  promptType?: string;
  promptVersion?: string;
  modelId?: string;
  referenceCount?: number;
  referenceAssetIds?: string[];
  /** Internal project asset/target id only. */
  assetId?: string;
  loraNodes?: DiagnosticNodeRef[];
  controlNodes?: DiagnosticNodeRef[];
  taskId?: string;
  warnings?: string[];
  reason?: string;
  errorCode?: string;
  errorParameter?: string;
}

export interface ImageGenerateOptions {
  onPhase?: (phase: ImageGenerationPhase) => void;
  onPromptSubmission?: () => void;
  /** 仅由主进程从已确认项目资产中传入；绝不接受渲染器任意路径。 */
  references?: { dataUrl: string; assetId?: string }[];
  /** 已审核的图片提示词契约；缺省时保持旧字符串调用语义。 */
  promptSpec?: ImagePromptSpec;
  onDiagnostic?: (diagnostic: ImageSubmissionDiagnostic) => void;
  /** Internal target id used only for diagnostics; never a path/URL. */
  assetId?: string;
}

export interface ComfyUIImageProviderOptions {
  pollIntervalMs?: number;
}

interface ComfyImageRef {
  filename: string;
  subfolder: string;
  type: string;
}

const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'];

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function formatNodeErrors(nodeErrors: unknown): string {
  if (!isRecord(nodeErrors)) return 'ComfyUI 拒绝了工作流（node_errors 格式无效）';
  const details: string[] = [];
  for (const [nodeId, value] of Object.entries(nodeErrors)) {
    if (!isRecord(value)) continue;
    const className = typeof value.class_type === 'string' ? ` (${value.class_type})` : '';
    const errors = Array.isArray(value.errors) ? value.errors : [];
    for (const item of errors) {
      if (!isRecord(item)) continue;
      const message = typeof item.message === 'string' ? item.message : JSON.stringify(item).slice(0, 200);
      details.push(`节点 ${nodeId}${className}：${message}`);
      if (details.length >= 3) break;
    }
    if (details.length >= 3) break;
  }
  return details.length > 0
    ? `ComfyUI 拒绝了工作流：${details.join('；')}`
    : 'ComfyUI 拒绝了工作流（node_errors 非空）';
}

function executionFailure(entry: Record<string, unknown>): string | null {
  const status = isRecord(entry.status) ? entry.status : null;
  if (!status) return null;
  const messages = Array.isArray(status.messages) ? status.messages : [];
  for (const item of messages) {
    if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
    const type = item[0];
    const data = isRecord(item[1]) ? item[1] : {};
    if (type === 'execution_interrupted') {
      return 'ComfyUI 任务已被中断（execution_interrupted）';
    }
    if (type === 'execution_error') {
      const raw = [data.exception_message, data.error, data.exception_type]
        .find(value => typeof value === 'string' && value.trim());
      const detail = typeof raw === 'string' ? raw.slice(0, 500) : '未知执行错误';
      const memoryHint = /out\s*of\s*memory|oom|cuda.*memory|allocation.*fail/i.test(detail)
        ? '（显存或内存不足：请降低分辨率/批次，关闭其他占用显存的程序后重试）'
        : '';
      return `ComfyUI 执行失败：${detail}${memoryHint}`;
    }
  }
  if (status.status_str === 'error') return 'ComfyUI 执行失败（status_str=error）';
  return null;
}

function hasUsableImage(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.filename === 'string' && value.filename.trim().length > 0;
}

function extractTargetImage(entry: Record<string, unknown>, outputNodeId: string): ComfyImageRef | null {
  if (!isRecord(entry.outputs)) return null;
  const target = entry.outputs[outputNodeId];
  if (!isRecord(target) || !Array.isArray(target.images)) return null;
  const image = target.images.find(hasUsableImage);
  if (!image) return null;
  const filename = String(image.filename);
  const subfolder = typeof image.subfolder === 'string' ? image.subfolder : '';
  const type = typeof image.type === 'string' && image.type.trim() ? image.type : 'output';
  return { filename, subfolder, type };
}

function isFinished(entry: Record<string, unknown>): boolean {
  const status = isRecord(entry.status) ? entry.status : null;
  if (!status) return true;
  return status.completed === true || status.status_str === 'success';
}

export class ComfyUIImageProvider {
  private readonly baseUrl: string;
  private readonly config: ComfyUIConfig;
  private readonly timeoutMs: number;
  private readonly testTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly clientId: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    config: ComfyUIConfig,
    _apiKey: string,
    fetchFn: typeof fetch = globalThis.fetch,
    options: ComfyUIImageProviderOptions = {}
  ) {
    this.config = config;
    this.baseUrl = normalizeBaseUrl(config.baseUrl, '');
    this.timeoutMs = config.timeoutMs;
    this.testTimeoutMs = config.testTimeoutMs || COMFY_TEST_TIMEOUT_MS;
    this.pollIntervalMs = Math.max(5, options.pollIntervalMs ?? 750);
    this.clientId = randomUUID();
    this.fetchFn = fetchFn;
    const validation = validateComfyConfig(config);
    if (!validation.ok) throw new Error(`工作流配置无效：${validation.errors.join('；')}`);
  }

  private bindings(): ComfyBindings {
    return {
      positiveNodeId: this.config.positiveNodeId,
      positiveInput: this.config.positiveInput,
      negativeNodeId: this.config.negativeNodeId,
      negativeInput: this.config.negativeInput,
      outputNodeId: this.config.outputNodeId,
      seedBindings: this.config.seedBindings,
      imageBindings: this.config.imageBindings
    };
  }

  private referenceBindings(): { nodeId: string; input: string }[] {
    return (this.config.imageBindings ?? []).filter(
      binding => binding.nodeId.trim().length > 0 || binding.input.trim().length > 0
    );
  }

  private async validateEnvironment(workflow: ComfyWorkflow, signal: AbortSignal): Promise<void> {
    const objectInfo = await this.fetchJson(this.endpoint('/object_info'), { method: 'GET' }, signal);
    const missing = missingNodeClasses(workflow, objectInfo);
    if (missing.length > 0) throw new Error(missing.join('；'));
    const mismatches = modelChoiceMismatches(workflow, objectInfo, this.referenceBindings());
    if (mismatches.length > 0) throw new Error(mismatches.slice(0, 3).join('；'));
  }

  private async uploadReference(dataUrl: string, signal: AbortSignal): Promise<string> {
    if (!isValidDataImageUrl(dataUrl)) {
      throw new Error('参考图必须是 32MB 以内的 PNG/JPEG/WebP data URL');
    }
    const match = dataUrl.match(/^data:(image\/[a-z+]+);base64,([\s\S]+)$/i);
    if (!match) throw new Error('参考图 data URL 格式无效');
    const mime = match[1].toLowerCase();
    if (!ALLOWED_IMAGE_MIME.includes(mime)) throw new Error('参考图仅支持 PNG/JPEG/WebP');
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength > COMFY_MAX_IMAGE_BYTES) throw new Error('参考图超过 32MB 限制');
    const extension = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp';
    const filename = `inkscene-ref-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.${extension}`;
    const form = new FormData();
    form.append('image', new Blob([buffer], { type: mime }), filename);
    form.append('type', 'input');
    form.append('overwrite', 'false');

    let response: Response;
    try {
      response = await this.fetchFn(this.endpoint('/upload/image'), {
        method: 'POST',
        body: form,
        signal,
        redirect: 'error'
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      const detail = error instanceof Error ? error.message.slice(0, 200) : '网络错误';
      throw new Error(`上传参考图到 ComfyUI 失败：${detail}`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`上传参考图失败 HTTP ${response.status}：${sanitizeErrorMessage(text).slice(0, 300)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('ComfyUI /upload/image 返回了非 JSON 数据');
    }
    if (!isRecord(parsed)) throw new Error('ComfyUI /upload/image 返回格式无效');
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    const subfolder = typeof parsed.subfolder === 'string' ? parsed.subfolder.trim() : '';
    const storedType = typeof parsed.type === 'string' ? parsed.type.trim() : '';
    if (!name) throw new Error('ComfyUI /upload/image 未返回有效文件名');
    if (name.length > 255 || name.includes('/') || name.includes('\\') || /[\0\r\n]/.test(name)) {
      throw new Error('ComfyUI 返回的参考图文件名无效');
    }
    if (subfolder && (subfolder.includes('..') || subfolder.includes('\\') || /[\0\r\n]/.test(subfolder))) {
      throw new Error('ComfyUI 返回的参考图子目录无效');
    }
    if (storedType !== 'input') {
      throw new Error(`ComfyUI 参考图上传类型无效：${storedType || '空'}（预期 input）`);
    }
    return subfolder ? `${subfolder}/${name}` : name;
  }

  private endpoint(path: string): string {
    return buildEndpointUrl(this.baseUrl, path);
  }

  private viewUrl(image: ComfyImageRef): string {
    const url = new URL(this.endpoint('/view'));
    url.searchParams.set('filename', image.filename);
    url.searchParams.set('subfolder', image.subfolder);
    url.searchParams.set('type', image.type);
    return url.href;
  }

  private async fetchJson(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(url, { ...init, signal, redirect: 'error' });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      const detail = error instanceof Error ? error.message.slice(0, 300) : '网络请求失败';
      throw new Error(`无法连接 ComfyUI 服务（${this.baseUrl}）：${detail}。请确认 ComfyUI 已启动并监听该地址。`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`ComfyUI 请求失败 HTTP ${response.status}：${sanitizeErrorMessage(text).slice(0, 400)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`ComfyUI 返回了非 JSON 数据（${url}）`);
    }
  }

  private async pollForImage(
    promptId: string,
    signal: AbortSignal,
    emitPhase: (phase: ImageGenerationPhase) => void
  ): Promise<ComfyImageRef> {
    const outputNodeId = this.config.outputNodeId.trim();
    const historyPath = `/history/${encodeURIComponent(promptId)}`;

    while (!signal.aborted) {
      const history = await this.fetchJson(this.endpoint(historyPath), { method: 'GET' }, signal);
      if (isRecord(history) && isRecord(history[promptId])) {
        const entry = history[promptId];
        const failure = executionFailure(entry);
        if (failure) throw new Error(failure);
        const image = extractTargetImage(entry, outputNodeId);
        if (image) return image;
        if (isFinished(entry)) {
          throw new Error(`ComfyUI 任务已完成，但输出节点 ${outputNodeId} 未返回图像。请检查输出节点 ID 与 SaveImage 映射。`);
        }
      }

      try {
        const queue = await this.fetchJson(this.endpoint('/queue'), { method: 'GET' }, signal);
        if (isRecord(queue)) {
          const running = Array.isArray(queue.queue_running) ? queue.queue_running : [];
          const pending = Array.isArray(queue.queue_pending) ? queue.queue_pending : [];
          const isRunning = running.some(item => Array.isArray(item) && item[1] === promptId);
          const isPending = pending.some(item => Array.isArray(item) && item[1] === promptId);
          if (isRunning) emitPhase('running');
          else if (isPending) emitPhase('queued');
        }
      } catch (error) {
        if (signal.aborted) throw error;
        // /queue 是可选状态来源；失败时继续以 /history 为准。
      }

      await sleep(this.pollIntervalMs, signal);
    }
    throw abortError();
  }

  private async downloadImage(image: ComfyImageRef, signal: AbortSignal): Promise<string> {
    const url = this.viewUrl(image);
    let response: Response;
    try {
      response = await this.fetchFn(url, { method: 'GET', signal, redirect: 'error' });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new Error(`下载 ComfyUI 图像失败：${error instanceof Error ? error.message.slice(0, 200) : '网络错误'}`);
    }
    if (!response.ok) throw new Error(`下载 ComfyUI 图像失败 HTTP ${response.status}`);
    const contentType = response.headers.get('content-type');
    const mime = contentType?.split(';')[0].toLowerCase().trim() ?? '';
    if (!ALLOWED_IMAGE_MIME.includes(mime)) throw new Error('ComfyUI 返回的图像 MIME 类型无效（仅支持 PNG/JPEG/WebP）');
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > COMFY_MAX_IMAGE_BYTES) {
      throw new Error('ComfyUI 图像超过 32MB 限制');
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > COMFY_MAX_IMAGE_BYTES) throw new Error('ComfyUI 图像超过 32MB 限制');
    const dataUrl = dataUrlFromBase64(buffer.toString('base64'), mime);
    if (!isValidDataImageUrl(dataUrl)) throw new Error('ComfyUI 返回的图像数据无效或超过 32MB 限制');
    return dataUrl;
  }

  private async cleanupOwnTask(promptId: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const postCleanup = async (path: string, body: unknown): Promise<void> => {
      try {
        const response = await this.fetchFn(this.endpoint(path), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
          redirect: 'error'
        });
        await response.text().catch(() => '');
      } catch {
        // 清理是尽力而为，不能产生未处理的 Promise rejection，也不能阻塞取消。
      }
    };
    try {
      await Promise.allSettled([
        postCleanup('/queue', { delete: [promptId] }),
        postCleanup('/interrupt', { prompt_id: promptId })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private emitDiagnostic(
    options: ImageGenerateOptions,
    diagnostic: ImageSubmissionDiagnostic
  ): void {
    try {
      options.onDiagnostic?.(diagnostic);
    } catch {
      // Diagnostics are observational only; a throwing consumer must not break generation.
    }
  }

  /** Keep failure diagnostics free of endpoints, media payloads and stack traces. */
  private safeDiagnosticReason(error: unknown): string {
    let message = error instanceof Error ? error.message : '未知错误';
    message = message.replace(/data:[^\s]+/gi, '[media]');
    if (this.baseUrl) message = message.split(this.baseUrl).join('[comfyui]');
    return message.split(/\r?\n/)[0].slice(0, 240);
  }

  async generate(
    prompt: string,
    signal: AbortSignal,
    options: ImageGenerateOptions = {}
  ): Promise<string> {
    if (signal.aborted) throw new Error('请求已取消');

    const references = options.references ?? [];
    const referenceAssetIds = references.flatMap(reference => reference.assetId && /^[a-z0-9_-]{1,160}$/i.test(reference.assetId)
      ? [reference.assetId] : []);
    const promptSpec = options.promptSpec;
    const imageBindings = this.referenceBindings();
    if (references.length > 0) {
      if (imageBindings.length === 0) {
        throw new Error('当前 ComfyUI 配置没有参考图输入绑定，无法执行参考图编辑；请在设置中配置独立的参考图工作流，而不是回退到文生图。');
      }
      if (references.length !== imageBindings.length) {
        throw new Error(`参考图数量（${references.length}）与工作流输入绑定数量（${imageBindings.length}）不一致`);
      }
    } else if (this.config.preset === 'moss-edit') {
      throw new Error('参考图编辑预设必须提供一张已确认的参考图，不会静默回退到文生图。');
    }

    // Target type wins over transport shape: backgrounds/CG/UI assets must never
    // inherit an image-conditioning branch merely because the caller supplied a
    // reference, while derived character assets are explicit approved-role edits.
    const targetType = promptSpec?.type;
    const referenceMode: ReferenceMode =
      targetType === 'background' || targetType === 'event_cg' || targetType === 'ui_asset'
        ? 'none'
        : targetType === 'expression' || targetType === 'pose'
          ? 'approved-role'
          : (this.config.preset === 'moss-edit' || references.length > 0)
            ? 'approved-role'
            : 'none';
    const submissionOptions: BuildRequestWorkflowOptions = {
      referenceCount: references.length,
      referenceMode,
      workflowSource: this.config.workflowSource,
      preset: this.config.preset,
      ...(promptSpec ? { promptSpec } : {})
    };

    const workflow = buildRequestWorkflow(
      resolveWorkflow(this.config),
      this.bindings(),
      promptSpec?.positive ?? prompt,
      this.config.seedMode,
      this.config.fixedSeed,
      undefined,
      submissionOptions
    );

    const local = new AbortController();
    let timedOut = false;
    let externallyAborted = false;
    let promptId: string | null = null;
    let rejectedAfterEnqueue = false;
    let lastPhase: ImageGenerationPhase | null = null;
    let baseDiagnostic: Omit<ImageSubmissionDiagnostic, 'stage'> | null = null;
    const emitPhase = (phase: ImageGenerationPhase) => {
      if (lastPhase === phase) return;
      lastPhase = phase;
      options.onPhase?.(phase);
    };
    const onAbort = () => {
      externallyAborted = true;
      local.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      local.abort();
    }, this.timeoutMs);

    try {
      emitPhase('submitting');
      if (references.length > 0) {
        await this.validateEnvironment(workflow, local.signal);
        const uploaded: string[] = [];
        for (const reference of references) {
          uploaded.push(await this.uploadReference(reference.dataUrl, local.signal));
        }
        applyReferenceBindings(workflow, imageBindings, uploaded);
      }

      // Re-inspect the exact graph after uploads: mapped positive/negative come from
      // the final workflow, never from the caller's spec alone.
      const submission = analyzeWorkflowSubmission(workflow, this.bindings(), submissionOptions);
      if (!submission.ok) throw new Error(`工作流提交校验失败：${submission.errors.join('；')}`);
      baseDiagnostic = {
        provider: 'comfyui',
        routeId: submission.routeId,
        positive: submission.mappedPositive,
        negative: submission.mappedNegative,
        ...(promptSpec ? { promptType: promptSpec.type, promptVersion: promptSpec.version } : {}),
        ...(submission.modelId ? { modelId: submission.modelId } : {}),
        referenceCount: references.length,
        ...(referenceAssetIds.length ? { referenceAssetIds } : {}),
        ...(options.assetId ? { assetId: options.assetId } : {}),
        loraNodes: submission.loraNodes,
        controlNodes: submission.controlNodes,
        ...(submission.warnings.length > 0 ? { warnings: submission.warnings } : {})
      };
      this.emitDiagnostic(options, { ...baseDiagnostic, stage: 'validated' });

      options.onPromptSubmission?.();
      const promptResponse = await this.fetchJson(
        this.endpoint('/prompt'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: workflow, client_id: this.clientId })
        },
        local.signal
      );

      if (!isRecord(promptResponse)) throw new Error('ComfyUI /prompt 返回格式无效');
      if (typeof promptResponse.prompt_id === 'string' && promptResponse.prompt_id.trim()) {
        promptId = promptResponse.prompt_id.trim();
      }
      const nodeErrors = promptResponse.node_errors;
      const hasNodeErrors = Array.isArray(nodeErrors)
        ? nodeErrors.length > 0
        : isRecord(nodeErrors)
          ? Object.keys(nodeErrors).length > 0
          : typeof nodeErrors === 'string' && nodeErrors.trim().length > 0;
      if (hasNodeErrors) {
        rejectedAfterEnqueue = true;
        throw new Error(formatNodeErrors(nodeErrors));
      }
      if (promptResponse.error) {
        rejectedAfterEnqueue = true;
        throw new Error(`ComfyUI 拒绝了工作流：${sanitizeErrorMessage(JSON.stringify(promptResponse.error)).slice(0, 400)}`);
      }
      if (typeof promptResponse.prompt_id !== 'string' || !promptResponse.prompt_id.trim()) {
        throw new Error('ComfyUI /prompt 未返回有效 prompt_id');
      }
      promptId = promptResponse.prompt_id.trim();
      emitPhase('queued');
      if (baseDiagnostic) {
        this.emitDiagnostic(options, { ...baseDiagnostic, stage: 'queued', taskId: promptId ?? undefined });
      }

      const image = await this.pollForImage(promptId, local.signal, emitPhase);
      emitPhase('downloading');
      const dataUrl = await this.downloadImage(image, local.signal);
      if (signal.aborted || local.signal.aborted || timedOut) throw abortError();
      if (baseDiagnostic) {
        this.emitDiagnostic(options, { ...baseDiagnostic, stage: 'completed', taskId: promptId });
      }
      return dataUrl;
    } catch (error) {
      this.emitDiagnostic(options, {
        provider: 'comfyui',
        stage: 'failed',
        routeId: baseDiagnostic?.routeId ?? (this.config.workflowSource === 'imported'
          ? 'imported'
          : this.config.preset === 'moss-edit' ? 'moss-edit' : 'moss-t2i'),
        positive: baseDiagnostic?.positive ?? (promptSpec?.positive ?? prompt),
        ...(baseDiagnostic?.negative !== undefined ? { negative: baseDiagnostic.negative } : {}),
        ...(promptSpec ? { promptType: promptSpec.type, promptVersion: promptSpec.version } : {}),
        ...(baseDiagnostic?.modelId ? { modelId: baseDiagnostic.modelId } : {}),
        referenceCount: references.length,
        ...(referenceAssetIds.length ? { referenceAssetIds } : {}),
        ...(options.assetId ? { assetId: options.assetId } : {}),
        ...(promptId ? { taskId: promptId } : {}),
        ...(baseDiagnostic?.loraNodes ? { loraNodes: baseDiagnostic.loraNodes } : {}),
        ...(baseDiagnostic?.controlNodes ? { controlNodes: baseDiagnostic.controlNodes } : {}),
        ...(baseDiagnostic?.warnings ? { warnings: baseDiagnostic.warnings } : {}),
        reason: this.safeDiagnosticReason(error)
      });
      if (promptId && (timedOut || externallyAborted || signal.aborted || rejectedAfterEnqueue)) {
        await this.cleanupOwnTask(promptId);
      }
      if (timedOut) throw new Error(`ComfyUI 生成超时（${Math.round(this.timeoutMs / 1000)} 秒）`);
      if (externallyAborted || signal.aborted) throw new Error('请求已取消');
      if (error instanceof Error && error.name === 'AbortError') throw new Error('请求已取消');
      if (error instanceof Error) throw error;
      throw new Error('ComfyUI 图像生成失败');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async testConnection(signal: AbortSignal): Promise<number> {
    if (signal.aborted) throw new Error('请求已取消');
    const start = Date.now();
    const local = new AbortController();
    let timedOut = false;
    let externallyAborted = false;
    const onAbort = () => {
      externallyAborted = true;
      local.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      local.abort();
    }, this.testTimeoutMs);

    try {
      const stats = await this.fetchJson(this.endpoint('/system_stats'), { method: 'GET' }, local.signal);
      if (!isRecord(stats)) throw new Error('ComfyUI /system_stats 返回格式无效');
      const validation = validateComfyConfig(this.config);
      if (!validation.ok) throw new Error(`工作流校验失败：${validation.errors.join('；')}`);
      const workflow = pruneWorkflowToOutput(resolveWorkflow(this.config), this.config.outputNodeId.trim());
      await this.validateEnvironment(workflow, local.signal);
      return Date.now() - start;
    } catch (error) {
      if (timedOut) throw new Error(`ComfyUI 连接测试超时（${Math.round(this.testTimeoutMs / 1000)} 秒）`);
      if (externallyAborted || signal.aborted) throw new Error('请求已取消');
      if (error instanceof Error && error.name === 'AbortError') throw new Error('请求已取消');
      if (error instanceof Error) throw error;
      throw new Error('ComfyUI 连接测试失败');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
    }
  }
}
