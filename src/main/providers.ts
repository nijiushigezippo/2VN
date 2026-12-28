import { CloudImageProvider } from './cloud-images';
import { isCloud } from '../shared/cloud-images';
import { TextProviderConfig, ImageProviderConfig, Character, Scene } from '../shared/schema';
import { normalizeBaseUrl, buildEndpointUrl, sanitizeErrorMessage, dataUrlFromBase64, isValidDataImageUrl } from '../shared/url-utils';
import { buildCharacterPrompt, buildScenePrompt } from '../shared/prompts';
import { ComfyUIImageProvider, type ImageGenerateOptions, type ImageSubmissionDiagnostic } from './comfyui';
import { IMAGE_MAX_FILE_SIZE_BYTES, TEXT_CONNECTION_TEST_TIMEOUT_MS } from '../shared/constants';

export interface TextJsonOptions {
  /** Used only for independent, rechecked director rows. Never for approvals. */
  recoverDraft?: (content:string)=>unknown;
  maxTokens?: number;
  timeoutMs?: number;
}

type TextRequestConfig = TextProviderConfig & { preferDirectJson?: boolean };
const DEEPSEEK_API_ORIGIN = 'https://api.deepseek.com';

function isArkFlash(config: TextRequestConfig) {
  const origin = new URL(config.baseUrl);
  return config.preferDirectJson === true &&
    origin.origin === 'https://ark.cn-beijing.volces.com' &&
    /^\/api\/coding(?:\/v1)?\/?$/u.test(origin.pathname) &&
    /^deepseek-v4-1-flash(?:-economy)?-261017(?:\[1M\])?$/iu.test(config.model.trim());
}

function thinkingFields(config: TextRequestConfig, automatic: boolean, anthropic = false, budget = 0) {
  const mode = config.thinkingMode ?? 'auto';
  if (mode === 'auto' && !automatic) return {};
  if (mode !== 'enabled') return { thinking: { type: 'disabled' } };
  if (anthropic && new URL(config.baseUrl).hostname === 'api.anthropic.com') {
    if (budget <= 1024) throw new Error('开启思考时请将最大输出 Token 调至 1024 以上。');
    return { thinking: { type: 'enabled', budget_tokens: Math.max(1024, Math.floor(budget / 3)) } };
  }
  return { thinking: { type: 'enabled' } };
}

export interface TextProvider {
  /** 通用 JSON 文本生成，复用现有 OpenAI/Anthropic 线格式与超时/取消语义。 */
  generateJson(system: string, user: string, signal: AbortSignal, options?: TextJsonOptions): Promise<unknown>;
  testConnection(signal: AbortSignal): Promise<number>;
}

export interface ImageProvider {
  generate(prompt: string, signal: AbortSignal, options?: ImageGenerateOptions): Promise<string>;
  testConnection(signal: AbortSignal): Promise<number>;
}

/** 模型文本内容本身不是合法 JSON；与 HTTP/provider 响应信封的解析失败严格区分。 */
export class ModelContentParseError extends Error {
  readonly modelContentParseError = true;

  constructor(message = '模型返回的文本不是合法 JSON') {
    super(message);
    this.name = 'ModelContentParseError';
  }
}

/** 文本服务的 HTTP 响应信封/协议结构无效；不属于模型输出格式问题，绝不触发模型修复。 */
export class ProviderProtocolError extends Error {
  readonly providerProtocolError = true;

  constructor(message: string) {
    super(message);
    this.name = 'ProviderProtocolError';
  }
}

export class TextRequestError extends Error {
  constructor(message: string, readonly kind: 'http' | 'output_limit' | 'timeout' | 'connection' | 'refusal',
    readonly httpStatus?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'TextRequestError';
  }
}

function retryAfter(response: Response): number | undefined {
  if (response.status !== 429 && response.status !== 503) return undefined;
  const value = response.headers.get('retry-after')?.trim();
  if (!value) return undefined;
  const delay = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) && delay > 0 ? Math.min(Math.ceil(delay), 120_000) : undefined;
}

