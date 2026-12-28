import { useCallback, useRef, useState } from 'react';
import { prepareCheckpoint, type AssetIndex, type WorkEntry } from '@shared/checkpoint';
import { projectInstance } from '@shared/reading-progress';
import type { RecentProject } from '@shared/bookshelf';
import type { Project } from '@shared/schema';

export function useBookshelf(setError: (message: string) => void) {
  const [lastReader, setLastReader] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [shelfLoaded,setShelfLoaded] = useState(!window.inkscene?.listRecentProjects);
  const [snapshots, setSnapshots] = useState<WorkEntry[]>([]);
  const pending = useRef(new Map<string, Project>());
  const writing = useRef(false);
  const cache = useRef<(AssetIndex & { instance: string }) | undefined>();
  const generation = useRef(0);

  const refreshBookshelf = useCallback(async () => {
    if (!window.inkscene?.listRecentProjects) return;
    const version = ++generation.current;
    const [result, drafts, last] = await Promise.all([
      window.inkscene.listRecentProjects().catch(() => null), window.inkscene.listWork?.().catch(() => null),
      window.inkscene.lastReaderKey?.().catch(() => null)
    ]);
    if (version !== generation.current) return;
    setShelfLoaded(true);
    if (last?.ok) setLastReader(last.data);
    if (result?.ok) setRecentProjects(result.data);
    if (drafts?.ok) setSnapshots(current => {
      const entries = new Map(drafts.data.map(entry => [entry.key, entry]));
      for (const entry of current) if ((entries.get(entry.key)?.updatedAt ?? '') < entry.updatedAt) entries.set(entry.key, entry);
      return Array.from(entries.values()).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }, []);

  const checkpoint = useCallback(async (next: Project) => {
    if (!window.inkscene?.checkpointChanges || !next.readingMode || next.readingMode === 'text') return;
    pending.current.set(projectInstance(next), next);
    if (writing.current) return;
    writing.current = true;
    try {
      while (pending.current.size) {
        const [instance, item] = pending.current.entries().next().value!;
        pending.current.delete(instance);
        try {
          let batch = prepareCheckpoint(item, cache.current?.instance === instance ? cache.current : undefined);
          let result = await window.inkscene.checkpointChanges(batch.transfer);
          if (result.ok && !result.data) {
            batch = prepareCheckpoint(item);
            result = await window.inkscene.checkpointChanges(batch.transfer);
          }
          if (!result.ok) throw new Error(result.error);
          if (!result.data) throw new Error('恢复点索引失效');
          const { token, ...entry } = result.data;
          cache.current = { instance, token, ids: batch.ids };
          setSnapshots(entries => [entry, ...entries.filter(old => old.key !== entry.key)]);
        } catch (error) {
          cache.current = undefined;
          setError('保存任务恢复点失败，请手动保存。' + String(error));
        }
      }
    } finally { writing.current = false; }
  }, [setError]);
  const unlinked = snapshots.filter(entry => !recentProjects.some(book => book.recoveryKey === entry.key));
  const orphanReader = !!lastReader && !recentProjects.some(book => book.recoveryKey === lastReader);
  return { orphanReader, unlinked, snapshots, setSnapshots, recentProjects, refreshBookshelf, checkpoint, shelfLoaded };
}
