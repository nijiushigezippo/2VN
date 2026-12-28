import React, { useEffect, useState } from 'react';
import type { ReadingPreparationProgress } from '@shared/bridge';

export function PreparationTiming({ progress }: { progress: ReadingPreparationProgress | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!progress?.startedAt) return null;
  const elapsed = Math.max(0, Math.floor((now - progress.startedAt) / 1000));
  return <div className="muted" aria-live="off">
    本次已用 {elapsed} 秒 · 已发出 {progress.requests ?? 0} 次文本请求
    {progress.remainingMs ? ` · 按已完成窗口估算，全文剩余分析约 ${Math.ceil(progress.remainingMs / 60000)} 分钟`
      : ' · 首窗完成后估算剩余时间'}
  </div>;
}
