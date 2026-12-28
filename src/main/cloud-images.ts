import { isIP } from 'node:net';
import { imageHeaderDimensions } from './image-dimensions';
import { CLOUDS, cgEnabled, cloudModel, type CloudProtocol } from '../shared/cloud-images';
import { IMAGE_MAX_FILE_SIZE_BYTES } from '../shared/constants';
import type { ImageProviderConfig } from '../shared/schema';
import { isValidDataImageUrl } from '../shared/url-utils';
import type { ImageGenerateOptions, ImageSubmissionDiagnostic } from './comfyui';
import type { ImageProvider } from './providers';

const LIMIT = IMAGE_MAX_FILE_SIZE_BYTES;
type FailureDetails = Pick<ImageSubmissionDiagnostic, 'errorCode' | 'errorParameter'>;
class CloudError extends Error {
  constructor(message: string, readonly details?: FailureDetails) { super(message); }
}

// Count streamed bytes too. Signed CDN responses often omit Content-Length.
async function readBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new CloudError('云端返回了空内容');
  let length = 0;
  const parts: Uint8Array[] = [];
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new CloudError('云端响应超过大小限制');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new CloudError('云端响应超过大小限制');
      parts.push(value);
    }
    return Buffer.concat(parts, length);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function imageData(bytes: Buffer) {
  const mime = bytes[0] === 0xff ? 'jpeg' : bytes[0] === 0x89 ? 'png' : 'webp';
  const data = 'data:image/' + mime + ';base64,' + bytes.toString('base64');
  if (!isValidDataImageUrl(data)) throw new CloudError('图片损坏、格式不支持或超过 32 MB');
  return data;
}

// Only return known Ark identifiers and local explanations. Even error.param
// and error.code may contain arbitrary text. Never forward the response body.
const arkErrors = new Map([
  ['InvalidParameter.UnsupportedParameter', '当前模型不支持该请求参数'],
  ['InvalidParameter.TaskTypeConstraint', '请求参数与任务类型不匹配'],
  ['InvalidParameter', '请求参数无效'],
  ['MissingParameter', '缺少必填参数'],
  ['InvalidImageURL.InvalidFormat', '参考图格式无效，请检查图片格式和大小'],
  ['InvalidImageURL.EmptyURL', '参考图内容为空'],
  ['OutputImageRiskDetection', '生成的图片未通过平台审核'],
  ['InputImageRiskDetection', '参考图未通过平台审核'],
  ['InputTextRiskDetection', '提示词未通过平台审核']
]);
const arkFields = new Map([
  ['image', '参考图'], ['size', '图片尺寸'], ['model', '模型'], ['prompt', '提示词'],
  ['response_format', '返回格式'], ['sequential_image_generation', '组图模式']
]);

