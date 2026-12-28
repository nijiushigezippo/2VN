import { z } from 'zod';

export const QUALITY_RULES = 'inkscene-quality/1';
export const QUALITY_CODES = [
  'SOURCE_INTEGRITY', 'CHARACTER_IDENTITY', 'SPEAKER_ATTRIBUTION', 'NARRATIVE_LAYER',
  'SCENE_BOUNDARY', 'VISUAL_SHOT', 'ASSET_MATCH', 'ASSET_REVEAL', 'IMAGE_CONTENT',
  'CHARACTER_DRIFT', 'ASSET_MISSING', 'RENDER_MISMATCH', 'UNDETERMINED'
] as const;
export const BACKGROUND_RESULTS = ['match', 'acceptable', 'mismatch', 'neutral_fallback', 'missing', 'unknown'] as const;
const anchor = z.object({ paragraphId: z.string().regex(/^p-\d+$/), quote: z.string().min(1).max(2000) });
const frame = z.enum(['current', 'reported', 'flashback', 'dream', 'mentioned', 'unknown']);
const backgroundResult = z.enum(BACKGROUND_RESULTS);
const digest = z.string().regex(/^[0-9a-f]{64}$/);

export const GoldCaseSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1),
  source: z.string().min(1),
  identities: z.array(z.object({ id: z.string(), name: z.string(), aliases: z.array(z.string()).default([]),
    mentions: z.array(anchor).default([]) })).default([]),
  dialogue: z.array(anchor.extend({
    kind: z.enum(['dialogue', 'narration', 'inner_monologue']),
    speakers: z.array(z.string().nullable()).min(1).optional(),
    emotions: z.array(z.string().nullable()).min(1).optional()
  })).default([]),
  scenes: z.array(z.object({
    paragraphId: anchor.shape.paragraphId,
    /** All positions preceding this evidence retain the last explicitly annotated state in this paragraph. */
    after: z.string().min(1).optional(),
    physical: z.string().nullable().optional(),
    visual: z.array(z.string()).optional(),
    frame: frame.optional(),
    cut: z.boolean().optional(),
    times: z.array(z.string()).optional(),
    weather: z.array(z.string()).optional(),
    focus: z.array(z.string().nullable()).optional(),
    intentionalBlank: z.boolean().optional()
  })).default([]),
  shots: z.array(z.object({
    focus: z.array(z.string()).min(1),
    earliest: anchor, latestStart: anchor, earliestEnd: anchor, latestEnd: anchor
  })).default([]),
  reveals: z.array(z.object({ assetId: z.string(), after: anchor })).default([]),
  /** Human pixel review binds to exact bytes and a source location, never to a reused scene ID alone. */
  imageReviews: z.array(z.object({ at: anchor, image: digest, outcome: z.enum(['match', 'acceptable', 'mismatch', 'unknown']),
    reviewer: z.string().trim().min(1), note: z.string().trim().min(1) })).default([])
});
export type GoldCase = z.infer<typeof GoldCaseSchema>;

export const PORTRAIT_AXES = ['fixedFeatures', 'face', 'hairAndBody', 'sourceAppearance', 'clothingState', 'style', 'composition'] as const;
const verdict = z.enum(['match', 'mismatch', 'unknown']);
export const PortraitReviewSchema = z.object({
  characterId: z.string().min(1), baseline: digest, candidate: digest,
  reviewer: z.string().trim().min(1), note: z.string().trim().min(1),
  axes: z.object({ fixedFeatures: verdict, face: verdict, hairAndBody: verdict, sourceAppearance: verdict,
    clothingState: verdict, style: verdict, composition: verdict }),
  origin: z.literal('manual')
});

const value = z.number().finite().nonnegative();
const metric = z.object({ numerator: value, denominator: value.nullable(), value: value.nullable(),
  unit: z.enum(['ratio', 'count', 'ms', 'tokens']), note: z.string().optional() });
const status = z.object({
  code: z.enum(QUALITY_CODES), projectId: z.string(), paragraphId: z.string().nullable(), unitId: z.string().nullable(),
  stage: z.string(), expected: z.string(), actual: z.string(), evidence: z.string().nullable(),
  assetIds: z.array(z.string()), reason: z.string(), replayable: z.boolean()
});
const candidate = z.object({ sceneId: z.string(), assetId: z.string().nullable(), fingerprint: digest.nullable(),
  result: z.string(), reason: z.string().nullable(), location: z.string().nullable() });
