import { createHash } from 'node:crypto';
import { z } from 'zod';
import { TextProviderConfigSchema, type Project, type TextProviderConfig } from '../../shared/schema';
import { validateProject } from '../../shared/project-utils';
import { prepareReadingSequence } from '../reading-preparation';
import { PIPELINE_REVISION, type EvaluationStageArtifact } from '../pipeline-stages';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const exchange = z.object({
  requestKey: sha, request: z.unknown(), status: z.number().int().min(0).max(599),
  body: z.string(), retryAfter: z.string().nullable(), error: z.enum(['abort', 'timeout', 'network']).optional(),
  elapsedMs: z.number().nonnegative()
});
export const RecordingSchema = z.object({
  schemaVersion: z.literal(1), origin: z.enum(['synthetic', 'developer-live']), sourceFingerprint: sha,
  initialFingerprint: sha, projectSchema: z.number(), promptRevision: z.string(),
  config: TextProviderConfigSchema, windows: z.array(z.tuple([z.number().int(), z.number().int()])).min(1).max(200),
  exchanges: z.array(exchange).max(1000), stages: z.array(z.unknown()).max(2000)
});
export type Recording = z.infer<typeof RecordingSchema>;
type Exchange = z.infer<typeof exchange>;

export function qualityDigest(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value instanceof Map) return stable(Object.fromEntries(value));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, stable(item)]));
  return value;
}
export function qualityFingerprint(value: unknown) { return qualityDigest(JSON.stringify(stable(value))); }

/** No transport headers, full URL, stack or exception body enter the cassette. */
export function qualityRedactor(secrets: readonly string[]) {
  const values = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  const scrub = (text: string) => values.reduce((result, secret) => result.split(secret).join('[REDACTED]'), text)
    .replace(/\bBearer\s+[A-Za-z0-9_./+=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
  const redact = (item: unknown): unknown => {
    if (typeof item === 'string') return scrub(item);
    if (Array.isArray(item)) return item.map(redact);
    if (item instanceof Map) return redact(Object.fromEntries(item));
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, value]) =>
      [key, /^(?:api[_ -]?key|(?:access[_ -]?|refresh[_ -]?)?token|authorization|password|secret|cookie|credentials)$/i.test(key)
        ? '[REDACTED]' : redact(value)]));
    return item;
  };
  return { scrub, redact };
}

function requestBody(init: RequestInit | undefined) {
  if (typeof init?.body !== 'string') throw new Error('评测只支持现有文本管线的 JSON 请求。');
  return JSON.parse(init.body) as unknown;
}

export function recordTextTransport(fetcher: typeof fetch, secrets: readonly string[], budget: number) {
  const records: Exchange[] = [];
  const { redact, scrub } = qualityRedactor(secrets);
  let budgetExceeded = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (records.length >= budget) {
      budgetExceeded = true;
      throw new Error('评测录制请求预算已用完。');
    }
    const request = redact(requestBody(init));
    const record: Exchange = { request, requestKey: qualityFingerprint(request), status: 0, body: '', retryAfter: null, elapsedMs: 0 };
    records.push(record);
    const start = performance.now();
    try {
      const response = await fetcher(input, init);
      const body = await response.clone().text();
      if (Buffer.byteLength(body) > 4 * 1024 * 1024) throw new Error('模型响应超过录制上限。');
      let safe = scrub(body);
      try { safe = JSON.stringify(redact(JSON.parse(body))); } catch { /* malformed responses are replayable too */ }
      Object.assign(record, { status: response.status, body: safe,
        retryAfter: response.headers.get('retry-after')?.replace(/[^0-9a-z,: \-]/gi, '').slice(0, 80) ?? null });
      return response;
    } catch (error) {
      record.error = error instanceof Error && error.name === 'AbortError' ? 'abort'
        : error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network';
      throw error;
    } finally { record.elapsedMs = Math.round(performance.now() - start); }
  };
  return { fetch, records, assertBudget: () => {
    if (budgetExceeded) throw new Error('评测录制请求预算已用完，未写入不完整录制。');
  } };
}

