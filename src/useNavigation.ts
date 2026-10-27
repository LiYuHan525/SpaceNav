import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { createInitialData } from './model.js';
import { cmiiBookmarks } from './data.js';
import type { Folder, Group, NavData, Space } from './data.js';
import { initializeNavigation, loadNavigation, subscribeNavigation, transactNavigation } from './storage.js';

type NavigationUpdate = (current: NavData) => NavData;

function ensureCmiiSpace(data: NavData): NavData {
  if (data.spaces.some(s => s.id === 'cmii') || data.tombstones?.some(t => t.id === 'cmii')) {
    return data;
  }
  const cmiiSpace: Space = { id: 'cmii', name: 'CMII', icon: 'work' };
  const cmiiFolder: Folder = { id: 'cmii-secondary-platform', spaceId: 'cmii', name: '二级平台' };
  const cmiiGroup: Group = {
    id: 'cmii-group-secondary-platform',
    spaceId: 'cmii',
    folderId: 'cmii-secondary-platform',
    name: '二级平台',
    order: 0,
    collapsed: false,
    view: 'inherit',
    createdAt: 1730000000000,
    updatedAt: 1730000000000,
  };
  return {
    ...data,
    spaces: [cmiiSpace, ...data.spaces],
    folders: [cmiiFolder, ...data.folders],
    groups: [cmiiGroup, ...data.groups],
    bookmarks: [...cmiiBookmarks, ...data.bookmarks],
    preferences: {
      ...data.preferences,
      spaceId: 'cmii',
      selectedFolders: {
        ...data.preferences.selectedFolders,
        cmii: 'cmii-secondary-platform',
      },
    },
  };
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function applyUpdates(base: NavData, updates: NavigationUpdate[]): NavData {
  return updates.reduce((value, update) => update(value), base);
}

export function useNavigation() {
  const [data, setDataState] = useState<NavData>(createInitialData);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const dataRef = useRef(data);
  const readyRef = useRef(false);
  const initialized = useRef(false);
  const initialization = useRef<Promise<NavData> | null>(null);
  const pending = useRef<NavigationUpdate[]>([]);
  const flushing = useRef(false);
  const refreshRequested = useRef(false);
  const flushRef = useRef<() => void>(() => {});
  const refreshRef = useRef<() => void>(() => {});

  const flushPending = useCallback(async () => {
    if (!readyRef.current || flushing.current || pending.current.length === 0) return;
    flushing.current = true;
    setDirty(true);

    while (pending.current.length > 0) {
      const update = pending.current[0];
      let saved: NavData;
      try {
        saved = await transactNavigation(update, { skipUnchanged: true });
      } catch (reason) {
        setError('保存失败：' + message(reason) + '。更改仍保留在本页，请重试。');
        setDirty(true);
        break;
      }

      const previousOptimistic = dataRef.current;
      pending.current.shift();
      try {
        dataRef.current = applyUpdates(saved, pending.current);
      } catch (reason) {
        dataRef.current = previousOptimistic;
        setDataState(previousOptimistic);
        setError('同步后续更改失败：' + message(reason) + '。更改仍保留在本页，请重试。');
        setDirty(true);
        break;
      }
      setDataState(dataRef.current);
      setDirty(pending.current.length > 0);
      setError('');
    }

    flushing.current = false;
    if (pending.current.length === 0 && refreshRequested.current) {
      refreshRequested.current = false;
      refreshRef.current();
    }
  }, []);

  flushRef.current = () => { void flushPending(); };

  const setData = useCallback<Dispatch<SetStateAction<NavData>>>((action) => {
    const update: NavigationUpdate = typeof action === 'function'
      ? action as NavigationUpdate
      : () => action;
    let next: NavData;
    try {
      next = update(dataRef.current);
    } catch (reason) {
      setError('更新失败：' + message(reason));
      throw reason;
    }

    if (next === dataRef.current) return;
    dataRef.current = next;
    pending.current.push(update);
    setDataState(next);
    setDirty(true);
    setError('');
    if (readyRef.current) flushRef.current();
  }, []);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let reading = false;
    let reread = false;

    const refresh = () => {
      generation += 1;
      if (pending.current.length > 0 || flushing.current) {
        refreshRequested.current = true;
        return;
      }
      if (reading) {
        reread = true;
        return;
      }

      reading = true;
      const run = async () => {
        do {
          reread = false;
          const requestedGeneration = generation;
          try {
            let loaded: NavData;
            if (initialized.current) {
              loaded = await loadNavigation();
            } else {
              if (!initialization.current) {
                const request = initializeNavigation();
                initialization.current = request;
                void request.then(
                  () => {
                    initialized.current = true;
                    if (initialization.current === request) initialization.current = null;
                  },
                  () => {
                    if (initialization.current === request) initialization.current = null;
                  },
                );
              }
              loaded = await initialization.current;
            }
            const seeded = ensureCmiiSpace(loaded);
            if (seeded !== loaded) {
              loaded = await transactNavigation(ensureCmiiSpace, { skipUnchanged: true });
            }
            if (!active) return;
            if (generation !== requestedGeneration) {
              reread = true;
              continue;
            }
            dataRef.current = applyUpdates(loaded, pending.current);
            setDataState(dataRef.current);
            readyRef.current = true;
            setReady(true);
            setDirty(pending.current.length > 0);
            setError('');
            if (pending.current.length > 0) flushRef.current();
          } catch (reason) {
            if (active) setError(message(reason));
          }
        } while (active && reread);
        reading = false;
      };
      void run();
    };

    refreshRef.current = refresh;
    const unsubscribe = subscribeNavigation(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (pending.current.length > 0 || flushing.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const retry = useCallback(() => {
    setError('');
    if (readyRef.current && pending.current.length > 0) flushRef.current();
    else refreshRef.current();
  }, []);

  const discardPending = useCallback(() => {
    if (flushing.current) return;
    pending.current = [];
    refreshRequested.current = false;
    setDirty(false);
    setError('');
    refreshRef.current();
  }, []);

  return { data, setData, ready, error, dirty, retry, discardPending };
}
