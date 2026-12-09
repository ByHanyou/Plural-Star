import {Alert} from 'react-native';
import {importNameKey} from './importNames';
import {ImportUserError, importErrorText} from './importError';
import {Member, MemberGroup, JournalEntry, ChatChannel, ChatCategory, ChatMessage, MemberPoll, NoteboardEntry, CustomFieldDef, CustomFieldType, CustomFieldValue, Relationship, RelationshipTypeDef, AppSettings, pushTo, withFieldValue, uid} from '../utils';
import {allRelationshipTypes, findDuplicateRelationship, upsertRelationshipType} from '../utils/relationships';
import {DEFAULT_MOODS} from '../utils/moods';
import {store, KEYS, chatMsgKey} from '../storage';
import {stampSettings} from '../sync/settingsMerge';
import {openZipFile, zipText} from './zipReader';
import type {ZipReader} from './zipReader';
import {encodeBase64} from '../network/bytes';
import {saveAvatar, saveBannerFromBase64, saveBioImage} from '../utils/mediaUtils';
import {rawBase64, sniffImageExt} from '../utils/mediaFiles';
import {parallelMap} from '../utils/concurrency';
import {safePick, isPickerCancel, getPickedFilePath} from '../utils/safePicker';
import {readFileText, readFileBase64} from '../utils/fileBytes';
import {mergeForeignMember, normHex, msOf, finalizeMemberReplace, convertPluralSpaceFronts, normalizeOpenPlural, isOpenPluralSystem, isPluralSpaceExport, getStoredList, getStoredMembers, mergeMediaIntoMembers, chatSig, journalSig, mergePluralSpaceExports, pluralSpaceMoodNames} from './convert';
import {confirmImport} from './confirm';
import {isImportStopped} from './progress';
import {applyImportedHistory, downloadAvatarsTo} from './restoreCommon';
import {asArray} from './formats';
import type {PsExport, PsRef, PsFieldValue, PsFieldDef, PsGroup, PsJournalEntry, PsChannel, PsMessage, PsPoll, PsPollOption, PsRelationship, PsRelationshipType, PsNoteboardPost, PsMood} from './formats';
import type {ExtImportCtx} from './preview';
import {log, logError} from '../utils/log';

const PS_FIELD_TYPE = new Map<string, CustomFieldType>([['text', 'text'], ['number', 'number'], ['boolean', 'toggle'], ['toggle', 'toggle'], ['date', 'date'], ['color', 'color'], ['markdown', 'markdown']]);

const nameKey = (v: unknown): string => String(v || '').trim().toLowerCase();

export type PluralSpaceCtx = Omit<ExtImportCtx, 'setImportSource'> & {
  psZip: ZipReader | null;
  psAvatarIndex: Map<string, string> | null;
  setPsAvatarIndex: (index: Map<string, string> | null) => void;
  setPsZip: (zip: ZipReader | null) => void;
  setRestoreProgress: (label: string) => void;
};

const readZipExport = async (zip: ZipReader, t: ExtImportCtx['t']): Promise<PsExport | null> => {
  const opNames = zip.names.filter(n => /(^|\/)(openplural|pluralport)\.json$/i.test(n));
  if (opNames.length > 0) {
    const systems: {data: PsExport; name: string}[] = [];
    for (const entry of opNames) {
      try {
        const root: unknown = JSON.parse((await zipText(zip, entry)) || '');
        const data = normalizeOpenPlural(root, entry.replace(/[^/]*$/, ''));
        if (data) systems.push({data, name: String(data.system?.name || '').trim() || t('share.systemN', {n: systems.length + 1})});
      } catch (e) { log.debug('import', e); }
    }
    return mergePluralSpaceExports(systems);
  }
  const dataName = zip.names.find(n => /(^|\/)data\.json$/i.test(n));
  if (!dataName) return null;
  try {
    const data: unknown = JSON.parse((await zipText(zip, dataName)) || '');
    return isPluralSpaceExport(data) ? data : null;
  } catch (e) {
    log.debug('import', e);
    return null;
  }
};

