import React, {useEffect, useRef, useState} from 'react';
import {AccessibilityInfo, Alert, Linking, ScrollView, Share, TouchableOpacity, View, findNodeHandle} from 'react-native';
import {useTranslation} from 'react-i18next';
import {Text} from '../components/AppText';
import {Btn, ToggleRow} from '../components/controls';
import {DragHandle, ReorderLockButton} from '../components/DragHandle';
import {useDragReorder} from '../hooks/useDragReorder';
import {fontScale} from '../theme';
import {useTheme} from '../themeContext';
import {moveInList} from '../utils';
import {announceMove} from '../utils/announce';
import {getPickedFilePath, isPickerCancel, safePick} from '../utils/safePicker';
import {readFileText} from '../utils/fileBytes';
import {MAX_MOD_BYTES, ModError, parseSparkle, readSparkleMeta} from '../mods/sparkleCore';
import type {ModErrorCode, SparkleMeta} from '../mods/sparkleCore';
import {listMods, loadMods, reloadMods, saveMods, setModsEnabled, useModStore} from '../mods/modRuntime';
import type {SavedMod} from '../mods/modRuntime';

const GUIDE_URL = 'https://github.com/ByHanyou/Plural-Star/blob/main/wiki/SparkleScript.md';

const ERROR_KEYS: Record<ModErrorCode, string> = {
  tooBig: 'mods.errTooBig',
  notSparkle: 'mods.errNotSparkle',
  metadata: 'mods.errMetadata',
  syntax: 'mods.errSyntax',
  tooMany: 'mods.errTooMany',
  storage: 'mods.errStorage',
  read: 'mods.errRead',
};

const metaOf = (row: SavedMod): SparkleMeta => {
  try {
    return readSparkleMeta(row.source);
  } catch {
    return {name: row.id, version: '', description: ''};
  }
};

