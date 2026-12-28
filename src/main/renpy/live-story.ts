import type { Project } from '../../shared/schema';
import {
  RENPY_DEFAULT_TEXT_SIZE,
  createRenpyStory,
  renpySourceReadingEnds,
  type RenpySourceManifest,
  type RenpyStory
} from './story';
import { renpyTextLiteral, renderRenpyFiles } from './script';

/**
 * M1 live-reader base story.
 *
 * The live reader needs a complete, immutable, source-only script before any
 * AI plan exists. This module therefore reuses `createRenpyStory(project,
 * 'text')` for the canonical paragraph/chapter projection and for its UTF-16
 * source splitting, but deliberately strips every mutable analysis field
 * (dialogue attribution, characters and scenes) before creating the story.
 * Plan edits can never change the generated prose, labels or output bytes.
 *
 * Only native Ren'Py say/jump/label statements are emitted. Menus, save,
 * load, rollback, history and auto-forward therefore remain engine features.
 * No image, audio, scene or Python display command is generated in M1.
 */

/** Version of the live script/session contract. Part of the save identity. */
export const LIVE_SCRIPT_VERSION = 'live-v6' as const;

/** Separate launch configuration read by `label start`; never contains secrets. */
export const LIVE_SESSION_FILE = 'inkscene-live-session.json';

const LIVE_LABEL_PREFIX = 'inkscene_live_u';
const LIVE_LABEL_DIGITS = 8;

export interface LiveStoryUnit {
  /** Zero-based, contiguous and sorted position in the generated script. */
  ordinal: number;
  chapterId: string;
  paragraphId: string;
  paragraphIndex: number;
  /** Zero-based split index inside the original paragraph. */
  segmentIndex: number;
  /** UTF-16 offset into the original full text (inclusive). */
  sourceStart: number;
  /** UTF-16 offset into the original full text (exclusive). */
  sourceEnd: number;
  /** Explicit stable Ren'Py label for this reading unit. */
  label: string;
}

export interface LiveStory {
  story: RenpyStory;
  units: LiveStoryUnit[];
  files: Map<string, string | Buffer>;
}

interface LiveSourceManifest extends RenpySourceManifest {
  live: {
    schemaVersion: 1;
    scriptVersion: typeof LIVE_SCRIPT_VERSION;
    unitCount: number;
    sessionFile: string;
  };
  units: LiveStoryUnit[];
}

export function liveUnitLabel(ordinal: number): string {
  if (!Number.isInteger(ordinal) || ordinal < 0) throw new Error('实时阅读单元序号无效。');
  const value = String(ordinal).padStart(LIVE_LABEL_DIGITS, '0');
  if (value.length > LIVE_LABEL_DIGITS) throw new Error('实时阅读单元数量超出标签容量。');
  return `${LIVE_LABEL_PREFIX}${value}`;
}

function pythonStringLiteral(value: string): string {
  const backslash = String.fromCharCode(92);
  return JSON.stringify(value)
    .split(String.fromCharCode(0x2028)).join(`${backslash}u2028`)
    .split(String.fromCharCode(0x2029)).join(`${backslash}u2029`);
}

/**
 * Keep only source-owned data. This is the enforcement point for "stable
 * script across reading-plan changes": no dialogue metadata, character names
 * or scene/asset data reaches the text story projection.
 */
function sourceOnlyProject(project: Project): Project {
  return {
    ...project,
    id: project.instanceId ?? project.id,
    characters: [],
    scenes: [],
    visualShots: undefined,
    analysisHistory: [],
    sceneReturns: undefined,
    sceneTimeline: undefined,
    sceneDirection: undefined,
    bookDirection: undefined,
    dialogueLines: []
  };
}

export type LivePage = Pick<LiveStoryUnit, 'ordinal' | 'paragraphIndex' | 'sourceStart' | 'sourceEnd'>;

// The live script has no dialogue annotations. Its only event cuts are the
// safe long-say splits already included in renpySourceReadingEnds. As in
// buildUnits, blank slices occupy source offsets but never receive an ordinal.
export async function livePageIndex(project: Pick<Project, 'novel'>, through = Infinity): Promise<LivePage[]> {
  const pages: LivePage[] = [];
  const { paragraphs } = project.novel;
  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex++) {
    if (paragraphIndex && paragraphIndex % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    const { text, start } = paragraphs[paragraphIndex];
    let from = 0;
    for (const end of renpySourceReadingEnds(text)) {
      if (text.slice(from, end).trim()) {
        pages.push({ ordinal: pages.length, paragraphIndex, sourceStart: start + from, sourceEnd: start + end });
        // Include one more visible page to distinguish the last page from an early stop.
        if (pages.length > through + 1) return pages;
      }
      from = end;
    }
  }
  return pages;
}