export function replayTextTransport(recording: Recording) {
  let cursor = 0;
  let mismatch: string | null = null;
  const { redact } = qualityRedactor([]);
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const next = recording.exchanges[cursor++];
    const key = qualityFingerprint(redact(requestBody(init)));
    if (!next || next.requestKey !== key) {
      mismatch ??= `第 ${cursor} 条录制请求与当前请求不匹配。请复核初始快照、模型配置和 Prompt；没有网络回退。`;
      throw new Error(mismatch);
    }
    if (next.error) throw new DOMException('录制的传输异常', next.error === 'abort' ? 'AbortError'
      : next.error === 'timeout' ? 'TimeoutError' : 'NetworkError');
    return new Response([204, 205, 304].includes(next.status) ? null : next.body, { status: next.status, headers: {
      'content-type': 'application/json', ...(next.retryAfter ? { 'retry-after': next.retryAfter } : {})
    } });
  };
  return { fetch, assertConsumed: () => {
    if (mismatch || cursor !== recording.exchanges.length) {
      throw new Error(mismatch ?? `只消费了 ${cursor}/${recording.exchanges.length} 条录制请求。`);
    }
  } };
}

export function recordingProfile(config: TextProviderConfig): TextProviderConfig {
  return { ...config, baseUrl: 'http://127.0.0.1:9/v1' };
}

function redactStageArtifact(event: EvaluationStageArtifact, redact: (item: unknown) => unknown) {
  function stripMedia(item: unknown): unknown {
    if (typeof item === 'string' && /^data:image\//i.test(item)) return { mediaFingerprint: qualityDigest(item) };
    if (Array.isArray(item)) return item.map(stripMedia);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, stripMedia(value)]));
    return item;
  }
  return stripMedia(redact(event));
}

async function runWindows(initial: Project, config: TextProviderConfig, apiKey: string,
  windows: Recording['windows'], transport: typeof fetch, observe?: (artifact: EvaluationStageArtifact) => void) {
  let working = validateProject(initial);
  for (const [start, end] of windows) {
    if (start < 0 || start >= end || end > working.novel.paragraphs.length) throw new Error('录制含无效的分析窗口。');
    const result = await prepareReadingSequence(working, start, end, config, apiKey, {
      fetchFn: transport, forceReanalysis: true, onEvaluationArtifact: observe
    });
    working = result.project;
  }
  return working;
}

export async function recordQualityAnalysis(initial: Project, config: TextProviderConfig, apiKey: string,
  windows: Recording['windows'], fetcher: typeof fetch, budget: number, origin: Recording['origin']) {
  if (!Number.isInteger(budget) || budget < 1 || budget > 1000) throw new Error('录制请求预算必须是 1–1000 的整数。');
  const { redact } = qualityRedactor([apiKey]);
  const transport = recordTextTransport(fetcher, [apiKey], budget);
  const stages: unknown[] = [];
  const stageReports: EvaluationStageArtifact[] = [];
  const project = await runWindows(initial, config, apiKey, windows, transport.fetch, event => {
    stages.push(redactStageArtifact(event, redact));
    stageReports.push({ ...event, input: null, output: null });
  });
  transport.assertBudget();
  const recording = RecordingSchema.parse({ schemaVersion: 1, origin,
    sourceFingerprint: qualityDigest(initial.novel.fullText), initialFingerprint: qualityFingerprint(initial),
    projectSchema: initial.schemaVersion, promptRevision: PIPELINE_REVISION, config: redact(recordingProfile(config)),
    windows, exchanges: transport.records, stages });
  return { recording, project, stages: stageReports };
}

export async function replayQualityAnalysis(initial: Project, input: unknown) {
  const recording = RecordingSchema.parse(input);
  if (recording.sourceFingerprint !== qualityDigest(initial.novel.fullText) ||
      recording.initialFingerprint !== qualityFingerprint(initial) || recording.projectSchema !== initial.schemaVersion) {
    throw new Error('录制的原文、初始状态或项目 Schema 不匹配。');
  }
  const transport = replayTextTransport(recording);
  const stages: EvaluationStageArtifact[] = [];
  const project = await runWindows(initial, recording.config, '', recording.windows, transport.fetch, event => stages.push(event));
  transport.assertConsumed();
  return { project, stages, recording };
}
