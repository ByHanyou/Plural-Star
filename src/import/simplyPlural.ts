import {Member, MemberGroup, CustomFieldValue, SystemInfo, EMPTY_SYSTEM, withFieldValue, blankMember} from '../utils';
import {store, KEYS} from '../storage';
import {importNameKey} from './importNames';
import {convertSPSwitches, normHex, getStoredList, getStoredMembers, spFieldType, spFieldText, normId, mergeForeignMember, finalizeMemberReplace, localIds} from './convert';
import {spAvatarCandidates, downloadFirstAvatar} from './spApi';
import {claimCustomFront, spSwitchesWithNotes} from './spExtras';
import {asArray} from './formats';
import type {SpExportFile, SpMemberDoc, SpFieldDoc, SpGroupDoc, SpCustomFrontDoc, SpUserDoc} from './formats';
import {RestoreCtx, applyImportedHistory, applySpExtras, mergeFieldDefs, mergeSourceGroups, withGroupIds, downloadAvatarsTo} from './restoreCommon';

export const importSimplyPlural = async (rawData: SpExportFile, ctx: RestoreCtx) => {
  const {restoreSel, importMode, t} = ctx;
  const spMembers = asArray<SpMemberDoc>(rawData.members);
  const spFields = asArray<SpFieldDoc>(rawData.customFields);
  const spGroups = asArray<SpGroupDoc>(rawData.groups);
  const spFronts = asArray<SpCustomFrontDoc>(rawData.frontStatuses);
  const spUser: SpUserDoc = asArray<SpUserDoc>(rawData.users)[0] || {};
  const fallbackUid = String(spMembers.find(x => x.uid)?.uid || rawData.uid || '');

  if (restoreSel.system) {
    const sys = await store.get<SystemInfo>(KEYS.system) || EMPTY_SYSTEM;
    let next: SystemInfo = {
      ...sys,
      name: String(spUser.username || spUser.name || '').trim() || sys.name,
      description: String(spUser.desc || spUser.description || '') || sys.description || '',
    };
    if (restoreSel.avatars) {
      const urls = spAvatarCandidates(spUser, fallbackUid);
      const avatar = urls.length > 0 ? await downloadFirstAvatar('system-avatar', urls) : undefined;
      if (avatar) next = {...next, avatar};
    }
    await store.set(KEYS.system, next);
  }

  const idMap = new Map<string, string>();
  if (restoreSel.members) {
    const merged: Member[] = [...(await getStoredMembers())];
    spMembers.forEach(sp => {
      const extId = normId(sp._id);
      const incoming: Partial<Member> = {
        name: String(sp.name || '').trim() || t('common.unknown'),
        pronouns: String(sp.pronouns || ''),
        color: normHex(sp.color),
        description: String(sp.desc || ''),
        archived: !!sp.archived,
        ...(typeof sp.private === 'boolean' ? {private: sp.private} : {}),
      };
      if (extId) mergeForeignMember(merged, idMap, extId, incoming);
      else merged.push(blankMember({customFields: [], createdAt: undefined, ...incoming}));
    });
    spFronts.forEach(cf => {
      const extId = normId(cf?._id);
      const name = String(cf?.name || '').trim();
      if (!extId || !name) return;
      claimCustomFront(merged, extId, name);
      mergeForeignMember(merged, idMap, extId, {
        name,
        description: String(cf.desc || ''),
        color: normHex(cf.color),
        isCustomFront: true,
        ...(typeof cf.private === 'boolean' ? {private: cf.private} : {}),
      });
    });
    await store.set(KEYS.members, finalizeMemberReplace(merged, idMap, importMode));
  } else {
    const existing = await getStoredMembers();
    [...spMembers, ...spFronts].forEach(sp => {
      const extId = normId(sp._id);
      const local = existing.find(m => m.sourceId === extId) || existing.find(m => importNameKey(m.name) === importNameKey(sp.name));
      if (extId && local) idMap.set(extId, local.id);
    });
  }

  if (restoreSel.members && restoreSel.avatars) {
    const urls = new Map<string, string[]>();
    [...spMembers, ...spFronts].forEach(sp => {
      const localId = idMap.get(normId(sp._id));
      const cands = spAvatarCandidates(sp, fallbackUid);
      if (localId && cands.length) urls.set(localId, cands);
    });
    await downloadAvatarsTo(urls, ctx);
  }

  if (restoreSel.customFields && spFields.length > 0) {
    const fieldIdMap = await mergeFieldDefs(spFields.map((cf, i) => ({
      ids: [cf._id, cf.id, cf.uuid].map(normId).filter(Boolean),
      name: String(cf.name || t('share.fieldN', {n: i + 1})),
      type: spFieldType(cf.type),
      order: cf.order ?? i,
    })));
    const membersForUpdate = await getStoredMembers();
    await store.set(KEYS.members, membersForUpdate.map(lm => {
      const spMember = spMembers.find(sp => idMap.get(normId(sp._id)) === lm.id);
      const info = spMember?.info;
      if (!info || typeof info !== 'object') return lm;
      let newCF: CustomFieldValue[] = lm.customFields || [];
      Object.entries(info).forEach(([spFieldId, rawValue]) => {
        const localFieldId = fieldIdMap.get(normId(spFieldId)) || fieldIdMap.get(spFieldId);
        const text = spFieldText(rawValue);
        if (localFieldId && text !== null) newCF = withFieldValue(newCF, localFieldId, text);
      });
      return {...lm, customFields: newCF};
    }));
  }

  if (restoreSel.groups && spGroups.length > 0) {
    const tags = spGroups.flatMap((g, i) => {
      const id = normId(g._id ?? g.id);
      if (!id) return [];
      const parent = normId(g.parent);
      const description = String(g.desc || '').trim();
      return [{
        id,
        name: String(g.name || t('share.groupN', {n: i + 1})),
        color: g.color,
        parentId: parent && parent !== 'root' ? parent : null,
        ...(description ? {description} : {}),
      }];
    });
    const {groups, idMap: groupIdMap} = mergeSourceGroups(await getStoredList<MemberGroup>(KEYS.groups), tags, 'ext');
    await store.set(KEYS.groups, groups);
    const membersForGroups = await getStoredMembers();
    await store.set(KEYS.members, membersForGroups.map(lm => withGroupIds(lm, localIds(groupIdMap, spGroups
      .filter(g => asArray<unknown>(g.members).some(mid => idMap.get(normId(mid)) === lm.id))
      .map(g => normId(g._id ?? g.id))))));
  }

  if (restoreSel.frontHistory && asArray(rawData.frontHistory).length > 0) {
    await applyImportedHistory(convertSPSwitches(spSwitchesWithNotes(rawData), idMap), ctx);
  }

  await applySpExtras(rawData, idMap, {journal: restoreSel.journal, mailbox: restoreSel.noteboards, chat: restoreSel.chat, polls: restoreSel.polls});
};