function buildUnits(story: RenpyStory) {
  if (story.mode !== 'text') throw new Error('实时阅读基础剧本必须是纯文本模式。');

  const paragraphIndexById = new Map<string, number>();
  story.paragraphs.forEach((paragraph, index) => paragraphIndexById.set(paragraph.id, index));

  const paragraphById = new Map(story.paragraphs.map(paragraph => [paragraph.id, paragraph]));
  const segmentCount = new Map<string, number>();
  const coveredEnd = new Map<string, number>();
  const units: LiveStoryUnit[] = [];
  const eventIndexes: number[] = [];
  const sourceBoundaries = new Map(story.paragraphs.map(paragraph => [paragraph.id,
    renpySourceReadingEnds(paragraph.text).map(end => paragraph.start + end)]));
  let previousParagraphIndex = -1;

  for (const [eventIndex, event] of story.events.entries()) {
    if (!('text' in event)) throw new Error(`实时阅读基础剧本不得包含视觉事件：${event.type}`);
    const paragraph = paragraphById.get(event.paragraphId);
    const paragraphIndex = paragraphIndexById.get(event.paragraphId);
    if (!paragraph || paragraphIndex === undefined) {
      throw new Error(`实时阅读事件 ${event.id} 引用未知段落。`);
    }
    if (event.chapterId !== paragraph.chapterId) {
      throw new Error(`实时阅读事件 ${event.id} 的章节与段落不一致。`);
    }
    if (paragraphIndex < previousParagraphIndex) {
      throw new Error(`实时阅读事件 ${event.id} 的段落顺序无效。`);
    }
    previousParagraphIndex = paragraphIndex;

    const expectedStart = coveredEnd.get(event.paragraphId) ?? paragraph.start;
    if (event.sourceStart !== expectedStart || event.sourceEnd <= event.sourceStart) {
      throw new Error(`段落 ${event.paragraphId} 的实时阅读片段存在遗漏、重复或顺序变化。`);
    }
    if (event.sourceEnd > paragraph.end) {
      throw new Error(`段落 ${event.paragraphId} 的实时阅读片段越过原段落范围。`);
    }
    if (story.fullText.slice(event.sourceStart, event.sourceEnd) !== event.text) {
      throw new Error(`实时阅读片段 ${event.id} 不是原文切片。`);
    }

    let segmentIndex = segmentCount.get(event.paragraphId) ?? 0;
    coveredEnd.set(event.paragraphId, event.sourceEnd);
    let start = event.sourceStart;
    const boundaries = sourceBoundaries.get(event.paragraphId) ?? [];
    for (const end of [...boundaries.filter(end => start < end && end < event.sourceEnd), event.sourceEnd]) {
      // Validate coverage above even for whitespace. Only visible slices get labels.
      const sourceStart = start;
      start = end;
      if (!story.fullText.slice(sourceStart, end).trim()) continue;
      units.push({
        ordinal: units.length, chapterId: event.chapterId, paragraphId: event.paragraphId, paragraphIndex,
        segmentIndex: segmentIndex++, sourceStart, sourceEnd: end, label: liveUnitLabel(units.length)
      });
      eventIndexes.push(eventIndex);
    }
    segmentCount.set(event.paragraphId, segmentIndex);
  }

  if (units.length === 0) throw new Error('原文没有可阅读的实时阅读单元。');
  for (const paragraph of story.paragraphs) {
    if (paragraph.text.trim().length === 0) continue;
    if (coveredEnd.get(paragraph.id) !== paragraph.end) {
      throw new Error(`段落 ${paragraph.id} 的原文未完整生成实时阅读单元。`);
    }
  }
  return { units, eventIndexes };
}

