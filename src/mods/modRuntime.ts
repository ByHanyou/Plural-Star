import React from 'react';
import * as ReactNative from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ReactNativeBlobUtil from 'react-native-blob-util';
import {create} from 'zustand';
import {useAppStore} from '../store/appStore';
import i18n from '../i18n/i18n';
import {logError} from '../utils/log';
import {MAX_MODS, ModError, parseSparkle, readSparkleMeta, sparkleCss} from './sparkleCore';

export type SavedMod = {id: string; source: string; enabled: boolean};
export type ModWrapper = {id: string; component: React.ComponentType<{children?: React.ReactNode}>};

type ModState = {enabled: boolean; wrappers: ModWrapper[]};
type ActiveMod = {source: string; dispose: (() => void)[]};

export const useModStore = create<ModState>(() => ({enabled: false, wrappers: []}));

const MODS_KEY = 'ps.mods';
const ENABLED_KEY = 'ps.modsEnabled';
const BOOT_KEY = 'ps.modBoot';
const ID_PATTERN = /^[a-z0-9-]{1,80}$/;

let records: SavedMod[] = [];
let loading: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();
let runs: Promise<void> = Promise.resolve();
let started = false;
let crashed: string | null = null;
const active = new Map<string, ActiveMod>();

const modName = (row: SavedMod): string => {
  try {
    return readSparkleMeta(row.source).name;
  } catch {
    return row.id;
  }
};

const byLoadOrder = (list: ModWrapper[]): ModWrapper[] => {
  const rank = new Map(records.map((r, i) => [r.id, i]));
  const last = records.length;
  return list
    .map((wrapper, i) => ({wrapper, i}))
    .sort((a, b) => (rank.get(a.wrapper.id) ?? last) - (rank.get(b.wrapper.id) ?? last) || a.i - b.i)
    .map(item => item.wrapper);
};

const stop = (id: string): void => {
  const entry = active.get(id);
  if (!entry) return;
  active.delete(id);
  for (const dispose of entry.dispose.reverse()) {
    try {
      dispose();
    } catch (e) {
      logError('mods', e);
    }
  }
  useModStore.setState(s => ({wrappers: s.wrappers.filter(w => w.id !== id)}));
};

const run = (row: SavedMod): void => {
  const entry: ActiveMod = {source: row.source, dispose: []};
  active.set(row.id, entry);
  const api = {
    React,
    ReactNative,
    storage: AsyncStorage,
    files: ReactNativeBlobUtil,
    store: useAppStore,
    fetch: globalThis.fetch,
    css: sparkleCss,
    wrapApp(component: ModWrapper['component']) {
      if (active.get(row.id) !== entry) return;
      if (!component || (typeof component !== 'function' && typeof component !== 'object')) throw new Error('Expected a React component.');
      useModStore.setState(s => ({wrappers: byLoadOrder([...s.wrappers, {id: row.id, component}])}));
    },
    onDispose(callback: () => void) {
      if (typeof callback !== 'function') throw new Error('Expected a cleanup function.');
      if (active.get(row.id) === entry) entry.dispose.push(callback);
      else callback();
    },
  };
  try {
    new Function('api', row.source)(api);
  } catch (e) {
    stop(row.id);
    ReactNative.Alert.alert(modName(row), i18n.t('mods.failed', {error: String(e)}));
  }
};

const reconcile = (): Promise<void> => {
  runs = runs.then(async () => {
    const enabled = useModStore.getState().enabled;
    for (const [id, entry] of [...active]) {
      if (!enabled || !records.some(r => r.id === id && r.enabled && r.source === entry.source)) stop(id);
    }
    if (!enabled || !started) return;
    for (const row of records) {
      if (!row.enabled || active.has(row.id)) continue;
      await AsyncStorage.setItem(BOOT_KEY, row.id);
      run(row);
      await AsyncStorage.removeItem(BOOT_KEY);
    }
  }).catch(e => logError('mods', e));
  return runs;
};

export const loadMods = (): Promise<void> => {
  if (!loading) {
    loading = (async () => {
      const [raw, flag, boot] = await Promise.all([AsyncStorage.getItem(MODS_KEY), AsyncStorage.getItem(ENABLED_KEY), AsyncStorage.getItem(BOOT_KEY)]);
      let data: unknown = [];
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          throw new ModError('storage');
        }
      }
      if (!Array.isArray(data) || data.length > MAX_MODS) throw new ModError('storage');
      const seen = new Set<string>();
      let next: SavedMod[] = data.map((item: unknown) => {
        const row = item as Partial<SavedMod> | null;
        if (!row || typeof row.id !== 'string' || !ID_PATTERN.test(row.id) || seen.has(row.id) || typeof row.source !== 'string' || typeof row.enabled !== 'boolean') throw new ModError('storage');
        seen.add(row.id);
        readSparkleMeta(row.source);
        return {id: row.id, source: row.source, enabled: row.enabled};
      });
      if (boot) {
        const hit = next.find(r => r.id === boot);
        if (hit?.enabled) {
          crashed = modName(hit);
          next = next.map(r => (r.id === boot ? {...r, enabled: false} : r));
          await AsyncStorage.setItem(MODS_KEY, JSON.stringify(next));
        }
        await AsyncStorage.removeItem(BOOT_KEY);
      }
      records = next;
      useModStore.setState({enabled: flag === 'true'});
    })().catch(e => {
      loading = undefined;
      throw e;
    });
  }
  return loading;
};

export const listMods = (): SavedMod[] => records.map(r => ({...r}));

export const saveMods = (update: (current: SavedMod[]) => SavedMod[]): Promise<void> => {
  const task = writes.then(async () => {
    await loadMods();
    const known = new Set(records.map(r => r.source));
    const next = update(listMods());
    if (next.length > MAX_MODS) throw new ModError('tooMany');
    const ids = new Set<string>();
    for (const row of next) {
      if (!ID_PATTERN.test(row.id) || ids.has(row.id) || typeof row.enabled !== 'boolean') throw new ModError('storage');
      ids.add(row.id);
      if (known.has(row.source)) readSparkleMeta(row.source);
      else parseSparkle(row.source);
    }
    await AsyncStorage.setItem(MODS_KEY, JSON.stringify(next));
    records = next;
    await reconcile();
  });
  writes = task.catch(() => undefined);
  return task;
};

export const setModsEnabled = async (value: boolean): Promise<void> => {
  await loadMods();
  await AsyncStorage.setItem(ENABLED_KEY, value ? 'true' : 'false');
  useModStore.setState({enabled: value});
  await reconcile();
};

export const startMods = async (): Promise<void> => {
  if (started) return;
  try {
    await loadMods();
  } catch (e) {
    logError('mods', e);
    return;
  }
  if (started) return;
  started = true;
  if (crashed) {
    ReactNative.Alert.alert(crashed, i18n.t('mods.crashedOff'));
    crashed = null;
  }
  await reconcile();
};

export const reloadMods = (): Promise<void> => {
  runs = runs.then(() => {
    for (const id of [...active.keys()]) stop(id);
  }).catch(e => logError('mods', e));
  return reconcile();
};

export const turnOffModsAfterCrash = (): void => {
  if (active.size === 0) return;
  setModsEnabled(false)
    .then(() => ReactNative.Alert.alert('SparkleScript', i18n.t('mods.renderOff')))
    .catch(e => logError('mods', e));
};

export const resetMods = (): void => {
  records = [];
  loading = undefined;
  started = false;
  crashed = null;
  for (const id of [...active.keys()]) stop(id);
  useModStore.setState({enabled: false, wrappers: []});
};
