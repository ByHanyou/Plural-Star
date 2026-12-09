import {useEffect, useMemo, useState} from 'react';
import {ChatChannel, ChatMessage, FrontState, Member, allFrontMemberIds, latestPostTimes, recentChatterIds} from '../utils';
import {store, chatMsgKey} from '../storage';
import {logError} from '../utils/log';

export const useRecentChatters = (
  open: boolean,
  channels: ChatChannel[],
  activeChannelId: string | null,
  activeMessages: ChatMessage[],
  speakers: Member[],
  front: FrontState | null,
): string[] => {
  const [otherLatest, setOtherLatest] = useState<ReadonlyMap<string, number>>(() => new Map());

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const ids = channels.filter(c => c.id !== activeChannelId).map(c => c.id);
    Promise.all(ids.map(id => store.get<ChatMessage[]>(chatMsgKey(id), [])))
      .then(lists => {
        if (cancelled) return;
        const latest = new Map<string, number>();
        for (const list of lists) if (Array.isArray(list)) latestPostTimes(list, latest);
        setOtherLatest(latest);
      })
      .catch(e => logError('chat', e));
    return () => { cancelled = true; };
  }, [open, channels, activeChannelId]);

  return useMemo(
    () => recentChatterIds(latestPostTimes(activeMessages, new Map(otherLatest)), new Set(speakers.map(m => m.id)), new Set(allFrontMemberIds(front))),
    [otherLatest, activeMessages, speakers, front],
  );
};
