import { MoreHorizontal, MessageSquareText } from "lucide-react";
import type { Channel, ChosenStatus, ServerMember, User, VoiceParticipant } from "@disc-voice/shared";
import type { VoiceState } from "@/lib/voice";
import { peopleCount } from "@/lib/presence";
import { PeoplePanel, type RoomPresence } from "@/features/servers/Members";

export type ChannelTab = "chat" | "pins";

/** `tab`/`onTab`: the section shown; `pinCount`: how many messages are pinned. */
export function ChannelHeader({ channel, memberCount, tab = "chat", onTab, pinCount = 0 }: {
  channel: Channel; memberCount?: number; tab?: ChannelTab; onTab?: (tab: ChannelTab) => void; pinCount?: number;
}) {
  const kind = channel.readOnly ? "Importando do Discord…" : channel.source === "discord" ? "Canal de texto · importado do Discord" : "Canal de texto";
  return <header className="channel-header">
    <span className="channel-icon"><MessageSquareText size={20} /></span>
    <div><h1>{channel.name}</h1><p>{kind}{!!memberCount && ` · ${peopleCount(memberCount)}`}</p></div>
    {/* Channel options are designed but not implemented yet. */}
    <button className="icon-button" disabled aria-label="Opções do canal (em breve)" title="Opções do canal em breve"><MoreHorizontal size={20} /></button>
    <nav className="channel-tabs" aria-label="Seções da conversa">
      <button className={`tab ${tab === "chat" ? "selected" : ""}`} aria-current={tab === "chat" ? "page" : undefined} onClick={() => onTab?.("chat")}>Conversa</button>
      <button className={`tab ${tab === "pins" ? "selected" : ""}`} aria-current={tab === "pins" ? "page" : undefined} onClick={() => onTab?.("pins")}
        aria-label={pinCount ? `Fixadas, ${pinCount} ${pinCount === 1 ? "mensagem" : "mensagens"}` : undefined}>
        Fixadas{pinCount > 0 && <span className="tab-count">{pinCount}</span>}
      </button>
      {/* Shared files: see the channel details issue. */}
      <button className="tab" disabled title="Arquivos em breve">Arquivos</button>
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

/** Right-hand panel of a text channel. */
export function ChannelDetails({ user, selfStatus, members, voiceChannels, participants, voiceState, onShowMembers }: {
  user: User;
  selfStatus: ChosenStatus;
  members: { members: ServerMember[]; loading: boolean; error: string; retry: () => void };
  voiceChannels: Channel[];
  participants: Record<string, VoiceParticipant[]>;
  voiceState: VoiceState;
  onShowMembers: () => void;
}) {
  const occupants = voiceOccupants(participants, voiceState);

  return <aside className="details-panel" aria-label="Detalhes da conversa">
    <PeoplePanel self={user} selfStatus={selfStatus} members={members.members} loading={members.loading} error={members.error}
      rooms={roomPresence(voiceChannels, occupants)} onRetry={members.retry} onShowAll={onShowMembers} />
  </aside>;
}
