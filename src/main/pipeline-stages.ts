import { createHash } from 'node:crypto';
import type { PipelineStage, StageReport } from '../shared/layered-protocol';
import type { Project, TextProviderConfig } from '../shared/schema';
import { measureTextRequests } from './pipeline-metrics';
import { ModelContentParseError, ProviderProtocolError, TextRequestError } from './providers';

export const PIPELINE_REVISION = '0.31.0/26';
const cache = new Map<string, unknown>();
const fetchIds = new WeakMap<typeof fetch, number>();
let nextFetchId = 0;

export function pipelineFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export class StageFormatError extends Error {}

type StageResult<T> = { value: T; cache?: boolean } & Pick<StageReport, 'accepted' | 'rejected' | 'reason' | 'inputCovered' |
  'locationRejections' | 'sceneProblems' |
  'failure' | 'httpStatus' | 'retryAfterMs'>;

export interface EvaluationStageArtifact {
  window: [number, number];
  report: StageReport;
  cacheReason: 'hit' | 'forced' | 'dependencies-changed' | 'not-cached';
  input: unknown;
  output: unknown;
}

export function failureDetails(error: unknown): Pick<StageReport, 'failure' | 'httpStatus' | 'reason' | 'retryAfterMs'> {
  if (error instanceof TextRequestError) {
    if (error.kind !== 'http') return { failure: error.kind, reason: error.message };
    const status = error.httpStatus;
    const guidance: Record<number, string> = {
      400: '请求参数未被服务接受，请检查模型和输出长度。',
      401: '请检查 API 密钥。',
      403: '请检查模型访问权限和套餐。',
      404: '请检查模型名称和服务地址。',
      413: '请求过大，请缩小分析范围。',
      422: '请求参数未通过服务校验。',
      429: '服务限流或额度不足。'
    };
    // Keep the status, never persist the provider's raw error body in a project.
    return { failure: 'http', httpStatus: status, retryAfterMs: error.retryAfterMs,
      reason: `文本模型返回 HTTP ${status}。${guidance[status ?? 0] ?? ''}` };
  }
  if (error instanceof StageFormatError || error instanceof ModelContentParseError) {
    return { failure: 'format', reason: error.message.slice(0, 300) };
  }
  if (error instanceof ProviderProtocolError) return { failure: 'protocol', reason: error.message };
  return { failure: 'validation', reason: '阶段校验失败，可重新准备此窗口。' };
}

export function pipelineStages(project: Project, config: TextProviderConfig, key: string, start: number, end: number,
  signal: AbortSignal, fetchFn: typeof fetch | undefined, notify?: (report: StageReport) => void,
  stopOnProviderRejection = false, forceReanalysis = false,
  onEvaluationArtifact?: (event: EvaluationStageArtifact) => void) {
  const source = pipelineFingerprint(project.novel.fullText);
  if (fetchFn && !fetchIds.has(fetchFn)) fetchIds.set(fetchFn, ++nextFetchId);
  const namespace = [project.id, project.schemaVersion, source, config, PIPELINE_REVISION,
    pipelineFingerprint(key), fetchFn && fetchIds.get(fetchFn)];
  const reports: StageReport[] = [];
  let providerBlocked = false;
  const past = project.storyState?.windows.find(window => window.start === start && window.end === end);
  return {
    source, reports,
    skip(stage: PipelineStage, reason: string, cached = false) {
      const report: StageReport = { stage, status: cached ? 'completed' : 'degraded', requests: 0, attempts: 0,
        inputTokens: 0, outputTokens: 0, estimated: false, cached, elapsedMs: 0, reason };
      reports.push(report);
      notify?.(report);
    },
    async run<T>(stage: PipelineStage, input: unknown, task: (network: typeof fetch, validating: () => void, revising: (attempt: number) => void) => Promise<StageResult<T>>,
      { bookWide = false, maxAttempts = 2, targetId }: { bookWide?: boolean; maxAttempts?: 1 | 2; targetId?: string } = {}): Promise<T | undefined> {
      if (signal.aborted) throw new Error('请求已取消');
      if (providerBlocked) return undefined;
      const id = pipelineFingerprint([namespace, stage, bookWide ? 'book' : [start, end], input]);
      const report: StageReport = { stage, status: 'pending', attempts: 0, requests: 0, inputTokens: 0, outputTokens: 0,
        estimated: false, cached: false, elapsedMs: 0, dependencyFingerprint: id, ...(targetId ? { targetId } : {}) };
      const started = Date.now();
      const publish = (status: StageReport['status']) => {
        Object.assign(report, network.usage, { status, elapsedMs: Date.now() - started });
        notify?.({ ...report });
      };
      const network = measureTextRequests(fetchFn, () => publish('running'));
      const stale = past?.reports.some(previous => previous.stage === stage && previous.dependencyFingerprint &&
        previous.dependencyFingerprint !== id);
      publish(stale ? 'stale' : 'pending');
      const item = forceReanalysis ? undefined : cache.get(id) as StageResult<T> | undefined;
      const observe = onEvaluationArtifact && ((output: unknown) => onEvaluationArtifact({
        window: [start, end], report: { ...report }, input, output,
        cacheReason: item ? 'hit' : forceReanalysis ? 'forced' : stale ? 'dependencies-changed' : 'not-cached'
      }));
      if (item) {
        Object.assign(report, { cached: true, accepted: item.accepted, rejected: item.rejected, reason: item.reason,
          inputCovered: item.inputCovered, locationRejections: item.locationRejections, sceneProblems: item.sceneProblems });
        publish(item.rejected ? 'degraded' : 'completed');
        reports.push(report);
        observe?.(item.value);
        return item.value;
      }
      for (let tries = 1; tries <= maxAttempts; tries++) {
        report.attempts = tries;
        publish('running');
        try {
          const result = await task(network.fetch, () => publish('validating'), attempt => {
            report.attempts = attempt;
            publish('running');
          });
          if (signal.aborted) throw new Error('请求已取消');
          Object.assign(report, { accepted: result.accepted, rejected: result.rejected, reason: result.reason,
            inputCovered: result.inputCovered, locationRejections: result.locationRejections, sceneProblems: result.sceneProblems,
            failure: result.failure, httpStatus: result.httpStatus, retryAfterMs: result.retryAfterMs });
          if (stopOnProviderRejection && [401, 403, 404, 429].includes(report.httpStatus ?? 0)) providerBlocked = true;
          if ((!result.rejected || result.inputCovered) && result.cache !== false) {
            cache.set(id, result);
            if (cache.size > 128) cache.delete(cache.keys().next().value!);
          }
          publish(result.rejected ? 'degraded' : 'completed');
          reports.push(report);
          observe?.(result.value);
          return result.value;
        } catch (error) {
          if (signal.aborted) {
            publish('cancelled');
            throw new Error('请求已取消');
          }
          if (tries < maxAttempts && (error instanceof StageFormatError || error instanceof ModelContentParseError)) continue;
          Object.assign(report, failureDetails(error));
          if (stopOnProviderRejection && [401, 403, 404, 429].includes(report.httpStatus ?? 0)) providerBlocked = true;
          publish('failed');
          reports.push(report);
          observe?.(null);
          return undefined;
        }
      }
    }
  };
}
