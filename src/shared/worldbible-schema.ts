import { z } from 'zod';
import { SourceEvidence } from './layered-protocol';

export const WORLD_INDEX_VERSION = 1;
export const WORLD_PROMPT_VERSION = 'worldbible/1';
export const WorldKind = z.enum(['character', 'location']);
export const WorldRelation = z.enum(['same', 'distinct', 'parent']);
export const WorldAnchor = SourceEvidence.extend({
  start: z.number().int().nonnegative(), end: z.number().int().positive()
});
const entity = z.object({
  name: z.string().trim().min(1).max(100),
  evidence: SourceEvidence,
  recordId: z.string().min(1).max(120).optional()
});
export const WorldProposal = z.object({
  kind: WorldKind, relation: WorldRelation, from: entity, to: entity, proof: SourceEvidence
});
const link = WorldProposal.extend({
  id: z.string(), reveal: z.number().int().nonnegative(),
  status: z.enum(['candidate', 'confirmed', 'rejected']),
  origin: z.enum(['source', 'model', 'manual'])
});
export const WorldCandidate = z.object({
  id: z.string(), kind: WorldKind, name: z.string().min(1).max(100), count: z.number().int().positive(),
  mentions: z.array(WorldAnchor).min(1).max(12), cooccurrences: z.array(z.string()).max(12),
  chapterIds: z.array(z.string()).max(512), ambiguous: z.boolean().default(false)
});
const stats = z.object({
  requests: z.number().int().nonnegative(), inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(), estimated: z.boolean(), elapsedMs: z.number().int().nonnegative()
});
export const WorldBibleSchema = z.object({
  schemaVersion: z.literal(1), indexVersion: z.literal(WORLD_INDEX_VERSION), promptVersion: z.literal(WORLD_PROMPT_VERSION),
  source: z.string(), enabled: z.boolean(), revision: z.number().int().nonnegative(),
  chapters: z.array(z.object({ id: z.string(), start: z.number().int(), end: z.number().int() })),
  scannedParagraphs: z.number().int().nonnegative(),
  candidates: z.array(WorldCandidate).max(8000), links: z.array(link).max(10000),
  processed: z.array(z.object({ key: z.string(), label: z.string(), status: z.enum(['done', 'failed']),
    stats, accepted: z.number().int().nonnegative(), rejected: z.number().int().nonnegative() })).max(256),
  cacheHits: z.number().int().nonnegative(),
  changes: z.array(z.object({ id: z.string(), linkId: z.string(), status: link.shape.status, at: z.string() })).max(10000),
  dependencies: z.object({ story: z.number(), presentation: z.number() })
});
export type WorldBible = z.infer<typeof WorldBibleSchema>;
export type WorldCandidateEntry = z.infer<typeof WorldCandidate>;
export type WorldLink = z.infer<typeof link>;
export type WorldProposalInput = z.infer<typeof WorldProposal>;
export type WorldKindName = z.infer<typeof WorldKind>;

export const WorldAnalyzeRequest = z.object({
  budget: z.number().int().min(1).max(3).default(1),
  candidateId: z.string().max(120).optional(), retry: z.boolean().default(false)
});
