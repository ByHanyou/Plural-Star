import {ChatCategory, ChatChannel, ChatMessage, JournalEntry, Member, MemberPoll, NoteboardEntry, pushTo, uid} from '../utils';
import {importNameKey} from './importNames';
import {msOf, normId} from './convert';
import {asArray} from './formats';
import type {SpBoardDoc, SpChannelCategoryDoc, SpChannelDoc, SpChatMessageDoc, SpCommentDoc, SpExportFile, SpNoteDoc, SpPollDoc, SpSwitchDoc, SpSwitchContent} from './formats';

const localOf = (idMap: ReadonlyMap<string, string>, raw: unknown): string => idMap.get(normId(raw)) || '';

export const spSwitchesWithNotes = (data: SpExportFile): SpSwitchDoc[] => {
  const byDoc = new Map<string, {time: number; text: string}[]>();
  for (const c of asArray<SpCommentDoc>(data.comments)) {
    const text = String(c?.text || '').trim();
    if (!text || (c.collection && c.collection !== 'frontHistory')) continue;
    const key = normId(c.documentId);
    if (key) pushTo(byDoc, key, {time: msOf(c.time), text});
  }
  return asArray<SpSwitchDoc>(data.frontHistory).map(sw => {
    const flat: SpSwitchContent & {_id?: unknown; id?: unknown} = {...sw, ...(sw.content || {})};
    const comments = (byDoc.get(normId(sw._id ?? sw.id)) || []).sort((a, b) => a.time - b.time).map(x => x.text);
    const notes = [String(flat.comment || '').trim(), String(flat.customStatus || '').trim(), ...comments].filter(Boolean);
    return {...flat, comment: [...new Set(notes)].join(' | ')};
  });
};

export const claimCustomFront = (merged: Member[], extId: string, name: string): void => {
  if (merged.some(m => m.sourceId === extId)) return;
  const key = importNameKey(name);
  const hit = merged.find(m => m.isCustomFront && !m.sourceId && importNameKey(m.name) === key);
  if (hit) hit.sourceId = extId;
};

export const spJournalEntries = (data: SpExportFile, idMap: ReadonlyMap<string, string>): JournalEntry[] =>
  asArray<SpNoteDoc>(data.notes).flatMap(n => {
    const title = String(n?.title || '').trim();
    const body = String(n?.note || '');
    if (!title && !body.trim()) return [];
    const author = localOf(idMap, n?.member);
    return [{id: uid(), title, body, authorIds: author ? [author] : [], hashtags: [], timestamp: msOf(n?.date) || Date.now()}];
  });

export const spNoteboardEntries = (data: SpExportFile, idMap: ReadonlyMap<string, string>): NoteboardEntry[] =>
  asArray<SpBoardDoc>(data.boardMessages).flatMap(b => {
    const memberId = localOf(idMap, b?.writtenFor);
    const title = String(b?.title || '').trim();
    const message = String(b?.message || '').trim();
    const content = title && message ? `${title}\n\n${message}` : title || message;
    const timestamp = msOf(b?.writtenAt);
    if (!memberId || !content || !timestamp) return [];
    return [{id: uid(), memberId, authorId: localOf(idMap, b?.writtenBy), content, timestamp, read: !!b?.read}];
  });

const SP_SPECIAL_VOTES: [string, string][] = [['abstain', 'Abstain'], ['veto', 'Veto']];

export const spPolls = (data: SpExportFile, idMap: ReadonlyMap<string, string>): MemberPoll[] =>
  asArray<SpPollDoc>(data.polls).flatMap(p => {
    const question = [String(p?.name || '').trim(), String(p?.desc || '').trim()].filter(Boolean).join(' - ');
    if (!question) return [];
    const votes = asArray<{id?: unknown; vote?: string}>(p?.votes);
    const voteKey = (v: {vote?: string}) => String(v?.vote || '').trim().toLowerCase();
    const labels = p?.custom
      ? asArray<{name?: string}>(p.options).map(o => String(o?.name || '').trim()).filter(Boolean)
      : ['Yes', 'No'];
    SP_SPECIAL_VOTES.forEach(([key, label]) => { if (votes.some(v => voteKey(v) === key) && !labels.some(l => l.toLowerCase() === key)) labels.push(label); });
    const endTime = msOf(p?.endTime);
    return [{
      id: uid(),
      targetMemberId: '',
      question,
      options: labels.map(label => ({
        id: uid(),
        label,
        votes: [...new Set(votes.filter(v => voteKey(v) === label.toLowerCase()).map(v => localOf(idMap, v?.id)).filter(Boolean))],
      })),
      createdBy: '',
      createdAt: msOf(p?.lastOperationTime) || endTime || Date.now(),
      ...(endTime && endTime < Date.now() ? {closedAt: endTime} : {}),
    }];
  });

export const spChat = (
  data: SpExportFile,
  idMap: ReadonlyMap<string, string>,
  channels: ChatChannel[],
  categories: ChatCategory[],
): {channels: ChatChannel[]; categories: ChatCategory[]; messages: Map<string, ChatMessage[]>} => {
  const outChannels = [...channels];
  const outCategories = [...categories];
  const categoryOfChannel = new Map<string, string>();
  asArray<SpChannelCategoryDoc>(data.channelCategories).forEach(cat => {
    const name = String(cat?.name || '').trim();
    if (!name) return;
    let local = outCategories.find(c => importNameKey(c.name) === importNameKey(name));
    if (!local) { local = {id: uid(), name, sortOrder: outCategories.length, createdAt: Date.now()}; outCategories.push(local); }
    const localId = local.id;
    asArray<unknown>(cat.channels).forEach(ch => categoryOfChannel.set(normId(ch), localId));
  });
  const channelIds = new Map<string, string>();
  asArray<SpChannelDoc>(data.channels).forEach(ch => {
    const name = String(ch?.name || '').trim();
    const spId = normId(ch?._id);
    if (!name || !spId) return;
    let local = outChannels.find(c => importNameKey(c.name) === importNameKey(name));
    if (!local) { local = {id: uid(), name, createdAt: Date.now()}; outChannels.push(local); }
    const categoryId = categoryOfChannel.get(spId);
    if (categoryId) local.categoryId = categoryId;
    channelIds.set(spId, local.id);
  });
  const messageIds = new Map<string, string>();
  const messages = new Map<string, ChatMessage[]>();
  [...asArray<SpChatMessageDoc>(data.chatMessages)]
    .sort((a, b) => msOf(a?.writtenAt) - msOf(b?.writtenAt))
    .forEach(m => {
      const channelId = channelIds.get(normId(m?.channel));
      const content = String(m?.message || '');
      const timestamp = msOf(m?.writtenAt);
      if (!channelId || !content.trim() || !timestamp) return;
      const id = uid();
      const spId = normId(m?._id);
      if (spId) messageIds.set(spId, id);
      const replyToId = m?.replyTo ? messageIds.get(normId(m.replyTo)) : undefined;
      pushTo(messages, channelId, {
        id, channelId, authorId: localOf(idMap, m?.writer), type: replyToId ? 'reply' : 'text', content, timestamp,
        ...(replyToId ? {replyToId} : {}),
      });
    });
  return {channels: outChannels, categories: outCategories, messages};
};
