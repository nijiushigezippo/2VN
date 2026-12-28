import { z } from 'zod';
import { ANALYSIS_PIPELINE_STAGES, NOVEL_MAX_PARAGRAPHS } from './constants';

export const LayeredFrame = z.enum(['current', 'reported', 'flashback', 'dream', 'mentioned', 'unknown']);
export const SourceEvidence = z.object({
  paragraphId: z.string().regex(/^p-\d+$/),
  quote: z.string().min(1).max(400)
});
export const FactDraft = z.object({
  kind: z.enum(['event', 'location', 'time', 'condition', 'viewpoint']),
  frames: z.array(LayeredFrame).min(1).max(5),
  certainty: z.enum(['explicit', 'claimed', 'inferred', 'unknown']),
  evidence: SourceEvidence,
  subject: z.string().trim().max(120).nullish()
});
export const FactRecord = FactDraft.extend({
  id: z.string(),
  version: z.literal(1),
  revealOffset: z.number().int().nonnegative()
});
export const LocationDraft = z.object({
  name: z.string().trim().min(2).max(100),
  sourceName: z.string().trim().min(2).max(100).nullish(),
  frame: z.union([LayeredFrame, z.literal('source')]),
  entry: SourceEvidence,
  through: z.string().regex(/^p-\d+$/).nullish(),
  settingRole: z.enum(['establish', 'continue', 'insert', 'restore']).optional().catch(undefined),
  transition: SourceEvidence.nullish()
});
const IdentityAlias = z.object({ name: z.string().trim().min(1).max(100), evidence: SourceEvidence });
const IdentityAppearance = z.object({ description: z.string().trim().min(2).max(60), evidence: SourceEvidence });

function optionalIdentityItems<T>(schema: z.ZodType<T>, limit: number) {
  return z.unknown().transform(value => {
    if (!Array.isArray(value)) return [];
    return value.slice(0, limit).flatMap(item => {
      const result = schema.safeParse(item);
      return result.success ? [result.data] : [];
    });
  });
}

export const IdentityDraft = z.object({
  name: z.string().trim().min(1).max(100),
  evidence: SourceEvidence,
  existingId: z.string().max(120).nullish(),
  relationEvidence: SourceEvidence.nullish(),
  aliases: optionalIdentityItems(IdentityAlias, 16),
  appearance: optionalIdentityItems(IdentityAppearance, 20),
  presence: z.enum(['present', 'mentioned', 'unknown'])
});
export const IdentityRecord = z.object({
  characterId: z.string(),
  presence: IdentityDraft.shape.presence,
  provisional: z.boolean(),
  evidence: SourceEvidence,
  appearance: z.array(SourceEvidence)
});
export const PipelineStage = z.enum(ANALYSIS_PIPELINE_STAGES);
export const LocationRejectionCode = z.enum([
  'invalid_format', 'outside_range', 'quote_missing', 'quote_ambiguous', 'quote_outside_batch',
  'invalid_quote_boundary', 'location_not_in_quote', 'unknown_frame', 'frame_mismatch', 'not_current_narration',
  'quote_not_narration'
]);
export const LocationRejection = z.object({
  code: LocationRejectionCode,
  paragraphId: z.string().max(40).optional(),
  through: z.string().max(40).optional(),
  quote: z.string().max(400).optional(),
  location: z.string().max(240).optional(),
  proposedFrame: LocationDraft.shape.frame.optional(),
  sourceFrame: LayeredFrame.optional()
});
export type LocationRejection = z.infer<typeof LocationRejection>;
export const LOCATION_REJECTION_LIMIT = 64;
export const StageReport = z.object({
  stage: PipelineStage,
  status: z.enum(['pending', 'running', 'validating', 'completed', 'degraded', 'failed', 'cancelled', 'stale']),
  requests: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimated: z.boolean(),
  cached: z.boolean(),
  elapsedMs: z.number().nonnegative(),
  dependencyFingerprint: z.string().optional(),
  targetId: z.string().optional(),
  inputCovered: z.boolean().optional(),
  accepted: z.number().int().nonnegative().optional(),
  rejected: z.number().int().nonnegative().optional(),
  locationRejections: z.array(LocationRejection).max(LOCATION_REJECTION_LIMIT).optional(),
  sceneProblems: z.array(z.object({ sceneId: z.string(), reason: z.string().max(300) })).max(64).optional(),
  failure: z.enum(['format', 'protocol', 'http', 'output_limit', 'timeout', 'connection', 'refusal', 'validation']).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  retryAfterMs: z.number().int().positive().max(120_000).optional(),
  reason: z.string().max(300).optional()
});
export const PipelineWindow = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  fingerprint: z.string(),
  reports: z.array(StageReport)
});
export const BookSourceCheck = z.object({
  elapsedMs: z.number().nonnegative().optional(),
  requests: z.number().int().nonnegative().optional(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  facts: z.boolean(),
  identity: z.boolean(),
  coverage: z.boolean(),
  /** 导演/特写阶段是否已跑过；旧项目缺省时会在下次整篇准备补跑。 */
  closeups: z.boolean().optional(),
  reason: z.string().max(300).optional()
});
export const LayeredStoryState = z.object({
  facts: z.array(FactRecord),
  identities: z.array(IdentityRecord),
  windows: z.array(PipelineWindow).max(NOVEL_MAX_PARAGRAPHS),
  conflicts: z.array(z.object({ previousId: z.string(), proposed: FactRecord })).max(100),
  bookPreparation: z.object({
    totalWindows: z.number().int().positive(),
    skipWhitespace: z.literal(true).optional(),
    pace: z.enum(['balanced', 'large', 'unified']).optional(),
    sourceFingerprint: z.string().optional(),
    sourceChecks: z.array(BookSourceCheck).optional(),
    visualReviews: z.record(z.string(), z.string()).optional(),
    verified: z.array(z.object({
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/u)
    })).optional(),
    pending: z.array(z.object({
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
      reason: z.string().max(300)
    }))
  }).optional()
});

export type StageReport = z.infer<typeof StageReport>;
export type BookSourceCheck = z.infer<typeof BookSourceCheck>;
export type FactRecord = z.infer<typeof FactRecord>;
export type LocationDraft = z.infer<typeof LocationDraft>;
export type PipelineStage = z.infer<typeof PipelineStage>;
export type LayeredStoryState = z.infer<typeof LayeredStoryState>;