export const handlePluralSpacePick = async (ctx: PluralSpaceCtx) => {
  const {setRestoreError, setExtPreview, setImportStatus, setImportMsg, setPsAvatarIndex, setPsZip, t} = ctx;
  setRestoreError(''); setExtPreview(null); setImportStatus('idle'); setImportMsg(''); setPsAvatarIndex(null); setPsZip(null);
  try {
    const [res] = await safePick({type: ['application/json', 'application/zip', 'text/plain']});
    if (!res) return;
    const path = getPickedFilePath(res);
    const isZip = /\.zip$/i.test(res.name || '') || /\.zip$/i.test(path);
    let parsed: PsExport | null = null;
    if (isZip) {
      const zip = await openZipFile(path, res.uri);
      parsed = await readZipExport(zip, t);
      if (!parsed) throw new ImportUserError(t('share.psNotExport'));
      setPsZip(zip);
    } else {
      const raw = await readFileText(path, res.uri);
      let json: unknown;
      try { json = JSON.parse(raw); } catch { throw new ImportUserError(t('share.psNotExport')); }
      if (isOpenPluralSystem(json)) parsed = normalizeOpenPlural(json);
      else if (isPluralSpaceExport(json)) parsed = json;
    }
    if (!parsed) throw new ImportUserError(t('share.psNotExport'));
    setExtPreview({
      source: 'pluralspace',
      system: parsed.system,
      members: parsed.members,
      switches: parsed.fronts,
      customFields: asArray<PsFieldDef>(parsed.custom_fields),
      groups: asArray<PsGroup>(parsed.member_groups),
      journal: asArray<PsJournalEntry>(parsed.journal_entries),
      chat: asArray<PsChannel>(parsed.chat_channels),
      polls: asArray<PsPoll>(parsed.polls),
      relationshipTypes: asArray<PsRelationshipType>(parsed.relationship_types),
      relationships: asArray<PsRelationship>(parsed.relationships),
      noteboards: asArray<PsNoteboardPost>(parsed.noteboards),
      moods: asArray<PsMood>(parsed.moods),
      extraSystems: asArray<{name: string; member_ids: unknown[]}>(parsed.extra_systems),
    });
  } catch (e) { if (!isPickerCancel(e)) Alert.alert(t('share.importFailed'), importErrorText(e, t)); }
};

