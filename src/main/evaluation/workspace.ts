import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { nativeImage } from 'electron';
import { GoldCaseSchema, PortraitReviewSchema, QualityReportSchema, type QualityObservations,
  type QualityReport, type QualityReportSummary } from '../../shared/quality-evaluation';
import type { Project } from '../../shared/schema';
import { aggregateQualityMetrics, evaluateProject, makeQualityReport } from './evaluator';
import baseline from '../../../tests/evaluation/reports/baseline-v0.3.0.json';

const baselineReport = QualityReportSchema.parse(baseline);
const reportId = QualityReportSchema.shape.id;
const maxFileBytes = 24 * 1024 * 1024;
const summaryOf = ({ id, title, appVersion, createdAt, private: isPrivate }: QualityReport): QualityReportSummary =>
  ({ id, title, appVersion, createdAt, private: isPrivate });

export class QualityWorkspace {
  constructor(private readonly directory: string) {}

  private file(id: unknown) {
    return path.join(this.directory, reportId.parse(id) + '.json');
  }

  async list() {
    const filenames = await fs.readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return [] as string[];
    });
    const summaries = [summaryOf(baselineReport)];
    for (const name of filenames) {
      if (!/^[a-zA-Z0-9-]{1,100}\.json$/.test(name)) continue;
      try { summaries.push(summaryOf(await this.readFile(path.join(this.directory, name)))); }
      catch { /* A partial or invalid external file does not hide the valid history. */ }
    }
    return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async readFile(file: string) {
    const input = await fs.open(file, 'r');
    try {
      const stat = await input.stat();
      if (!stat.isFile() || stat.size > maxFileBytes) throw new Error('质量报告超出 24 MiB 或不是文件。');
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await input.read(bytes, 0, bytes.length, 0);
      return QualityReportSchema.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '')));
    } finally { await input.close(); }
  }

  read(id: unknown) {
    return id === baselineReport.id ? baselineReport : this.readFile(this.file(id));
  }

  private async save(data: QualityReport) {
    const report = QualityReportSchema.parse(data);
    await fs.mkdir(this.directory, { recursive: true });
    const file = this.file(report.id);
    const temporary = file + '.tmp';
    const json = JSON.stringify(report);
    if (Buffer.byteLength(json) > maxFileBytes) throw new Error('质量报告超出 24 MiB。');
    await fs.writeFile(temporary, json, { encoding: 'utf8', flag: 'wx' });
    try { await fs.rename(temporary, file); } finally { await fs.unlink(temporary).catch(() => undefined); }
    return report;
  }

  async import(file: string) {
    const report = await this.readFile(file);
    return this.save({ ...report, id: randomUUID() });
  }

  async snapshot(project: Project, observations?: QualityObservations) {
    const index = Math.max(0, Math.min(project.novel.paragraphs.length - 1, project.readingProgress.paragraphIdx));
    const range: [number, number] = [Math.max(0, index - 6), Math.min(project.novel.paragraphs.length, index + 17)];
    const gold = GoldCaseSchema.parse({ id: project.id, title: project.name, source: project.novel.fullText });
    const validImage = (bytes: Buffer) => {
      const image = nativeImage.createFromBuffer(bytes);
      const { width, height } = image.getSize();
      return image.isEmpty() || width > 8192 || height > 8192 ? null : { width, height };
    };
    const sample = await evaluateProject(project, gold, {
      mode: 'saved-snapshot', range, observations, validateImage: validImage,
      previewImage: bytes => {
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) return undefined;
        const { width, height } = image.getSize();
        if (width > 8192 || height > 8192) return undefined;
        const thumbnail = image.resize(width >= height ? { width: Math.min(width, 340) } : { height: Math.min(height, 340) });
        return 'data:image/jpeg;base64,' + thumbnail.toJPEG(73).toString('base64');
      }
    });
    const report = makeQualityReport(gold.title, [gold], [sample], { mode: 'desktop-snapshot', range }, true, [
      `本地快照诊断涵盖 p-${range[0]} 至 p-${range[1] - 1}。原文硬校验覆盖全书。`,
      '未附人工金标的语义指标显示未评测。缩略图为本次选中的文件预览，原生 Ren’Py 画面需要独立观察。'
    ]);
    return this.save({ ...report, id: randomUUID() });
  }

  async review(id: unknown, sampleId: unknown, input: unknown) {
    const report = await this.read(id);
    const review = PortraitReviewSchema.parse(input);
    const sample = report.samples.find(item => item.id === sampleId);
    if (!sample || !sample.portraits.some(pair => pair.characterId === review.characterId &&
        pair.baseline === review.baseline && pair.candidate === review.candidate)) {
      throw new Error('立绘已变化或不存在于这份报告。');
    }
    const matches = (item: typeof review) => item.characterId === review.characterId &&
      item.baseline === review.baseline && item.candidate === review.candidate;
    const reviews = [...sample.portraitReviews.filter(item => !matches(item)), review];
    const axes = reviews.map(item => Object.values(item.axes));
    const numerator = axes.filter(items => items.every(value => value === 'match')).length;
    const denominator = axes.filter(items => items.every(value => value !== 'unknown') || items.includes('mismatch')).length;
    const issues = sample.issues.filter(issue => issue.code !== 'CHARACTER_DRIFT');
    for (const item of reviews) if (Object.values(item.axes).includes('mismatch')) issues.push({
      code: 'CHARACTER_DRIFT', projectId: sample.projectId ?? sample.id, paragraphId: null, unitId: null, stage: 'manual/portrait',
      expected: '同一人物的基准与重画一致', actual: item.note, evidence: null, assetIds: [item.characterId],
      reason: '人工并排审核发现冲突。', replayable: false
    });
    const updated = { ...sample, issues, portraitReviews: reviews, metrics: { ...sample.metrics, portraitConsistency: {
      unit: 'ratio' as const, numerator, denominator, value: denominator ? numerator / denominator : null
    } } };
    const samples = report.samples.map(item => item === sample ? updated : item);
    return this.save({ ...report, id: randomUUID(), createdAt: new Date().toISOString(),
      title: report.title.replace(/ · 立绘复核$/, '') + ' · 立绘复核', samples, metrics: aggregateQualityMetrics(samples) });
  }
}