function arkFailure(status: number, code: unknown, param: unknown, message: unknown) {
  if (typeof code !== 'string' || !arkErrors.has(code)) return failure(status, code);
  // Ark may identify the unsupported field only in the message.
  const field = typeof param === 'string' && param ? param.replace(/\[\d+\]$/, '') :
    typeof message === 'string' ? /\bparameters?\s+['"`]?([a-z_]+)\b/i.exec(message)?.[1] : undefined;
  const name = field && arkFields.get(field);
  const details = { errorCode: code, ...(name ? { errorParameter: field } : {}) };
  const reason = [status >= 400 && 'HTTP ' + status, arkErrors.get(code), name && name + ' (' + field + ')', code];
  return new CloudError(reason.filter(Boolean).join(' · '), details);
}

// Never pass raw response text, URLs, tokens or provider-echoed prompts to logs.
function failure(status: number, code: unknown) {
  const value = String(code);
  let hint = '请检查模型权限、尺寸和提示词';
  if (/unsafe|DataInspectionFailed|IPInfringement|inappropriate|sensitive|moderation|content_filter|1301/i.test(value)) hint = '内容审核未通过，请检查提示词';
  else if (status === 402 || /quota|balance|arrear|insufficient|1113/i.test(value)) hint = '请检查账户余额或配额';
  else if (status === 401 || /invalidapi|unauthorized|authentication/i.test(value)) hint = '请检查该平台的 API Key 及所属地域';
  else if (status === 403 || status === 404) hint = '请检查模型是否开通及密钥权限';
  else if (status === 429 || /rate.?limit|throttl/i.test(value)) hint = '平台限流，请稍后再试';
  else if (status >= 500) hint = '平台暂时不可用，请稍后再试';
  return new CloudError((status >= 400 ? 'HTTP ' + status + ' · ' : '') + hint);
}

export class CloudImageProvider implements ImageProvider {
  private readonly model;
  private readonly platform;
  private readonly timeout;
  private readonly key: string;
  private readonly allowCg: boolean;

  constructor(private readonly protocol: CloudProtocol, config: ImageProviderConfig,
    key: string, private readonly request: typeof fetch = globalThis.fetch) {
    this.allowCg = protocol === 'ark' && cgEnabled(config);
    this.model = cloudModel(protocol, config.cloudModel);
    this.platform = CLOUDS[protocol];
    this.timeout = config.cloudTimeoutMs ?? 180000;
    this.key = key.trim();
    if (!this.key || /[^\x21-\x7e]/.test(this.key)) throw new CloudError('请填写有效的' + this.platform.name + ' API Key');
  }

  private body(prompt: string, options: ImageGenerateOptions) {
    const model = this.model.id;
    const spec = options.promptSpec;
    const size = spec?.type === 'character' ? this.model.portrait : this.model.landscape;
    const negative = spec?.negative ? { negative_prompt: Array.from(spec.negative).slice(0, 500).join('') } : {};
    switch (this.protocol) {
      case 'dashscope':
        return {
          model, input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
          parameters: { size: size.replace('x', '*'), n: 1, prompt_extend: false, ...negative }
        };
      case 'ark':
        // Seedream 5.x accepts multiple input images for one output. The group
        // generation option is unsupported even when explicitly disabled.
        return {
          model, prompt, size, response_format: 'url',
          ...(options.references?.length ? { image: options.references.map(r => r.dataUrl) } : {})
        };
      case 'zhipu': return { model, prompt, size };
      case 'qianfan':
        return { model, prompt, size, n: 1, ...(model === 'qwen-image' ? { prompt_extend: false, ...negative } : {}) };
      case 'siliconflow': return { model, prompt, image_size: size, ...negative };
    }
  }

  private async download(link: string, signal: AbortSignal) {
    let url: URL;
    try { url = new URL(link); } catch { throw new CloudError('云端图片链接无效'); }
    if (url.protocol === 'http:' && url.hostname.endsWith('.bcebos.com')) url.protocol = 'https:';
    const host = url.hostname.replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.password || url.username || url.port || !host.includes('.') ||
        isIP(host) || host.includes(':') || /\.(local|localhost|internal|lan|home|localdomain)$/i.test(host)) {
      throw new CloudError('拒绝不安全的云端图片地址');
    }
    // Only the generation endpoint receives the API key.
    const response = await this.request(url.href, { signal, redirect: 'error', credentials: 'omit' });
    if (!response.ok) throw new CloudError('已提交生图，图片下载失败 HTTP ' + response.status + '，请先确认平台记录');
    return imageData(await readBytes(response, LIMIT));
  }

  async generate(prompt: string, signal: AbortSignal, options: ImageGenerateOptions = {}): Promise<string> {
    if (signal.aborted) throw new CloudError('请求已取消');
    const refs=options.references ?? [];
    if (!prompt.trim()) throw new CloudError('云端文生图需要非空提示词');
    if (refs.length && (!this.allowCg || options.promptSpec?.type !== 'event_cg' || refs.length > (this.model.cgReferenceLimit ?? 0)))
      throw new CloudError('当前模型或任务暂不支持参考图');
    for (const {dataUrl} of refs) {
      if (!isValidDataImageUrl(dataUrl,30*1024*1024)) throw new CloudError('参考图格式错误或超过 30 MB，未提交生图');
      const size=imageHeaderDimensions(Buffer.from(dataUrl.slice(dataUrl.indexOf(',')+1),'base64'));
      if (!size || Math.min(size.width,size.height)<=14 || size.width*size.height>36_000_000 ||
          Math.max(size.width,size.height)>16*Math.min(size.width,size.height))
        throw new CloudError('参考图尺寸或宽高比不符合方舟要求，未提交生图');
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, this.timeout);
    signal.addEventListener('abort', abort, { once: true });
    const report = (stage: ImageSubmissionDiagnostic['stage'], reason?: string, details?: FailureDetails) => {
      try {
        options.onDiagnostic?.({
          provider: this.protocol, routeId: this.protocol, modelId: this.model.id,
          positive: prompt, referenceCount: refs.length, assetId: options.assetId,
          promptType: options.promptSpec?.type, promptVersion: options.promptSpec?.version, stage, reason, ...details
        });
      } catch { /* diagnostics must never resubmit a paid request */ }
    };
    try {
      const body = this.body(prompt, options);
      report('validated');
      options.onPhase?.('submitting');
      const pending = this.request(this.platform.endpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      options.onPhase?.('running');
      const response = await pending;
      const bytes = await readBytes(response, response.ok ? Math.ceil(LIMIT * 1.4) : 65536)
        .catch(error => { if (!response.ok) throw failure(response.status, ''); throw error; });
      let result;
      try { result = JSON.parse(bytes.toString('utf8')); }
      catch { throw response.ok ? new CloudError('平台返回的生图结果无法解析') : failure(response.status, ''); }
      const first = result?.data?.[0] ?? result?.images?.[0];
      const error = result?.error ?? first?.error;
      if (!response.ok || error || first?.task_status === 'FAILED' || result?.code && result.code !== 200) {
        const code = error?.code ?? first?.task_error_code ?? result?.code;
        if (this.protocol === 'ark') throw arkFailure(response.status, code, error?.param, error?.message);
        throw failure(response.status, code);
      }
      const content = result?.output?.choices?.[0]?.message?.content;
      const link = first?.url ?? (Array.isArray(content) ? content.find(item => item?.image)?.image : undefined);
      controller.signal.throwIfAborted();
      let data: string;
      if (typeof first?.b64_json === 'string') {
        data = imageData(Buffer.from(first.b64_json, 'base64'));
      } else if (typeof link === 'string' && link) {
        options.onPhase?.('downloading');
        data = await this.download(link, controller.signal);
      } else throw new CloudError('未收到可用图片，请先核对平台生成记录');
      controller.signal.throwIfAborted();
      report('completed');
      return data;
    } catch (error) {
      const hint = signal.aborted ? '已停止接收，云端任务可能继续计费' :
        controller.signal.aborted ? '请求超时，请先核对平台记录，避免重复计费' :
        error instanceof CloudError ? error.message : '连接中断，请先核对平台记录，避免重复计费';
      const message = this.platform.name + ' · ' + hint;
      report('failed', message, error instanceof CloudError ? error.details : undefined);
      throw new CloudError(message);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  // No common non-billable model/auth check. HEAD probes the API gateway only.
  testConnection(signal: AbortSignal) {
    return CloudImageProvider.probe(this.protocol, signal, this.request);
  }

  static async probe(protocol: CloudProtocol, signal: AbortSignal, request: typeof fetch = globalThis.fetch) {
    const platform = CLOUDS[protocol];
    const start = Date.now();
    try {
      const probe = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      probe.throwIfAborted();
      const res = await request(platform.endpoint, { method: 'HEAD', redirect: 'error', signal: probe });
      if (res.status >= 500) throw failure(res.status, '');
      return Date.now() - start;
    } catch (error) {
      if (error instanceof CloudError) throw error;
      throw new CloudError(signal.aborted ? '请求已取消' : '无法连接' + platform.name + '，请检查网络');
    }
  }
}
