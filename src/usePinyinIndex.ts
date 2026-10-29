import { useEffect, useState } from 'react';
import type { Bookmark } from './data.js';
import type { BookmarkSearchIndex } from './pinyinIndex.js';
import { refreshPinyinIndex, subscribePinyinIndex } from './pinyinIndexStorage.js';

export function usePinyinIndex(bookmarks: readonly Bookmark[], ready: boolean): BookmarkSearchIndex {
  const [index, setIndex] = useState<BookmarkSearchIndex>(new Map());
  useEffect(() => {
    if (!ready) return;
    let active = true, running = false, queued = false;
    const refresh = async () => {
      if (!active) return;
      if (running) { queued = true; return; }
      running = true;
      try {
        await refreshPinyinIndex(bookmarks, value => { if (active) setIndex(value); });
      } catch { /* Cache failure never blocks literal/URL/Tag search or changes NavData. */ }
      finally {
        running = false;
        if (active && queued) { queued = false; void refresh(); }
      }
    };
    const wake = () => { void refresh(); };
    const unsubscribe = subscribePinyinIndex(wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    wake();
    return () => { active = false; unsubscribe(); window.removeEventListener('focus', wake); window.removeEventListener('online', wake); };
  }, [bookmarks, ready]);
  return index;
}
