import { splitAnalysisParagraph } from '../shared/analysis-fragments';
import type { Paragraph } from '../shared/schema';
import { READING_PREPARATION_BATCH_LIMITS } from '../shared/constants';
import { failureDetails, StageFormatError } from './pipeline-stages';
import { ModelContentParseError, TextRequestError } from './providers';

export const SOURCE_BATCH_LIMITS = READING_PREPARATION_BATCH_LIMITS;
const MIN_RETRY_CHARS = 600;
const MAX_BATCH_REQUESTS = 32;

function slices(paragraph: Paragraph, limit: number): Paragraph[] {
  return splitAnalysisParagraph(paragraph, limit).map(({ start, end, text }) => ({
    ...paragraph, start, end, text
  }));
}

export function sourceBatches(paragraphs: Paragraph[], limits: { chars: number; paragraphs: number } = SOURCE_BATCH_LIMITS): Paragraph[][] {
  const batches: Paragraph[][] = [];
  let batch: Paragraph[] = [];
  let chars = 0;
  for (const paragraph of paragraphs) {
    if (!paragraph.text.trim()) continue;
    const parts = paragraph.text.length > limits.chars ? slices(paragraph, limits.chars) : [paragraph];
    for (const part of parts) {
      if (batch.length >= limits.paragraphs || chars + part.text.length > limits.chars ||
          batch.at(-1)?.id === part.id) {
        batches.push(batch);
        batch = [];
        chars = 0;
      }
      batch.push(part);
      chars += part.text.length;
    }
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function splitSourceBatch(batch: Paragraph[]): Paragraph[][] {
  if (batch.length > 1) return bisectBatch(batch);
  const [paragraph] = batch;
  return paragraph.text.length > MIN_RETRY_CHARS
    ? slices(paragraph, Math.ceil(paragraph.text.length / 2)).map(part => [part]) : [];
}

export function bisectBatch<T>(batch: T[]): T[][] {
  const middle = Math.ceil(batch.length / 2);
  return batch.length > 1 ? [batch.slice(0, middle), batch.slice(middle)] : [];
}

export async function collectAnalysisBatches<Input, Output>(
  initial: Input[][], signal: AbortSignal, request: (batch: Input[]) => Promise<Output>,
  split: (batch: Input[]) => Input[][], missingParts?: (result: Output) => Input[]
): Promise<{ results: Output[]; incomplete: number; reduced: number; failure?: ReturnType<typeof failureDetails> }> {
  const pending = [...initial];
  const results: Output[] = [];
  let failed = 0;
  let reduced = 0;
  let lastError: unknown;
  for (let attempts = 0; pending.length && attempts < MAX_BATCH_REQUESTS; attempts++) {
    if (signal.aborted) throw new Error('请求已取消');
    const batch = pending.shift()!;
    try {
      const result = await request(batch);
      results.push(result);
      const missing = missingParts?.(result);
      if (missing?.length) {
        if (missing.length < batch.length && attempts + 1 + pending.length < MAX_BATCH_REQUESTS) pending.unshift(missing);
        else failed++;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
      const truncated = error instanceof TextRequestError && error.kind === 'output_limit';
      if (truncated) {
        const smaller = split(batch);
        // Reserve a first attempt for queued batches before expanding a retry.
        if (smaller.length && attempts + 1 + pending.length + smaller.length <= MAX_BATCH_REQUESTS) {
          pending.unshift(...smaller);
          reduced++;
          continue;
        }
      }
      failed++;
      if (!truncated && !(error instanceof StageFormatError || error instanceof ModelContentParseError)) break;
    }
  }
  if (!results.length && lastError) throw lastError;
  const incomplete = failed + pending.length;
  return { results, incomplete, reduced, ...(incomplete && lastError ? { failure: failureDetails(lastError) } : {}) };
}