function safeJsonParse(text: string): unknown {
  try { return JSON.parse(text); } catch (e) {
    // Try to extract JSON from code fences
    const m = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
    if (m) return JSON.parse(m[1].trim());
    // Try to find first { and last }
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first >= 0 && last > first) return JSON.parse(text.slice(first, last + 1));
    throw e;
  }
}

/** 只把模型 message/content 文本的解析错误标记为该类型；错误对象不携带原始内容。 */
function parseModelContent(text: string,recover?:TextJsonOptions['recoverDraft']): unknown {
  try {
    return safeJsonParse(text);
  } catch {
    const draft=recover?.(text);
    if(draft!==undefined) return draft;
    throw new ModelContentParseError();
  }
}

export class OpenAITextProvider implements TextProvider {
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private timeoutMs: number;
  private maxTokens: number;
  private useMaxCompletionTokens: boolean;
  private jsonMode: 'none' | 'json_object';
  private readonly isDeepSeek: boolean;
  private fetchFn: typeof fetch;

  constructor(private readonly config: TextRequestConfig, apiKey: string, fetchFn: typeof fetch = globalThis.fetch) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiKey = apiKey;
    this.model = config.model.trim();
    if(!this.model) throw new Error('请先填写文本模型名称');
    this.timeoutMs = config.timeoutMs;
    this.maxTokens = config.maxTokens;
    this.useMaxCompletionTokens = config.useMaxCompletionTokens;
    this.jsonMode = config.jsonMode;
    this.isDeepSeek = new URL(this.baseUrl).origin === DEEPSEEK_API_ORIGIN;
    this.fetchFn = fetchFn;
  }

  private async request(messages: { role: string; content: string }[], signal: AbortSignal, options: { maxTokens?: number; timeoutMs?: number } = {}): Promise<string> {
    if (signal.aborted) throw new Error('请求已取消');
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const maxTokens = options.maxTokens ?? this.maxTokens;
    const endpoint = buildEndpointUrl(this.baseUrl, '/chat/completions');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      stream: false,
      ...thinkingFields(this.config, this.isDeepSeek || isArkFlash(this.config))
    };
    if (this.useMaxCompletionTokens) body.max_completion_tokens = maxTokens;
    else body.max_tokens = maxTokens;
    if (this.jsonMode === 'json_object') body.response_format = { type: 'json_object' };

    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const abortHandler = () => controller.abort();
    signal.addEventListener('abort', abortHandler);
    try {
      const res = await this.fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error'
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new TextRequestError(`HTTP ${res.status}: ${sanitizeErrorMessage(text,[this.apiKey]).slice(0, 500)}`, 'http', res.status, retryAfter(res));
      }
      let data: any;
      try {
        data = await res.json();
      } catch {
        if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
        throw new ProviderProtocolError('文本服务响应格式无效（HTTP 响应体不是合法 JSON）');
      }
      if(controller.signal.aborted) throw new DOMException('Aborted','AbortError');
      const choice = data?.choices?.[0];
      if (!choice) throw new ProviderProtocolError('文本服务响应异常：响应中无 choices');
      if (choice.finish_reason === 'content_filter') throw new TextRequestError('内容被过滤（content_filter）', 'refusal');
      if (choice.finish_reason === 'length') throw new TextRequestError(`输出因长度被截断（请求上限 ${maxTokens} Token）。`, 'output_limit');
      if (choice.message?.refusal) throw new TextRequestError('模型拒绝处理此请求。', 'refusal');
      const raw=choice.message?.content;
      const content=typeof raw==='string'?raw:Array.isArray(raw)?raw.filter((b:any)=>b.type==='text'&&typeof b.text==='string').map((b:any)=>b.text).join(''):'';
      if(!content.trim()) throw new ProviderProtocolError('文本服务响应异常：响应内容为空');
      return content;
    } catch (e) {
      if (timedOut) throw new TextRequestError(`文本模型请求超时（等待上限 ${timeoutMs / 1000} 秒）。请在设置中延长等待时间，或缩小本次分析范围。`, 'timeout');
      if (signal.aborted) throw new Error('请求已取消');
      if (e instanceof Error && e.name === 'AbortError') throw new TextRequestError('文本模型连接意外中断，请重试。', 'connection');
      if (e instanceof TypeError) throw new TextRequestError('无法连接文本模型服务。', 'connection');
      if (e instanceof Error) throw e;
      throw new TextRequestError('网络请求失败。', 'connection');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abortHandler);
    }
  }

  async generateJson(system: string, user: string, signal: AbortSignal, options: TextJsonOptions = {}): Promise<unknown> {
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ];
    const content = await this.request(messages, signal, options);
    const parsed = parseModelContent(content,options.recoverDraft);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ModelContentParseError('模型响应不是有效 JSON 对象');
    }
    return parsed;
  }

  async testConnection(signal: AbortSignal): Promise<number> {
    const start = Date.now();
    const messages = [{ role: 'user', content: '请仅返回 JSON 对象 {"ok":true}。' }];
    await this.request(messages, signal, { maxTokens: 64, timeoutMs: Math.min(this.timeoutMs, TEXT_CONNECTION_TEST_TIMEOUT_MS) });
    return Date.now() - start;
  }
}