const unit = z.object({
  id: z.string(), paragraphId: z.string(), chapterId: z.string(), start: z.number(), end: z.number(), text: z.string().nullable(),
  speaker: z.string().nullable(), kind: z.string(), facts: z.array(z.string()), location: z.string().nullable(),
  frame: z.string().nullable(), focus: z.string().nullable(), shot: z.string().nullable(),
  shotRange: z.array(z.number()).nullable(), candidates: z.array(candidate),
  selected: candidate.nullable(), command: z.object({ background: z.string(), portrait: z.string().nullable(), cg: z.string().nullable() }),
  selectionReason: z.string().nullable().optional(),
  structural: backgroundResult, imageContent: backgroundResult, reviewNote: z.string().nullable(),
  rendered: z.enum(['unobserved', 'observed_match', 'observed_mismatch']),
  preview: z.string().regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).max(350000).optional()
});
const stage = z.object({
  window: z.tuple([z.number(), z.number()]), stage: z.string(), status: z.string(),
  requests: value, inputTokens: value, outputTokens: value, elapsedMs: value,
  estimated: z.boolean(), cached: z.boolean(), reason: z.string().nullable(), cacheReason: z.string().nullable().default(null)
});
const pair = z.object({
  characterId: z.string(), name: z.string(), baseline: digest, candidate: digest,
  baselinePreview: unit.shape.preview, candidatePreview: unit.shape.preview
});
const renderObservation = z.object({ unitId: z.string().min(1), background: z.string().min(1),
  portrait: z.string().nullable(), cg: z.string().nullable(),
  reviewer: z.string().trim().min(1), note: z.string().trim().min(1) });
export const QualityObservationSchema = z.object({
  comfySubmissions: value.optional(), assetReuses: value.optional(),
  firstReadableMs: value.optional(), firstBackgroundMs: value.optional(),
  firstReadableBasis: z.enum(['classic-text', 'native-progress']).optional(),
  firstBackgroundBasis: z.enum(['classic-image-load', 'native-asset-served']).optional(),
  generation: z.array(z.object({ target: z.string(), assetId: z.string().nullable(), adopted: z.boolean(),
    reused: z.boolean().optional(), reason: z.string().nullable() })).max(250).optional(),
  render: z.array(renderObservation).optional()
});
const sample = z.object({ id: z.string(), projectId: z.string().optional(), title: z.string(), sourceFingerprint: digest,
  mode: z.enum(['offline-replay', 'saved-snapshot', 'live-model-recording']), metrics: z.record(metric), units: z.array(unit),
  issues: z.array(status), stages: z.array(stage), portraits: z.array(pair), portraitReviews: z.array(PortraitReviewSchema),
  coverage: z.record(value), uiSpeakerLabels: value, observations: QualityObservationSchema.optional() });
export const QualityReportSchema = z.object({
  schemaVersion: z.literal(1), id: z.string().regex(/^[a-zA-Z0-9-]{1,100}$/), createdAt: z.string(), title: z.string().min(1),
  rules: z.string(), appVersion: z.string(), pipelineRevision: z.string(), setFingerprint: digest,
  configurationFingerprint: digest, private: z.boolean(), samples: z.array(sample).min(1).max(100),
  metrics: z.record(metric), notes: z.array(z.string())
});
export type QualityMetric = z.infer<typeof metric>;
export type QualityIssue = z.infer<typeof status>;
export type QualityUnit = z.infer<typeof unit>;
export type QualityCandidate = z.infer<typeof candidate>;
export type QualitySample = z.infer<typeof sample>;
export type QualityReport = z.infer<typeof QualityReportSchema>;
export type PortraitReview = z.infer<typeof PortraitReviewSchema>;
export type QualityObservations = z.infer<typeof QualityObservationSchema>;
export type QualityReportSummary = Pick<QualityReport, 'id' | 'title' | 'appVersion' | 'createdAt' | 'private'>;
export const QUALITY_CHANNELS = {
  list: 'quality:list', read: 'quality:read', import: 'quality:import',
  snapshot: 'quality:snapshot', review: 'quality:review'
} as const;

export function compatibleQualityReports(left: QualityReport, right: QualityReport): boolean {
  return left.rules === right.rules && left.setFingerprint === right.setFingerprint &&
    left.configurationFingerprint === right.configurationFingerprint;
}

export function qualityReportDelta(left: QualityReport, right: QualityReport) {
  if (!compatibleQualityReports(left, right)) return null;
  return Object.fromEntries(Object.entries(right.metrics).map(([key, metric]) => {
    const before = left.metrics[key];
    const delta = before?.unit === metric.unit && before.value !== null && metric.value !== null
      ? metric.value - before.value : null;
    return [key, delta];
  }));
}