function buildScriptFile(story: RenpyStory, units: LiveStoryUnit[]): string {
  const sessionFile = pythonStringLiteral(LIVE_SESSION_FILE);
  const scriptVersion = pythonStringLiteral(LIVE_SCRIPT_VERSION);
  const projectId = pythonStringLiteral(story.projectId);
  const sourceSha256 = pythonStringLiteral(story.sourceSha256);
  const jumpExpression = `("${LIVE_LABEL_PREFIX}%0${LIVE_LABEL_DIGITS}d" % inkscene_start_ordinal)`;

  return [
    '# Generated by 2VN live reader from the immutable original source. Do not edit.',
    `define inkscene_narrator = Character("inkscene_live_speaker()", dynamic=True, who_substitute=False, what_size=${RENPY_DEFAULT_TEXT_SIZE})`,
    '',
    '# The live bridge updates this hook before the first say of each unit.',
    'default inkscene_position = -1',
    'default inkscene_start_ordinal = 0',
    '',
    'init python:',
    '    def inkscene_live_speaker():',
    '        client = getattr(renpy.store, "inkscene_live", None)',
    '        if client is None:',
    '            return None',
    '        speaker, role = client.text_role()',
    '        return (speaker or "未知说话人") if role == "dialogue" else speaker',
    '',
    '    def inkscene_live_read_starting_ordinal(unit_count):',
    '        import json, os',
    '        if unit_count <= 0:',
    '            return 0',
    '        try:',
    `            with open(os.path.join(config.basedir, ${sessionFile}), "r", encoding="utf-8") as session_file:`,
    '                session = json.load(session_file)',
    '        except Exception:',
    '            return 0',
    '        # Ren’Py’s store shadows `dict` with RevertableDict, while json.load',
    '        # returns a plain dict. Duck-typing avoids a false negative here.',
    '        if not hasattr(session, "get"):',
    '            return 0',
    `        if "projectId" in session and session.get("projectId") != ${projectId}:`,
    '            return 0',
    `        if "sourceSha256" in session and session.get("sourceSha256") != ${sourceSha256}:`,
    '            return 0',
    `        if "scriptVersion" in session and session.get("scriptVersion") != ${scriptVersion}:`,
    '            return 0',
    '        ordinal = session.get("startingOrdinal", 0)',
    '        if isinstance(ordinal, bool) or not isinstance(ordinal, int):',
    '            return 0',
    '        return max(0, min(unit_count - 1, ordinal))',
    '',
    'label start:',
    `    $ inkscene_start_ordinal = inkscene_live_read_starting_ordinal(${units.length})`,
    '    $ inkscene_position = inkscene_start_ordinal',
    `    jump expression ${jumpExpression}`,
    '',
    'label inkscene_finish:',
    '    return',
    ''
  ].join('\n');
}

function buildChapterFile(
  chapterKey: string,
  units: LiveStoryUnit[],
  fullText: string,
  allUnits: LiveStoryUnit[]
): string {
  const lines: string[] = [];
  lines.push(`label inkscene_chapter_${chapterKey}:`);
  lines.push(`    jump ${units[0].label}`);

  units.forEach(unit => {
    const next = allUnits[unit.ordinal + 1]?.label ?? 'inkscene_finish';
    lines.push('');
    lines.push(`label ${unit.label}:`);
    lines.push(`    $ inkscene_position = ${unit.ordinal}`);
    lines.push(`    inkscene_narrator ${renpyTextLiteral(fullText.slice(unit.sourceStart, unit.sourceEnd))} id ${unit.label}`);
    lines.push(`    jump ${next}`);
  });
  return `${lines.join('\n')}\n`;
}

function sessionContents(story: RenpyStory, units: LiveStoryUnit[]): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    mode: LIVE_SCRIPT_VERSION,
    scriptVersion: LIVE_SCRIPT_VERSION,
    projectId: story.projectId,
    sourceSha256: story.sourceSha256,
    unitCount: units.length,
    startingOrdinal: 0
  }, null, 2)}\n`;
}

/**
 * Always starts at the first unit cleanly when the session file is absent or
 * belongs to another project/source/script version.
 */
export function createLiveStory(project: Project): LiveStory {
  const story = createRenpyStory(sourceOnlyProject(project), 'text');
  const { units, eventIndexes } = buildUnits(story);

  // Reuse the existing lossless renderer for source.txt and the shared
  // manifest shape, then replace the prose files with the labelled units.
  const baseFiles = renderRenpyFiles(story);
  const manifest = JSON.parse(String(baseFiles.get('source_manifest.json'))) as LiveSourceManifest;
  if (manifest.events.length !== story.events.length) {
    throw new Error('实时阅读单元与原文事件数量不一致。');
  }
  manifest.events = units.map(unit => ({
    ...manifest.events[eventIndexes[unit.ordinal]],
    sequence: unit.ordinal, id: unit.label, label: unit.label, sourceStart: unit.sourceStart, sourceEnd: unit.sourceEnd
  }));
  manifest.live = {
    schemaVersion: 1,
    scriptVersion: LIVE_SCRIPT_VERSION,
    unitCount: units.length,
    sessionFile: LIVE_SESSION_FILE
  };
  manifest.units = units;

  const files = new Map<string, string | Buffer>();
  for (const [file, contents] of baseFiles) {
    if (file === 'game/script.rpy' || file.startsWith('game/chapters/')) continue;
    files.set(file, contents);
  }

  files.set('game/script.rpy', buildScriptFile(story, units));
  for (const chapter of story.chapters) {
    const chapterUnits = units.filter(unit => unit.chapterId === chapter.id);
    // Keep the chapter entry in the manifest usable even for an empty preface.
    const file = `game/chapters/${chapter.key}.rpy`;
    if (chapterUnits.length === 0) {
      const next = units.find(unit => unit.paragraphIndex >= chapter.paragraphEndIdx);
      files.set(file, `label inkscene_chapter_${chapter.key}:\n    jump ${next?.label ?? 'inkscene_finish'}\n`);
      continue;
    }
    files.set(
      file,
      buildChapterFile(chapter.key, chapterUnits, story.fullText, units)
    );
  }
  files.set('source_manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  files.set(LIVE_SESSION_FILE, sessionContents(story, units));

  return { story, units, files };
}