export class AnthropicTextProvider implements TextProvider {
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private timeoutMs: number;
  private maxTokens: number;
  private readonly directJson: boolean;
  private readonly isDeepSeek: boolean;
  private anthropicVersion: string;
  private fetchFn: typeof fetch;

  constructor(private readonly config: TextRequestConfig, apiKey: string, fetchFn: typeof fetch = globalThis.fetch) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiKey = apiKey;
    this.model = config.model.trim();
    if(!this.model) throw new Error('请先填写文本模型名称');
    this.timeoutMs = config.timeoutMs;
    this.maxTokens = config.maxTokens;
    const origin = new URL(this.baseUrl);
    this.isDeepSeek = origin.origin === DEEPSEEK_API_ORIGIN;
    this.directJson = isArkFlash(config);
    this.anthropicVersion = config.anthropicVersion;
    this.fetchFn = fetchFn;
  }

  private async request(system: string, messages: { role: string; content: string }[], signal: AbortSignal, options: { maxTokens?: number; timeoutMs?: number } = {}): Promise<string> {
    if (signal.aborted) throw new Error('请求已取消');
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const maxTokens = options.maxTokens ?? this.maxTokens;
    const endpoint = buildEndpointUrl(this.baseUrl, '/messages');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': this.anthropicVersion
    };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    const body = {
      model: this.model,
      max_tokens: maxTokens,
      stream: false,
      ...(system ? thinkingFields(this.config, this.isDeepSeek || this.directJson, true, maxTokens)
        : thinkingFields({ ...this.config, thinkingMode: 'auto' }, this.isDeepSeek)),
      system,
      messages: messages.map(m => ({ role: m.role === 'system' ? 'user' : m.role, content: m.content }))
    };
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const abortHandler = () => controller.abort();
    signal.addEventListener('abort', abortHandler);
    try {
      const res = await this.fetchFn(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect:'error'
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new TextRequestError(`HTTP ${res.status}: ${sanitizeErrorMessage(text,[this.apiKey]).slice(0, 500)}`, 'http', res.status, retryAfter(res));
      }
      let data: any;
      try {
        data = await res.json();
      } catch {
        if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
        throw new ProviderProtocolError('文本服务响应格式无效（HTTP 响应体不是合法 JSON）');
      }
      if(controller.signal.aborted) throw new DOMException('Aborted','AbortError');
      if (data?.stop_reason === 'max_tokens') throw new TextRequestError(`输出因长度被截断（请求上限 ${maxTokens} Token）。`, 'output_limit');
      const content = data?.content;
      if (!Array.isArray(content)) throw new ProviderProtocolError('文本服务响应异常：响应 content 不是数组');
      if (data.stop_reason === 'refusal') throw new TextRequestError('模型拒绝处理此请求。', 'refusal');
      const text=content.filter((b:any)=>b.type==='text'&&typeof b.text==='string').map((b:any)=>b.text).join('');
      if(!text.trim()) throw new ProviderProtocolError('文本服务响应异常：响应中无文本内容');
      return text;
    } catch (e) {
      if (timedOut) throw new TextRequestError(`文本模型请求超时（等待上限 ${timeoutMs / 1000} 秒）。请在设置中延长等待时间，或缩小本次分析范围。`, 'timeout');
      if (signal.aborted) throw new Error('请求已取消');
      if (e instanceof Error && e.name === 'AbortError') throw new TextRequestError('文本模型连接意外中断，请重试。', 'connection');
      if (e instanceof TypeError) throw new TextRequestError('无法连接文本模型服务。', 'connection');
      if (e instanceof Error) throw e;
      throw new TextRequestError('网络请求失败。', 'connection');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abortHandler);
    }
  }

  async generateJson(system: string, user: string, signal: AbortSignal, options: TextJsonOptions = {}): Promise<unknown> {
    const content = await this.request(system, [{ role: 'user', content: user }], signal, options);
    const parsed = parseModelContent(content,options.recoverDraft);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ModelContentParseError('模型响应不是有效 JSON 对象');
    }
    return parsed;
  }

  async testConnection(signal: AbortSignal): Promise<number> {
    const start = Date.now();
    await this.request('', [{ role: 'user', content: 'ping' }], signal, { maxTokens: 64, timeoutMs: Math.min(this.timeoutMs, TEXT_CONNECTION_TEST_TIMEOUT_MS) });
    return Date.now() - start;
  }
}