export const handlePluralSpaceConfirm = (ctx: PluralSpaceCtx) => {
  const {extPreview, extSel, importMode, system, psZip, t, setRestoreProgress, setPsAvatarIndex, setImportStatus, setImportMsg, setExtPreview, onDataImported} = ctx;
  if (!extPreview || extPreview.source !== 'pluralspace') return;
  confirmImport(t, importMode, async () => {
    try {
      const psMembers = extPreview.members;
      const psFronts = extPreview.switches;
      const psFieldDefs = extPreview.customFields;
      const psGroups = extPreview.groups;
      const psJournal = extPreview.journal;
      const psChat = extPreview.chat;
      const psPolls = extPreview.polls;
      const psRelTypes = extPreview.relationshipTypes;
      const psRelationships = extPreview.relationships;
      const psNoteboards = extPreview.noteboards;
      const psMoods = extPreview.moods;

      const zipBase64 = async (entry: unknown): Promise<string | null> => {
        if (!psZip || !entry) return null;
        const bytes = await psZip.read(String(entry)).catch(e => { logError('import', e); return undefined; });
        return bytes && bytes.length > 0 ? encodeBase64(bytes) : null;
      };

      const updateSettings = async (change: (cur: AppSettings) => AppSettings | null) => {
        const cur = await store.get<AppSettings>(KEYS.settings);
        if (!cur) return;
        const next = change(cur);
        if (next) await store.set(KEYS.settings, stampSettings(cur, next));
      };

      if (extSel.system) {
        let next = {...system};
        let changed = false;
        if (extPreview.system?.name) {
          next = {...next, name: String(extPreview.system.name) || system.name, description: String(extPreview.system.description || '') || system.description};
          changed = true;
        }
        if (extSel.avatars) {
          const b64 = await zipBase64(extPreview.system?.avatar_media_path);
          const uri = b64 ? await saveAvatar('system-avatar', b64).catch(e => { logError('import', e); return null; }) : null;
          if (uri) { next = {...next, avatar: uri}; changed = true; }
        }
        if (extSel.banners) {
          const b64 = await zipBase64(extPreview.system?.banner_media_path);
          const uri = b64 ? await saveBioImage('system-banner', b64, sniffImageExt(rawBase64(b64)) ?? 'png').catch(e => { logError('import', e); return null; }) : null;
          if (uri) { next = {...next, banner: uri}; changed = true; }
        }
        if (changed) await store.set(KEYS.system, next);
        const term = String(extPreview.system?.system_term || '').trim();
        if (term) await updateSettings(cur => (cur.terminology?.system === term ? null : {...cur, terminology: {...(cur.terminology || {}), system: term}}));
      }

      const idMap = new Map<string, string>();
      if (extSel.members) {
        const existing = await getStoredMembers();
        const merged: Member[] = [...existing];
        psMembers.forEach(m => {
          const name = (m.name && String(m.name).trim()) || (m.display_name && String(m.display_name).trim()) || t('share.unnamedMember');
          const displayName = typeof m.display_name === 'string' ? m.display_name.trim() : '';
          mergeForeignMember(merged, idMap, 'ps:' + String(m.id), {
            name,
            ...(displayName && displayName !== name ? {nickname: displayName} : {}),
            ...(typeof m.private === 'boolean' ? {private: m.private} : {}),
            ...(typeof m.sort_order === 'number' ? {sortOrder: m.sort_order} : {}),
            ...(m.proxy_tags && m.proxy_tags.length > 0 ? {pkProxyTags: m.proxy_tags} : {}),
            pronouns: String(m.pronouns || ''),
            role: Array.isArray(m.role) ? m.role.join(', ') : String(m.role || ''),
            color: normHex(m.color),
            description: String(m.description || ''),
            archived: !!m.is_archived,
            isCustomFront: !!m.is_custom_front,
            createdAt: msOf(m.created_at) || undefined,
          });
        });
        await store.set(KEYS.members, finalizeMemberReplace(merged, idMap, importMode));
        if (extPreview.extraSystems.length > 0) {
          const groups: MemberGroup[] = [...(await getStoredList<MemberGroup>(KEYS.groups))];
          const membership = new Map<string, string[]>();
          extPreview.extraSystems.forEach(sys => {
            const srcId = `ps:sys:${importNameKey(sys.name)}`;
            let g = groups.find(x => x.sourceId === srcId) || groups.find(x => !x.sourceId && importNameKey(x.name) === importNameKey(sys.name));
            if (!g) { g = {id: uid(), name: sys.name, sourceId: srcId}; groups.push(g); }
            const gid = g.id;
            sys.member_ids.forEach(mid => { const lid = idMap.get(String(mid)); if (lid) pushTo(membership, lid, gid); });
          });
          await store.set(KEYS.groups, groups);
          const cur = await getStoredMembers();
          await store.set(KEYS.members, cur.map(lm => {
            const add = (membership.get(lm.id) || []).filter(g => !(lm.groupIds || []).includes(g));
            return add.length ? {...lm, groupIds: [...(lm.groupIds || []), ...add]} : lm;
          }));
        }
      } else {
        const existing = await getStoredMembers();
        psMembers.forEach(m => { const ex = existing.find(em => em.sourceId === 'ps:' + String(m.id)); if (ex) idMap.set(String(m.id), ex.id); });
      }

      const nameToLocal = new Map<string, string>();
      psMembers.forEach(m => {
        const lid = idMap.get(String(m.id));
        if (!lid) return;
        const n = nameKey(m.name);
        if (n) nameToLocal.set(n, lid);
        const dn = nameKey(m.display_name);
        if (dn && !nameToLocal.has(dn)) nameToLocal.set(dn, lid);
      });
      (await getStoredMembers()).forEach(m => { const k = nameKey(m.name); if (k && !nameToLocal.has(k)) nameToLocal.set(k, m.id); });
      const localByName = (name: unknown): string => nameToLocal.get(nameKey(name)) || '';

      if (extSel.customFields) {
        const existingDefs = await getStoredList<CustomFieldDef>(KEYS.customFieldDefs);
        const newDefs: CustomFieldDef[] = [];
        const fieldIdByName = new Map<string, string>();
        const ensureField = (name: string, type: CustomFieldType, sortOrder: number, markdown?: boolean) => {
          const key = importNameKey(name);
          if (fieldIdByName.has(key)) return;
          const existing = existingDefs.find(d => importNameKey(d.name) === importNameKey(name));
          if (existing) { fieldIdByName.set(key, existing.id); return; }
          const localId = uid();
          newDefs.push({id: localId, name, type, sortOrder, ...(markdown && type === 'text' ? {markdown: true} : {})});
          fieldIdByName.set(key, localId);
        };
        psFieldDefs.forEach((f, i) => ensureField(String(f.name || t('share.fieldN', {n: i + 1})).trim(), PS_FIELD_TYPE.get(String(f.field_type)) ?? 'text', i, f.supports_markdown));
        psMembers.forEach(m => asArray<PsFieldValue>(m.custom_field_values).forEach(cv => {
          const name = String(cv.field_name || '').trim();
          if (name) ensureField(name, 'text', psFieldDefs.length + newDefs.length);
        }));
        if (newDefs.length > 0) await store.set(KEYS.customFieldDefs, [...existingDefs, ...newDefs]);
        const cur = await getStoredMembers();
        await store.set(KEYS.members, cur.map(lm => {
          const ps = psMembers.find(m => idMap.get(String(m.id)) === lm.id);
          if (!ps || !Array.isArray(ps.custom_field_values) || ps.custom_field_values.length === 0) return lm;
          const grouped = new Map<string, string[]>();
          ps.custom_field_values.forEach(cv => {
            const key = importNameKey(String(cv.field_name || '').trim());
            if (key && cv.value != null) pushTo(grouped, key, String(cv.value));
          });
          let cf: CustomFieldValue[] = lm.customFields || [];
          grouped.forEach((vals, key) => {
            const fid = fieldIdByName.get(key);
            if (fid) cf = withFieldValue(cf, fid, vals.join('\n'));
          });
          return {...lm, customFields: cf};
        }));
      }

      if (extSel.groups && psGroups.length > 0) {
        const mergedGroups: MemberGroup[] = [...(await getStoredList<MemberGroup>(KEYS.groups))];
        const groupIdMap = new Map<string, string>();
        psGroups.forEach((g, i) => {
          const name = String(g?.name || t('share.groupN', {n: i + 1}));
          const srcId = g?.id != null ? `sp:${String(g.id)}` : null;
          const description = String(g?.description || '').trim();
          const extra: Partial<MemberGroup> = {
            ...(description ? {description} : {}),
            ...(typeof g?.sort_order === 'number' ? {sortOrder: g.sort_order} : {}),
          };
          let lg = (srcId ? mergedGroups.find(x => x.sourceId === srcId) : undefined) || mergedGroups.find(x => !x.sourceId && importNameKey(x.name) === importNameKey(name));
          if (!lg) { lg = {id: uid(), name, color: g?.color ? normHex(g.color) : undefined, sourceId: srcId || undefined, ...extra}; mergedGroups.push(lg); }
          else { Object.assign(lg, extra); if (srcId) { lg.name = name; lg.sourceId = srcId; } }
          groupIdMap.set(String(g?.id), lg.id);
          groupIdMap.set(name.toLowerCase(), lg.id);
        });
        psGroups.forEach(g => {
          if (g?.parent_id == null) return;
          const childId = groupIdMap.get(String(g.id));
          const parentId = groupIdMap.get(String(g.parent_id));
          if (!childId || !parentId || childId === parentId) return;
          const child = mergedGroups.find(x => x.id === childId);
          if (child) child.parentId = parentId;
        });
        await store.set(KEYS.groups, mergedGroups);
        const cur = await getStoredMembers();
        await store.set(KEYS.members, cur.map(lm => {
          const ps = psMembers.find(m => idMap.get(String(m.id)) === lm.id);
          if (!ps || !Array.isArray(ps.groups) || ps.groups.length === 0) return lm;
          const gids = ps.groups.map(g => {
            const k = typeof g === 'object' && g !== null ? String(g.id ?? g.name ?? '') : String(g);
            return groupIdMap.get(k) || groupIdMap.get(k.toLowerCase());
          }).filter((x): x is string => !!x);
          if (gids.length === 0) return lm;
          return {...lm, groupIds: [...new Set([...(lm.groupIds || []), ...gids])]};
        }));
      }

      if (extSel.frontHistory && psFronts.length > 0) {
        const newH = convertPluralSpaceFronts(psFronts, idMap, psMoods);
        await applyImportedHistory(newH, ctx);
        const moodNames = pluralSpaceMoodNames(psMoods);
        if (moodNames.length > 0) {
          await updateSettings(cur => {
            const known = new Set([...DEFAULT_MOODS, ...(cur.customMoods || [])].map(m => m.toLowerCase()));
            const add = moodNames.filter(n => !known.has(n.toLowerCase()));
            return add.length > 0 ? {...cur, customMoods: [...(cur.customMoods || []), ...add]} : null;
          });
        }
      }

      if (extSel.journal && psJournal.length > 0) {
        const existingJ = await getStoredList<JournalEntry>(KEYS.journal);
        const newJ: JournalEntry[] = psJournal.map(j => ({
          id: uid(),
          title: String(j.title || '').trim(),
          body: String(j.content || ''),
          authorIds: [...new Set([
            ...asArray<PsRef>(j.members).map(m => idMap.get(String(m?.id)) || localByName(m?.name)),
            ...asArray<unknown>(j.author_member_ids).map(id => idMap.get(String(id)) || ''),
          ].filter(Boolean))],
          hashtags: asArray<string>(j.hashtags),
          timestamp: msOf(j.date) || msOf(j.created_at) || Date.now(),
          ...(j.pinned ? {pinned: true} : {}),
        }));
        const existingJSigs = new Set(existingJ.map(journalSig));
        const mergedJ = [...newJ.filter(j => !existingJSigs.has(journalSig(j))), ...existingJ].sort((a, b) => b.timestamp - a.timestamp);
        await store.set(KEYS.journal, mergedJ);
      }

      if (extSel.mailbox && psNoteboards.length > 0) {
        const existingN = await getStoredList<NoteboardEntry>(KEYS.noteboards);
        const seenN = new Set(existingN.map(chatSig));
        const addN: NoteboardEntry[] = [];
        psNoteboards.forEach(p => {
          const memberId = idMap.get(String(p.member_id));
          const authorId = p.author_member_id != null ? idMap.get(String(p.author_member_id)) || '' : '';
          const content = String(p.content || '');
          const timestamp = msOf(p.created_at);
          if (!memberId || !content || !timestamp) return;
          const entry: NoteboardEntry = {id: uid(), memberId, authorId, content, timestamp, ...(p.pinned ? {pinned: true} : {})};
          if (!seenN.has(chatSig(entry))) { seenN.add(chatSig(entry)); addN.push(entry); }
        });
        if (addN.length > 0) await store.set(KEYS.noteboards, [...existingN, ...addN]);
      }

      if (extSel.chat && psChat.length > 0) {
        const existingCh = await getStoredList<ChatChannel>(KEYS.chatChannels);
        const mergedCh: ChatChannel[] = [...existingCh];
        const categories: ChatCategory[] = [...(await getStoredList<ChatCategory>(KEYS.chatCategories))];
        let categoriesChanged = false;
        const categoryId = (name: string): string => {
          const found = categories.find(c => importNameKey(c.name) === importNameKey(name));
          if (found) return found.id;
          const created: ChatCategory = {id: uid(), name, sortOrder: categories.length, createdAt: Date.now()};
          categories.push(created);
          categoriesChanged = true;
          return created.id;
        };
        for (const [i, ch] of psChat.entries()) {
          const chName = String(ch?.name || '').trim() || t('share.channelN', {n: i + 1});
          let local = mergedCh.find(c => importNameKey(c.name) === importNameKey(chName));
          if (!local) { local = {id: uid(), name: chName, createdAt: msOf(ch?.created_at) || Date.now()}; mergedCh.push(local); }
          if (ch?.category) local.categoryId = categoryId(ch.category);
          if (typeof ch?.sort_order === 'number') local.sortOrder = ch.sort_order;
          const channelId = local.id;
          const msgs = asArray<PsMessage>(ch?.messages);
          if (msgs.length > 0) {
            const existingMsgs = await getStoredList<ChatMessage>(chatMsgKey(channelId));
            const newMsgs: ChatMessage[] = msgs.map(msg => ({
              id: uid(),
              channelId,
              authorId: idMap.get(String(msg?.member_id)) || localByName(msg?.member_name),
              type: 'text' as const,
              content: String(msg?.content || ''),
              timestamp: msOf(msg?.created_at) || Date.now(),
            }));
            const existingMsgSigs = new Set(existingMsgs.map(chatSig));
            const mergedMsgs = [...existingMsgs, ...newMsgs.filter(x => !existingMsgSigs.has(chatSig(x)))].sort((a, b) => a.timestamp - b.timestamp);
            await store.set(chatMsgKey(channelId), mergedMsgs);
          }
        }
        if (categoriesChanged) await store.set(KEYS.chatCategories, categories);
        await store.set(KEYS.chatChannels, mergedCh);
      }

      if (extSel.polls && psPolls.length > 0) {
        const existingPolls = await getStoredList<MemberPoll>(KEYS.polls);
        const newPolls: MemberPoll[] = psPolls.map(p => {
          const creator = idMap.get(String(p?.created_by_member_id ?? p?.created_by_member?.id)) || localByName(p?.created_by_member?.name);
          const desc = String(p?.description || '').trim();
          return {
            id: uid(),
            targetMemberId: creator,
            question: [String(p?.title || '').trim(), desc].filter(Boolean).join(' - ') || '?',
            options: asArray<PsPollOption>(p?.options).map(o => ({
              id: uid(),
              label: String(o?.text || ''),
              votes: [...new Set(asArray<{member_id?: unknown; member_name?: string}>(o?.votes).map(v => idMap.get(String(v?.member_id)) || localByName(v?.member_name)).filter(Boolean))],
            })),
            createdBy: creator,
            createdAt: msOf(p?.created_at) || Date.now(),
            closedAt: p?.closed === true || (p?.status && p.status !== 'open') ? (msOf(p?.closes_at) || Date.now()) : undefined,
            ...(p?.allows_multiple_votes === true ? {multipleChoice: true} : {}),
          };
        });
        const pollSig = (p: MemberPoll) => `${p.createdAt}|${p.question}`;
        const existingPollSigs = new Set(existingPolls.map(pollSig));
        await store.set(KEYS.polls, [...existingPolls, ...newPolls.filter(p => !existingPollSigs.has(pollSig(p)))]);
      }

      if (extSel.relationships && psRelationships.length > 0) {
        const storedTypes = await getStoredList<RelationshipTypeDef>(KEYS.relationshipTypes);
        let customTypes = storedTypes;
        const typeIdMap = new Map<string, string>();
        psRelTypes.forEach(rt => {
          const name = String(rt?.name || '').trim();
          if (!name) return;
          const directional = rt?.symmetric !== true;
          const match = allRelationshipTypes(customTypes).find(k => importNameKey(k.name) === importNameKey(name) && !!k.directional === directional);
          if (match) { typeIdMap.set(String(rt?.id), match.id); return; }
          const id = uid();
          const inverseName = String(rt?.inverse_name || '').trim();
          customTypes = upsertRelationshipType(customTypes, id, {
            name,
            directional,
            ...(directional && inverseName ? {inverseName} : {}),
            ...(rt?.color ? {color: normHex(rt.color)} : {}),
          });
          typeIdMap.set(String(rt?.id), id);
        });
        if (customTypes !== storedTypes) await store.set(KEYS.relationshipTypes, customTypes);
        const types = allRelationshipTypes(customTypes);
        const existingRels = await getStoredList<Relationship>(KEYS.relationships);
        const rels = [...existingRels];
        psRelationships.forEach(e => {
          const fromId = idMap.get(String(e?.from_member_id));
          const toId = idMap.get(String(e?.to_member_id));
          const typeId = typeIdMap.get(String(e?.type_id));
          if (!fromId || !toId || !typeId || fromId === toId) return;
          if (findDuplicateRelationship(rels, types.find(x => x.id === typeId), typeId, fromId, toId)) return;
          const note = String(e?.note || '').trim();
          rels.push({id: uid(), fromId, toId, typeId, ...(note ? {note} : {}), createdAt: Date.now()});
        });
        const added = rels.slice(existingRels.length);
        if (added.length > 0) {
          await store.set(KEYS.relationships, rels);
          const mapIds = await store.get<string[]>(KEYS.systemMapMembers);
          if (mapIds) {
            const missing = [...new Set(added.flatMap(r => [r.fromId, r.toId]))].filter(id => !mapIds.includes(id));
            if (missing.length > 0) await store.set(KEYS.systemMapMembers, [...mapIds, ...missing]);
          }
        }
      }

      const avIndex = new Map<string, string>();
      psMembers.forEach(m => {
        const lid = idMap.get(String(m.id));
        const p = String(m.avatar_media_path || '');
        if (!lid || !p) return;
        const base = (p.split('/').pop() || '').toLowerCase();
        if (base) avIndex.set(base, lid);
      });
      if (extSel.avatars && psZip) {
        setRestoreProgress(t('share.progressAvatars'));
        const saved = new Map<string, string>();
        const withA = psMembers.flatMap(m => {
          const lid = idMap.get(String(m.id));
          return lid && m.avatar_media_path ? [{lid, entry: String(m.avatar_media_path)}] : [];
        });
        let done = 0;
        for (const {lid, entry} of withA) {
          const b64 = await zipBase64(entry);
          const uri = b64 ? await saveAvatar(lid, b64).catch(e => { logError('import', e); return null; }) : null;
          if (uri) saved.set(lid, uri);
          done++; setRestoreProgress(t('share.progressAvatarsN', {done, total: withA.length}));
        }
        if (saved.size > 0) {
          const cur = await getStoredMembers();
          await store.set(KEYS.members, mergeMediaIntoMembers(cur, 'avatar', saved));
        }
        setRestoreProgress('');
        setPsAvatarIndex(null);
      } else {
        setPsAvatarIndex(extSel.avatars && avIndex.size > 0 ? avIndex : null);
      }

      if (extSel.banners && psZip) {
        const withB = psMembers.flatMap(m => {
          const lid = idMap.get(String(m.id));
          return lid && m.banner_media_path ? [{lid, entry: String(m.banner_media_path)}] : [];
        });
        if (withB.length > 0) {
          setRestoreProgress(t('share.progressBanners'));
          const saved = new Map<string, string>();
          let done = 0;
          for (const {lid, entry} of withB) {
            const b64 = await zipBase64(entry);
            const uri = b64 ? await saveBannerFromBase64(lid, b64).catch(e => { logError('import', e); return null; }) : null;
            if (uri) saved.set(lid, uri);
            done++; setRestoreProgress(t('share.progressBannersN', {done, total: withB.length}));
          }
          if (saved.size > 0) await store.set(KEYS.members, mergeMediaIntoMembers(await getStoredMembers(), 'banner', saved));
          setRestoreProgress('');
        }
      }

      if (extSel.avatars && !psZip) {
        const urls = new Map<string, string>();
        psMembers.forEach(m => { const lid = idMap.get(String(m.id)); const u = String(m.avatar_path || ''); if (lid && /^https?:\/\//.test(u)) urls.set(lid, u); });
        await downloadAvatarsTo(urls, ctx);
      }

      setImportStatus('success'); setImportMsg(t('share.importComplete'));
      setExtPreview(null);
      setTimeout(() => onDataImported(), 800);
    } catch (e) {
      if (isImportStopped(e)) { setRestoreProgress(''); setImportStatus('success'); setImportMsg(t('share.importStopped', {count: e.completedCount ?? 0})); setExtPreview(null); setTimeout(() => onDataImported(), 800); return; }
      setRestoreProgress(''); setImportStatus('error'); setImportMsg(importErrorText(e, t));
    }
  });
};

export const handlePluralSpaceAvatarsPick = async (ctx: PluralSpaceCtx) => {
  const {psAvatarIndex, t, setRestoreProgress, setImportStatus, setImportMsg, setPsAvatarIndex, onDataImported} = ctx;
  if (!psAvatarIndex) return;
  try {
    const results = await safePick({type: ['image/*'], allowMultiSelection: true});
    if (!results || results.length === 0) return;
    setRestoreProgress(t('share.progressAvatars'));
    const saved = new Map<string, string>();
    await parallelMap(results, async res => {
      const path = getPickedFilePath(res);
      const base = String(res.name || path.split('/').pop() || '').trim().toLowerCase();
      const memberId = psAvatarIndex.get(base);
      if (!memberId) return;
      const b64 = await readFileBase64(path, res.uri);
      const fileUri = await saveAvatar(memberId, b64);
      if (fileUri) saved.set(memberId, fileUri);
    }, 4, (done, total) => setRestoreProgress(t('share.progressAvatarsN', {done, total})));
    setRestoreProgress('');
    const count = saved.size;
    if (count > 0) {
      const cur = await getStoredMembers();
      await store.set(KEYS.members, mergeMediaIntoMembers(cur, 'avatar', saved));
      setImportStatus('success'); setImportMsg(t('share.psAvatarsImported', {count}));
      setPsAvatarIndex(null);
      onDataImported();
    } else {
      setImportStatus('error'); setImportMsg(t('share.psAvatarsNoMatch'));
    }
  } catch (e) { if (!isPickerCancel(e)) { setRestoreProgress(''); setImportStatus('error'); setImportMsg(importErrorText(e, t)); } }
};
