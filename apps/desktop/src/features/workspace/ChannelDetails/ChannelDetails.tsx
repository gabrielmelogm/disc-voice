import type { ReactNode } from "react";
import { MoreHorizontal, MessageSquareText, Users } from "lucide-react";
import type { Channel, ChosenStatus, ServerMember, User, VoiceParticipant } from "@noxxie/shared";
import type { VoiceState } from "@/lib/voice";
import { peopleCount } from "@/lib/presence";
import { PeoplePanel, type RoomPresence } from "@/features/servers/Members";
import { FloatingPanel } from "@/shared/FloatingPanel";
import { useT } from "@/i18n";
import { workspace } from "@/locales/workspace";

export type ChannelTab = "chat" | "pins";

export const DETAILS_MIN = 280;
export const DETAILS_MAX = 480;

/**
 * `tab`/`onTab`: the section shown; `pinCount`: how many messages are pinned; `detailsOpen`/`onDetails`: the details panel.
 * `back`: on a phone, the way back to the channel list, in place of the channel's icon.
 */
export function ChannelHeader({ channel, memberCount, tab = "chat", onTab, pinCount = 0, detailsOpen, onDetails, back }: {
  channel: Channel; memberCount?: number; tab?: ChannelTab; onTab?: (tab: ChannelTab) => void; pinCount?: number;
  detailsOpen?: boolean; onDetails?: () => void; back?: ReactNode;
}) {
  const t = useT(workspace);
  const kind = channel.readOnly ? t("importingFromDiscord") : channel.source === "discord" ? t("textChannelImported") : t("textChannel");
  return <header className="channel-header">
    {back ?? <span className="channel-icon"><MessageSquareText size={20} /></span>}
    <div><h1>{channel.name}</h1><p>{kind}{!!memberCount && ` · ${peopleCount(memberCount)}`}</p></div>
    <div className="channel-header-actions">
    {onDetails && <button className={`icon-button ${detailsOpen ? "active" : ""}`} aria-pressed={detailsOpen} aria-label={detailsOpen ? t("hideDetails") : t("showDetails")}
      title={detailsOpen ? t("hideDetails") : t("showDetails")} onClick={onDetails}><Users size={20} /></button>}
    {/* Channel options are designed but not implemented yet. */}
    <button className="icon-button" disabled aria-label={t("channelOptionsSoon")} title={t("channelOptionsSoonTitle")}><MoreHorizontal size={20} /></button>
    </div>
    <nav className="channel-tabs" aria-label={t("conversationSections")}>
      <button className={`tab ${tab === "chat" ? "selected" : ""}`} aria-current={tab === "chat" ? "page" : undefined} onClick={() => onTab?.("chat")}>{t("tabChat")}</button>
      <button className={`tab ${tab === "pins" ? "selected" : ""}`} aria-current={tab === "pins" ? "page" : undefined} onClick={() => onTab?.("pins")}
        aria-label={pinCount ? t("tabPinsCount", { count: pinCount }) : undefined}>
        {t("tabPins")}{pinCount > 0 && <span className="tab-count">{pinCount}</span>}
      </button>
      {/* Shared files: see the channel details issue. */}
      <button className="tab" disabled title={t("tabFilesSoon")}>{t("tabFiles")}</button>
    </nav>
  </header>;
}

/** The people in each voice room, with ours from the call itself (it is newer). */
export function voiceOccupants(participants: Record<string, VoiceParticipant[]>, voiceState: VoiceState) {
  const connectedId = voiceState.channel && voiceState.status !== "error" ? voiceState.channel.id : null;
  return (channel: Channel) => connectedId === channel.id ? voiceState.participants : participants[channel.id] || [];
}

/** Which voice room each person is in, and whether they share their screen. */
export function roomPresence(voiceChannels: Channel[], occupants: (channel: Channel) => VoiceParticipant[]): RoomPresence {
  const rooms: RoomPresence = {};
  for (const channel of voiceChannels) {
    for (const p of occupants(channel)) {
      rooms[p.user.id] = { channel, screen: p.screen || !!rooms[p.user.id]?.screen };
    }
  }
  return rooms;
}

/** Panel floating on the right of a text channel. */
export function ChannelDetails({ user, selfStatus, members, voiceChannels, participants, voiceState, onShowMembers, width, onResize, onClose }: {
  user: User;
  selfStatus: ChosenStatus;
  members: { members: ServerMember[]; loading: boolean; error: string; retry: () => void };
  voiceChannels: Channel[];
  participants: Record<string, VoiceParticipant[]>;
  voiceState: VoiceState;
  onShowMembers: () => void;
  width: number;
  onResize: (width: number) => void;
  onClose: () => void;
}) {
  const t = useT(workspace);
  const occupants = voiceOccupants(participants, voiceState);

  return <FloatingPanel title={t("details")} label={t("detailsLabel")} closeLabel={t("closeDetails")} width={width} min={DETAILS_MIN} max={DETAILS_MAX}
    onResize={onResize} onClose={onClose}>
    <div className="details-panel">
      <PeoplePanel self={user} selfStatus={selfStatus} members={members.members} loading={members.loading} error={members.error}
        rooms={roomPresence(voiceChannels, occupants)} onRetry={members.retry} onShowAll={onShowMembers} />
    </div>
  </FloatingPanel>;
}