export const ModManagerScreen = () => {
  const T = useTheme();
  const fs = fontScale(T);
  const {t} = useTranslation();
  const enabled = useModStore(s => s.enabled);
  const [rows, setRows] = useState<SavedMod[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reorderOn, setReorderOn] = useState(false);
  const working = useRef(false);
  const moveBtnRefs = useRef<Record<string, View | null>>({});

  const describe = (e: unknown): string => {
    if (e instanceof ModError) return t(ERROR_KEYS[e.code], {error: e.detail});
    return e instanceof Error ? e.message : String(e);
  };

  useEffect(() => {
    loadMods().then(() => setRows(listMods())).catch(e => setError(describe(e)));
  }, []);

  const action = async (work: () => Promise<void>): Promise<void> => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
      setRows(listMods());
    } catch (e) {
      if (!isPickerCancel(e)) setError(describe(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const metas = rows.map(metaOf);

  const moveMod = (from: number, to: number) => {
    action(() => saveMods(current => moveInList(current, from, to)));
  };

  const onDropMod = (_key: string, from: number, to: number) => {
    const moved = moveInList(metas, from, to);
    moveMod(from, to);
    announceMove(to, moved.length, moved[to - 1]?.name, false);
  };
  const {drag, dragging, registerHeight, makeHandlePanHandlers} = useDragReorder({enabled: reorderOn, onDrop: onDropMod});

  const stepMod = (index: number, dir: 1 | -1) => {
    const to = index + dir;
    if (busy || to < 0 || to >= rows.length) return;
    const id = rows[index].id;
    moveMod(index, to);
    announceMove(to, rows.length, metas[to].name, dir === -1);
    setTimeout(() => {
      const node = moveBtnRefs.current[id];
      const tag = node ? findNodeHandle(node) : null;
      if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
    }, 100);
  };

  const saveAndReload = () => {
    action(async () => {
      await saveMods(current => current);
      await reloadMods();
    });
  };

  const importFile = (replaceId?: string): Promise<void> => action(async () => {
    const [res] = await safePick({type: ['*/*']});
    if (!res) return;
    if (res.size != null && res.size > MAX_MOD_BYTES) throw new ModError('tooBig');
    let source: string;
    try {
      source = await readFileText(getPickedFilePath(res), res.uri);
    } catch {
      throw new ModError('read');
    }
    const meta = parseSparkle(source);
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    await saveMods(current => (replaceId
      ? current.map(row => (row.id === replaceId ? {...row, source, enabled: false} : row))
      : [...current, {id, source, enabled: false}]));
    Alert.alert(t('mods.importedTitle'), t('mods.importedMsg', {name: meta.name}));
  });

  const toggleEnabled = () => {
    if (enabled) {
      action(() => setModsEnabled(false));
      return;
    }
    Alert.alert(t('mods.enableTitle'), t('mods.enableMsg'), [
      {text: t('common.cancel'), style: 'cancel'},
      {text: t('mods.enableConfirm'), onPress: () => { action(() => setModsEnabled(true)); }},
    ]);
  };

  const toggleMod = (row: SavedMod) => {
    action(() => saveMods(current => current.map(item => (item.id === row.id ? {...item, enabled: !item.enabled} : item))));
  };

  const editMod = (row: SavedMod, name: string) => {
    Alert.alert(t('mods.editTitle'), t('mods.editMsg'), [
      {text: t('common.cancel'), style: 'cancel'},
      {text: t('mods.shareCode'), onPress: () => { Share.share({message: row.source, title: name}).catch(() => setError(t('mods.errShare'))); }},
      {text: t('mods.importEdited'), onPress: () => { importFile(row.id); }},
    ]);
  };

  const removeMod = (row: SavedMod, name: string) => {
    Alert.alert(t('mods.removeTitle'), t('mods.removeMsg', {name}), [
      {text: t('common.cancel'), style: 'cancel'},
      {text: t('common.remove'), style: 'destructive', onPress: () => { action(() => saveMods(current => current.filter(item => item.id !== row.id))); }},
    ]);
  };

  return (
    <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 16, paddingBottom: 32, gap: 12}} scrollEnabled={!dragging}>
      <Text style={{color: T.dim, fontSize: fs(13)}}>{t('mods.intro')}</Text>
      <ToggleRow label={t('mods.enable')} desc={t('mods.enableDesc')} value={enabled} disabled={busy} onToggle={toggleEnabled} />
      {rows.length > 1 && (
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
          <Text style={{flex: 1, color: T.dim, fontSize: fs(12)}}>{t('mods.loadOrder')}</Text>
          <ReorderLockButton on={reorderOn} onToggle={() => setReorderOn(v => !v)} />
        </View>
      )}
      {rows.length > 0 && <Btn disabled={busy || !enabled} onPress={saveAndReload}>{t('mods.saveReload')}</Btn>}
      {rows.map((row, i) => {
        const meta = metas[i];
        const first = i === 0;
        const last = i === rows.length - 1;
        return (
          <View
            key={row.id}
            onLayout={e => registerHeight(row.id, e.nativeEvent.layout.height + 12)}
            style={{
              flexDirection: 'row',
              gap: 10,
              backgroundColor: T.card,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: dragging && drag.key !== row.id && drag.target === i ? T.accent : T.border,
              padding: 12,
              ...(drag.key === row.id ? {transform: [{translateY: drag.dy}], zIndex: 10, elevation: 6} : null),
            }}>
            {rows.length > 1 && (
              <>
                <DragHandle active={reorderOn} panHandlers={makeHandlePanHandlers(row.id, () => rows.map(r => r.id))} name={meta.name}
                  position={i + 1} count={rows.length} onStep={dir => stepMod(i, dir)} />
                <View style={{alignItems: 'center', justifyContent: 'center', gap: 2}}>
                  <TouchableOpacity
                    ref={el => { moveBtnRefs.current[row.id] = el; }}
                    onPress={() => stepMod(i, -1)}
                    disabled={busy || first}
                    hitSlop={{top: 10, bottom: 6, left: 12, right: 12}}
                    activeOpacity={0.6}
                    accessibilityRole="button"
                    accessibilityLabel={first ? t('members.moveUpItem', {name: meta.name}) : `${t('members.moveUpItem', {name: meta.name})}, ${t('members.moveAbove', {name: metas[i - 1].name})}`}
                    accessibilityState={{disabled: busy || first}}
                    style={{padding: 3}}>
                    <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{fontSize: fs(14), color: first ? T.border : T.muted, lineHeight: fs(14)}}>▲</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => stepMod(i, 1)}
                    disabled={busy || last}
                    hitSlop={{top: 6, bottom: 10, left: 12, right: 12}}
                    activeOpacity={0.6}
                    accessibilityRole="button"
                    accessibilityLabel={last ? t('members.moveDownItem', {name: meta.name}) : `${t('members.moveDownItem', {name: meta.name})}, ${t('members.moveBelow', {name: metas[i + 1].name})}`}
                    accessibilityState={{disabled: busy || last}}
                    style={{padding: 3}}>
                    <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{fontSize: fs(14), color: last ? T.border : T.muted, lineHeight: fs(14)}}>▼</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
            <View style={{flex: 1, gap: 6}}>
              <ToggleRow label={meta.name} desc={`${meta.version} · ${meta.description || t('mods.noDescription')}`} value={row.enabled} disabled={busy || !enabled} onToggle={() => toggleMod(row)} />
              <Btn variant="ghost" disabled={busy} onPress={() => editMod(row, meta.name)}>{t('common.edit')}</Btn>
              <Btn variant="ghost" disabled={busy} onPress={() => removeMod(row, meta.name)}>{t('common.remove')}</Btn>
            </View>
          </View>
        );
      })}
      <Btn variant="ghost" disabled={busy} onPress={() => Alert.alert(t('mods.newTitle'), t('mods.newMsg'))}>{t('mods.newMod')}</Btn>
      <Btn variant="ghost" disabled={busy} onPress={() => { importFile(); }}>{t('mods.import')}</Btn>
      <Btn variant="ghost" onPress={() => { Linking.openURL(GUIDE_URL).catch(() => setError(t('mods.errGuide'))); }}>{t('mods.guide')}</Btn>
      {!!error && <Text accessibilityRole="alert" style={{color: T.danger, fontSize: fs(13)}}>{error}</Text>}
    </ScrollView>
  );
};
