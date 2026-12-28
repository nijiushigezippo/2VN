import { readingPercent } from './reading-progress';
import type { Project } from './schema';

export interface BookSummary {
  seriesRank?: number;
  series?: import('./schema').SeriesInfo;
  started?: boolean;
  readingMode?: Project['readingMode'];
  title: string;
  chapter: string;
  progress: number;
}

export interface RecentProject extends BookSummary {
  id: string;
  filePath: string;
  recoveryKey?: string;
  /** Last actual read, independent of where a save or edit puts this entry in the shelf. */
  lastReadAt?: string;
  position?: Project['readingProgress'];
}

export function summarizeBook(project: Project): BookSummary {
  const { chapters, paragraphs, title } = project.novel;
  const last = Math.max(0, paragraphs.length - 1);
  const position = Math.min(last, Math.max(0, project.readingProgress.paragraphIdx));
  const chapter = chapters.find(item => item.paragraphStartIdx <= position && item.paragraphEndIdx > position);
  const started = position > 0 || !!project.readingProgress.timestamp;
  const progress = readingPercent(project);
  const bookTitle = title || project.name;
  const location = chapter?.title && chapter.title !== bookTitle ? chapter.title : started ? `第 ${position + 1} 段` : '';
  const series = project.series;
  return { ...(series && {series:{id:series.id,title:series.title,volume:series.volume}}), title: bookTitle, chapter: location, progress, ...(started && progress === 0 ? {started:true} : {}), ...(project.readingMode && { readingMode: project.readingMode }) };
}