function emitImageDiagnostic(
  options: ImageGenerateOptions,
  diagnostic: ImageSubmissionDiagnostic
): void {
  try {
    options.onDiagnostic?.(diagnostic);
  } catch {
    // Diagnostics must never break the actual image request.
  }
}

function safeImageDiagnosticReason(error: unknown, endpoint: string): string {
  let message = error instanceof Error ? error.message : '图像生成失败';
  message = message.replace(/data:[^\s]+/gi, '[media]').split(/\r?\n/)[0];
  if (endpoint) message = message.split(endpoint).join('[images]');
  return message.slice(0, 180);
}

export class OpenAIImageProvider implements ImageProvider {
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private size: string;
  private timeoutMs: number;
  private omitResponseFormat: boolean;
  private useUrlResponse: boolean;
  private fetchFn: typeof fetch;

  constructor(config: ImageProviderConfig, apiKey: string, fetchFn: typeof fetch = globalThis.fetch) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiKey = apiKey;
    this.model = config.model.trim();
    if(!this.model) throw new Error('请先填写图像模型名称');
    this.size = config.size;
    this.timeoutMs = config.timeoutMs;
    this.omitResponseFormat = config.omitResponseFormat;
    this.useUrlResponse = config.useUrlResponse;
    this.fetchFn = fetchFn;
  }

  async generate(prompt: string, signal: AbortSignal, options: ImageGenerateOptions = {}): Promise<string> {
    if (signal.aborted) throw new Error('请求已取消');
    const endpoint = buildEndpointUrl(this.baseUrl, '/images/generations');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
    const body: Record<string, unknown> = {
      model: this.model,
      prompt,
      n: 1,
      size: this.size
    };
    if (!this.omitResponseFormat) {
      body.response_format = this.useUrlResponse ? 'url' : 'b64_json';
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const abortHandler = () => controller.abort();
    signal.addEventListener('abort', abortHandler);
    const baseDiagnostic = {
      provider: 'openai-images' as const,
      routeId: 'openai-images',
      positive: prompt,
      negative: '',
      modelId: this.model,
      referenceCount: 0,
      ...(options.promptSpec ? {
        promptType: options.promptSpec.type,
        promptVersion: options.promptSpec.version
      } : {}),
      ...(options.assetId ? { assetId: options.assetId } : {})
    };
    try {
      options.onPhase?.('submitting');
      emitImageDiagnostic(options, { ...baseDiagnostic, stage: 'validated' });
      const res = await this.fetchFn(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect:'error'
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${sanitizeErrorMessage(text,[this.apiKey]).slice(0, 500)}`);
      }
      const data: any = await res.json();
      if(signal.aborted) throw new DOMException('Aborted','AbortError');
      const img = data.data?.[0];
      if (!img) throw new Error('响应中无图像数据');
      let dataUrl: string;
      if (img.b64_json) {
        dataUrl = dataUrlFromBase64(img.b64_json, 'image/png');
      } else if (typeof img.url==='string') {
        const download=new URL(img.url);
        if(download.username||download.password||!['http:','https:'].includes(download.protocol)) throw new Error('返回的图像 URL 无效');
        if(download.protocol==='http:'&&download.origin!==new URL(this.baseUrl).origin) throw new Error('远程图像必须通过 HTTPS 下载');
        options.onPhase?.('downloading');
        const imgRes = await this.fetchFn(download.href, { signal: controller.signal, redirect:'error' });
        if (!imgRes.ok) throw new Error(`图像下载失败: HTTP ${imgRes.status}`);
        const ct = imgRes.headers.get('content-type');
        if (!ct || !['image/png','image/jpeg','image/webp'].includes(ct.split(';')[0].toLowerCase().trim())) throw new Error('图像 MIME 类型无效');
        if(Number(imgRes.headers.get('content-length'))>IMAGE_MAX_FILE_SIZE_BYTES) throw new Error('图像超过 32MB 限制');
        const buffer = await imgRes.arrayBuffer();
        if(buffer.byteLength>IMAGE_MAX_FILE_SIZE_BYTES) throw new Error('图像超过 32MB 限制');
        const uint8 = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < uint8.length; i++) binary += String.fromCharCode(uint8[i]);
        const b64 = btoa(binary);
        const mime = ct.split(';')[0].trim();
        dataUrl = dataUrlFromBase64(b64, mime);
      } else {
        throw new Error('响应中无 b64_json 或 url');
      }
      if (!isValidDataImageUrl(dataUrl)) throw new Error('生成的图像数据无效');
      emitImageDiagnostic(options, { ...baseDiagnostic, stage: 'completed' });
      return dataUrl;
    } catch (e) {
      emitImageDiagnostic(options, {
        ...baseDiagnostic,
        stage: 'failed',
        reason: safeImageDiagnosticReason(e, this.baseUrl)
      });
      if (e instanceof Error && e.name === 'AbortError') throw new Error('请求已取消');
      if (e instanceof Error) throw e;
      throw new Error('图像生成失败');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abortHandler);
    }
  }

  async testConnection(signal: AbortSignal): Promise<number> {
    if (signal.aborted) throw new Error('请求已取消');
    const start = Date.now();
    const endpoint = buildEndpointUrl(this.baseUrl, '/models');
    const headers: Record<string, string> = {};
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 10000));
    const abortHandler = () => controller.abort();
    signal.addEventListener('abort', abortHandler);
    try {
      const res = await this.fetchFn(endpoint, { method: 'GET', headers, signal: controller.signal, redirect: 'error' });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${sanitizeErrorMessage(text, [this.apiKey]).slice(0, 300)}`);
      }
      await res.json().catch(() => null);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      return Date.now() - start;
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw new Error('请求已取消');
      if (e instanceof Error) throw e;
      throw new Error('连接测试失败');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abortHandler);
    }
  }
}

export function createTextProvider(config: TextRequestConfig, apiKey: string, fetchFn?: typeof fetch): TextProvider {
  if (config.protocol === 'openai-chat') return new OpenAITextProvider(config, apiKey, fetchFn);
  if (config.protocol === 'anthropic-messages') return new AnthropicTextProvider(config, apiKey, fetchFn);
  throw new Error(`未知文本协议: ${config.protocol}`);
}

export function createImageProvider(config: ImageProviderConfig, apiKey: string, fetchFn?: typeof fetch): ImageProvider {
  if (isCloud(config.protocol)) return new CloudImageProvider(config.protocol, config, apiKey, fetchFn);
  if (config.protocol === 'openai-images') return new OpenAIImageProvider(config, apiKey, fetchFn);
  if (config.protocol === 'comfyui') return new ComfyUIImageProvider(config.comfyui, apiKey, fetchFn);
  throw new Error(`未知图像协议: ${config.protocol}`);
}

export function getCharacterPrompt(character: Character): string {
  return buildCharacterPrompt(character);
}

export function getScenePrompt(scene: Scene): string {
  return buildScenePrompt(scene);
}

export type { ImageGenerateOptions, ImageSubmissionDiagnostic };
