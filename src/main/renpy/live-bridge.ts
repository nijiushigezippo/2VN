import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import type { LiveProgress, LiveReaderCommand, LiveReaderStatus, LiveStoryUnit } from '../../shared/live-reader-api';
import type { AtmospherePresentation } from '../../shared/background-presentation';
import type { VisualShotDiagnostic } from '../../shared/visual-shot-resolver';

export const LIVE_PROTOCOL = 1;
const MAX_BODY_BYTES = 4096;
const ASSET_LOOKAHEAD = 8;
const ASSET_LOOKBEHIND = 2;
const ASSET_RESPONSE_BYTES = 32768;
const PREFETCH_WAIT_MS = 80;
const progressBody = z.object({
  pages:z.array(z.number().int().nonnegative()).max(96).optional(),
  furthestOrdinal: z.number().int().nonnegative().optional(),
  ordinal: z.number().int().nonnegative(),
  chapterId: z.string(),
  paragraphId: z.string(),
  segmentIndex: z.number().int().nonnegative(),
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  kind: z.enum(['advance', 'rollback', 'load', 'resume'])
}).strict();
export type ReaderWindowCommand = 'mounted' | 'fullscreen' | 'minimize' | 'maximize' | 'close-window';
const readerEvent = z.object({
  kind: z.enum(['start', 'exit', 'return', 'refresh', 'pause', 'continue', 'review', 'mounted', 'fullscreen', 'minimize', 'maximize', 'close-window']),
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict();

export interface LiveAssetResource {
  id: string;
  kind: 'background' | 'portrait' | 'expression' | 'pose' | 'cg';
  ownerId: string;
  version: string;
  firstParagraphIndex: number;
  file: string;
  width: number;
  height: number;
  approvalMode: 'manual' | 'reading-plan' | 'repair';
}

export interface LiveAssetState {
  displayText?:string;
  revision: number;
  unit: number;
  background: LiveAssetResource | null;
  portrait: LiveAssetResource | null;
  speaker: string | null;
  speakerId?: string | null;
  cast?: LiveAssetResource[];
  segmentKind?: 'narration' | 'dialogue' | 'inner_monologue';
  segmentFallback?: boolean;
  mixed?: boolean;
  priorNarration?: number;
  portraitDiagnostic?: string;
  cgDiagnostic?: string;
  backgroundScope?: { key: string; startIdx: number; endIdx: number; retainOnFailure: boolean } | null;
  backgroundPresentation?: {
    kind: 'scene' | 'atmosphere' | 'neutral' | 'intentional_blank';
    atmosphere: AtmospherePresentation;
    weatherOverlay: 'snow' | 'rain' | null;
    diagnostic: string | null;
    label?: string | null;
  };
  sceneAssetReviewRequired?: boolean;
  cg?: LiveAssetResource | null;
  cgKind?: string;
  cgCamera?: import('../../shared/schema').Camera;
  cgPresentation?: 'full' | 'overlay' | 'closeup';
  cgScope?: { startIdx: number; endIdx: number };
  shotFrame?: 'reported' | 'flashback' | 'dream' | null;
  shotDiagnostic?: VisualShotDiagnostic & {
    command: { background: string; cg: string | null; portrait: string | null };
    failedAssets: string[];
  };
}

interface BridgeOptions {
  projectId: string;
  sourceFingerprint: string;
  units: LiveStoryUnit[];
  initialOrdinal: number;
  initialFurthestOrdinal: number;
  mode: 'visual' | 'text';
  onProgress: (progress: LiveProgress) => void;
  onWindow?: (event: ReaderWindowCommand) => void;
  onCommand: (command: LiveReaderCommand) => void;
  getStatus: () => LiveReaderStatus;
  getRevision?: () => number;
  getAssets: (unit: LiveStoryUnit) => Promise<LiveAssetState>;
  shouldExit: () => boolean;
}

function playbackAssetState(state: LiveAssetState): LiveAssetState {
  const { shotDiagnostic: _, ...playback } = state;
  const bounded = (resource: LiveAssetResource | null | undefined) => resource && {
    ...resource, id: resource.id.slice(0, 256), ownerId: resource.ownerId.slice(0, 256)
  };
  return { ...playback,
    speakerId: playback.speakerId?.slice(0, 256) ?? null,
    speaker: playback.speaker?.slice(0, 256) ?? null,
    background: bounded(playback.background) ?? null,
    portrait: bounded(playback.portrait) ?? null,
    cast: playback.cast?.slice(0, 3).map(actor => bounded(actor)!),
    cg: bounded(playback.cg),
    backgroundScope: playback.backgroundScope && { ...playback.backgroundScope, key: playback.backgroundScope.key.slice(0, 256) },
    backgroundPresentation: playback.backgroundPresentation && { ...playback.backgroundPresentation,
      diagnostic: playback.backgroundPresentation.diagnostic?.slice(0, 256) ?? null }
  };
}

function playbackResponse(assets: LiveAssetState, nearby: readonly LiveAssetState[]) {
  const current = playbackAssetState(assets);
  const sameRevision = nearby.filter(item => item.revision === assets.revision);
  const lookahead = sameRevision.filter(item => item.unit > assets.unit).map(playbackAssetState);
  const lookbehind = sameRevision.filter(item => item.unit < assets.unit).reverse().map(playbackAssetState);
  const payload = { ...current, next: lookahead[0]?.unit === assets.unit + 1 ? lookahead[0] : null, lookahead, lookbehind };
  while ((lookahead.length || lookbehind.length) && Buffer.byteLength(JSON.stringify(payload)) > ASSET_RESPONSE_BYTES) {
    // Retain the nearest pages on both sides when several heavy frames share the response.
    if (lookbehind.length >= lookahead.length) lookbehind.pop();
    else lookahead.pop();
    if (!lookahead.length) payload.next = null;
  }
  return payload;
}

function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(data));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const length = Number(request.headers['content-length']);
  if (request.headers['content-type'] !== 'application/json' ||
      !Number.isInteger(length) || length < 2 || length > MAX_BODY_BYTES) throw new Error('Invalid request body');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > length) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  if (total !== length) throw new Error('Incomplete request');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export class LiveBridge {
  readonly sessionId = randomUUID();
  private readonly token = randomBytes(32).toString('hex');
  private server: http.Server | undefined;
  private ordinal: number;
  private furthest: number;
  private progressSequence = 0;
  private commandSequence = 0;
  private lastSeen = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly options: BridgeOptions) {
    this.ordinal = options.initialOrdinal;
    this.furthest = Math.max(this.ordinal, options.initialFurthestOrdinal);
  }

  async listen() {
    if (this.server) throw new Error('阅读会话已启动。');
    const server = http.createServer({
      headersTimeout: 5000, requestTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192
    }, (request, response) => {
      response.setTimeout(5000, () => response.destroy());
      void this.route(request, response).catch(() => {
        if (!response.headersSent && !response.destroyed) reply(response, 500, { error: 'bridge error' });
      });
    });
    this.server = server;
    server.maxConnections = 12;
    server.setTimeout(5000);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        server.on('error', () => this.close());
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    return {
      origin: `http://127.0.0.1:${address.port}`,
      token: this.token,
      sessionId: this.sessionId,
      projectId: this.options.projectId,
      sourceFingerprint: this.options.sourceFingerprint,
      startingOrdinal: this.ordinal,
      furthestOrdinal: this.furthest,
      watchAssets: true,
      protocol: LIVE_PROTOCOL
    };
  }

  close() {
    this.notifyAssetsChanged();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
  }

  get clientConnected() { return Date.now() - this.lastSeen < 6000; }

  /** Wake the native reader after the project has been replaced, even if the page did not turn. */
  notifyAssetsChanged() {
    for (const finish of this.waiting) finish();
  }

  private waitForRevision(response: ServerResponse, known: number) {
    const finish = () => {
      dispose();
      if (!response.destroyed) reply(response, 200, { revision: this.options.getRevision?.(), exit: this.options.shouldExit() });
    };
    const dispose = () => {
      clearTimeout(timer);
      response.off('close', dispose);
      this.waiting.delete(finish);
    };
    // Bound progress and command latency when the reader changes position during the wait.
    const timer = setTimeout(finish, 350);
    this.waiting.add(finish);
    response.once('close', dispose);
    if (known !== this.options.getRevision?.() || this.options.shouldExit()) finish();
  }

  private async route(request: IncomingMessage, response: ServerResponse) {
    const address = this.server?.address() as AddressInfo | null;
    const authorization = request.headers.authorization;
    const expected = `Bearer ${this.token}`;
    if (!address || request.headers.host !== `127.0.0.1:${address.port}` ||
        typeof authorization !== 'string' || Buffer.byteLength(authorization) !== expected.length ||
        !timingSafeEqual(Buffer.from(authorization), Buffer.from(expected)) ||
        request.headers['x-inkscene-session'] !== this.sessionId ||
        request.headers['x-inkscene-project'] !== Buffer.from(this.options.projectId, 'utf8').toString('base64url') ||
        request.headers['x-inkscene-source'] !== this.options.sourceFingerprint) {
      request.resume();
      return reply(response, 401, { error: 'invalid session' });
    }
    this.lastSeen = Date.now();
    const watch = /^\/v1\/changes\/(\d{1,15})$/.exec(request.url ?? '');
    if (request.method === 'GET' && watch) return this.waitForRevision(response, Number(watch[1]));
    if (request.method === 'GET' && request.url === '/v1/session') {
      return reply(response, 200, {
        protocol: LIVE_PROTOCOL, sessionId: this.sessionId, projectId: this.options.projectId,
        sourceFingerprint: this.options.sourceFingerprint, mode: this.options.mode,
        plan: this.options.getStatus().plan, exit: this.options.shouldExit()
      });
    }
    if (request.method === 'GET' && request.url === '/v1/status') {
      return reply(response, 200, { ...this.options.getStatus(), revision: this.options.getRevision?.(), exit: this.options.shouldExit() });
    }
    if (request.method === 'GET' && (request.url === '/v1/assets' || request.url === '/v1/assets/diagnostic')) {
      const ordinal = this.ordinal;
      const sequence = this.progressSequence;
      const current = this.options.units[ordinal];
      const assets = await this.options.getAssets(current);
      if (sequence !== this.progressSequence) return reply(response, 409, { error: 'position changed' });
      if (request.url.endsWith('/diagnostic')) {
        return reply(response, 200, { unit: ordinal, revision: assets.revision, shotDiagnostic: assets.shotDiagnostic });
      }
      // Give current playback a bounded wait. A failed or slow future unit must not hold the frame.
      const nearby: LiveAssetState[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all(this.options.units.slice(Math.max(0, ordinal - ASSET_LOOKBEHIND), ordinal + 1 + ASSET_LOOKAHEAD)
            .filter(unit => unit.ordinal !== ordinal)
            .map(async unit => {
              const item = await this.options.getAssets(unit).catch(() => undefined);
              if (item) nearby.push(item);
            })),
          new Promise<void>(resolve => { timer = setTimeout(resolve, PREFETCH_WAIT_MS); })
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (sequence !== this.progressSequence) return reply(response, 409, { error: 'position changed' });
      const revision = this.options.getRevision?.();
      if (revision !== undefined && revision !== assets.revision) {
        return reply(response, 200, { revision, unit: ordinal });
      }
      return reply(response, 200, playbackResponse(assets, nearby.sort((a, b) => a.unit - b.unit)));
    }
    if (request.method === 'POST' && (request.url === '/v1/progress' || request.url === '/v1/reader-event')) {
      let body: unknown;
      try { body = await readBody(request); }
      catch { return reply(response, 400, { error: 'invalid body' }); }
      if (!this.server) return reply(response, 410, { error: 'closed session' });
      if (request.url === '/v1/progress') {
        const parsed = progressBody.safeParse(body);
        if (!parsed.success) return reply(response, 400, { error: 'invalid progress' });
        const data = parsed.data;
        const unit = this.options.units[data.ordinal];
        if (!unit || unit.chapterId !== data.chapterId || unit.paragraphId !== data.paragraphId ||
            unit.segmentIndex !== data.segmentIndex) return reply(response, 400, { error: 'invalid position' });
        const pages=data.pages?.map(i=>this.options.units[i]);
        if (pages?.some(p=>!p)) return reply(response,400,{error:'invalid page'});
        if (data.sequence > this.progressSequence) {
          this.progressSequence = data.sequence;
          this.ordinal = unit.ordinal;
          const reported = this.options.units[data.furthestOrdinal ?? -1];
          this.furthest = Math.max(this.furthest, this.ordinal, reported?.ordinal ?? 0);
          this.options.onProgress({ ...unit, sequence: data.sequence, kind: data.kind, furthestOrdinal: this.furthest,
            ...(pages?.length && {displayed:pages.map(({sourceStart,sourceEnd})=>({sourceStart,sourceEnd}))}),
            furthestSourceStart: this.options.units[this.furthest]?.sourceStart,
            ...(unit.ordinal === this.options.units.length - 1 && { finished: true }) });
        }
        return reply(response, 200, { sequence: this.progressSequence, furthestOrdinal: this.furthest });
      }
      const parsed = readerEvent.safeParse(body);
      if (!parsed.success) return reply(response, 400, { error: 'invalid reader event' });
      const { kind, sequence } = parsed.data;
      if (sequence > this.commandSequence) {
        this.commandSequence = sequence;
        if (kind === 'mounted' || kind === 'fullscreen' || kind === 'minimize' || kind === 'maximize' || kind === 'close-window') this.options.onWindow?.(kind);
        else if (kind !== 'start' && kind !== 'exit') this.options.onCommand(kind);
      }
      if (kind === 'exit') this.lastSeen = 0;
      return reply(response, 200, { sequence: this.commandSequence });
    }
    request.resume();
    return reply(response, 404, { error: 'unknown endpoint' });
  }
}
