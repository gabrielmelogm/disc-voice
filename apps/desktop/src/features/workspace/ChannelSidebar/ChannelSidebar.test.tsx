import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Channel, VoiceParticipant } from "@noxxie/shared";
import { ProfileCardProvider } from "@/features/profile/ProfileCard";
import type { Voice, VoiceState } from "@/lib/voice";
import { ChannelSidebar } from "./ChannelSidebar";
import { speakingStore } from "@/test/speaking";

const server = { id: "server-1", name: "Amigos", ownerId: "user-1", icon: null };
const channels: Channel[] = [
  { id: "text-1", serverId: server.id, name: "geral", type: "text" },
  { id: "voice-1", serverId: server.id, name: "sala", type: "voice" },
];
const voiceState = { channel: null, status: "idle", participants: [], voiceVolumes: {} } as unknown as VoiceState;

function sidebar(props: Partial<Parameters<typeof ChannelSidebar>[0]> = {}) {
  render(<ChannelSidebar server={server} channels={channels} channelId={null} participants={{}} voiceState={voiceState}
    loading={false} error="" onSelect={() => {}} onJoin={() => {}} onReload={() => {}} {...props} />);
}

describe("channel right-click menu", () => {
  it("edits or deletes text and voice channels", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    sidebar({ onEdit, onDelete });
    fireEvent.contextMenu(screen.getByRole("button", { name: "geral" }));
    await user.click(screen.getByRole("menuitem", { name: "Editar canal" }));
    expect(onEdit).toHaveBeenCalledWith(channels[0]);
    fireEvent.contextMenu(screen.getByRole("button", { name: "sala" }));
    await user.click(screen.getByRole("menuitem", { name: "Excluir canal" }));
    expect(onDelete).toHaveBeenCalledWith(channels[1]);
  });

  it("shows no menu without Gerenciar canais", () => {
    sidebar();
    fireEvent.contextMenu(screen.getByRole("button", { name: "geral" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("voice rooms", () => {
  const person = (id: string, name: string, extra: Partial<VoiceParticipant> = {}): VoiceParticipant =>
    ({ peerId: `peer-${id}`, user: { id, name } as VoiceParticipant["user"], muted: false, deafened: false, screen: false, ...extra });
  const rooms: Channel[] = [
    { id: "voice-1", serverId: server.id, name: "sala", type: "voice" },
    { id: "voice-2", serverId: server.id, name: "papo", type: "voice" },
  ];
  const people = {
    "voice-1": [person("user-1", "Levi"), person("user-2", "Diego", { screen: true })],
    "voice-2": ["Gabi", "Hugo", "Isa", "Bruno", "Elisa"].map((name, i) => person(`p${i}`, name, { muted: i === 2, deafened: i === 2 })),
  };

  it("shows faces while closed and lists the people when opened", async () => {
    const user = userEvent.setup();
    sidebar({ channels: rooms, participants: people });
    const papo = screen.getByRole("region", { name: "papo" });
    expect(within(papo).getByText("+1")).toBeInTheDocument();
    const toggle = within(papo).getByRole("button", { name: "Mostrar quem está em papo" });
    expect(toggle).toHaveTextContent("5");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(within(papo).getByRole("button", { name: "Recolher papo" })).toHaveAttribute("aria-expanded", "true");
    expect(within(within(papo).getByRole("list")).getAllByRole("listitem")).toHaveLength(5);
    expect(within(papo).getByRole("button", { name: "Isa, áudio desligado. Abrir opções" })).toBeInTheDocument();
    expect(within(papo).getByRole("button", { name: "Entrar em papo" })).toHaveTextContent("Entrar na sala");
  });

  it("says who is silenced by the moderation or for us in the room's list", async () => {
    const user = userEvent.setup();
    const silenced = { "voice-1": [person("user-3", "Ana", { muted: true, serverMuted: true }), person("user-4", "Bruno")] };
    const state = { ...voiceState, voiceVolumes: { "user-4": { volume: 1, muted: true } } } as unknown as VoiceState;
    sidebar({ channels: rooms, participants: silenced, voiceState: state, calls: speakingStore(["peer-user-3", "peer-user-4"]) as unknown as Voice });
    // Speaking while silenced for us: only Bruno's ring blinks red.
    expect(document.querySelectorAll(".avatar.is-speaking")).toHaveLength(2);
    expect(document.querySelectorAll(".avatar.is-muted-speaking")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Mostrar quem está em sala" }));
    expect(screen.getByRole("button", { name: "Ana, falando, silenciado pela moderação. Abrir opções" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bruno, falando, silenciado para você. Abrir opções" })).toBeInTheDocument();
  });

  it("offers the same volume entries as the call's tiles in a person's menu", async () => {
    const user = userEvent.setup();
    const calls = { ...speakingStore(), setVoiceVolume: vi.fn(), toggleVoiceMute: vi.fn() } as unknown as Voice;
    sidebar({ channels: rooms, participants: people, selfId: "user-1", calls });
    await user.click(screen.getByRole("button", { name: "Mostrar quem está em sala" }));
    await user.click(screen.getByRole("button", { name: /^Diego,/ }));
    const menu = screen.getByRole("menu", { name: "Ações de Diego" });
    expect(within(menu).getByText("Em sala")).toBeInTheDocument();
    // Page Up: a tenth of the range (0–200%).
    fireEvent.keyDown(within(menu).getByRole("slider"), { key: "PageUp" });
    expect(calls.setVoiceVolume).toHaveBeenCalledWith("user-2", 1.2);
    await user.click(within(menu).getByRole("menuitem", { name: "Silenciar para mim" }));
    expect(calls.toggleVoiceMute).toHaveBeenCalledWith("user-2");
    // Our own entry has no volume.
    await user.click(screen.getByRole("button", { name: /^Levi \(você\)/ }));
    expect(within(screen.getByRole("menu", { name: "Ações de Levi" })).queryByRole("slider")).toBeNull();
  });

  it("keeps the live tag beside the name, or at the bottom in the user's own room", () => {
    const here = { ...voiceState, channel: rooms[0], status: "connected", participants: people["voice-1"] } as unknown as VoiceState;
    sidebar({ channels: rooms, participants: people });
    const sala = () => screen.getByRole("region", { name: "sala" });
    expect(within(sala().firstElementChild as HTMLElement).getByText("AO VIVO")).toBeInTheDocument();
    cleanup();
    sidebar({ channels: rooms, participants: people, voiceState: here });
    expect(within(sala().firstElementChild as HTMLElement).queryByText("AO VIVO")).toBeNull();
    expect(within(sala()).getByText("AO VIVO")).toBeInTheDocument();
    expect(within(sala()).queryByRole("button", { name: "Entrar em sala" })).toBeNull();
  });

  it("opens a person's menu with a call into the user's room", async () => {
    const user = userEvent.setup();
    const onCall = vi.fn();
    render(<ProfileCardProvider profiles={{}} selfId="user-1" call={{ roomName: "sala", canCall: p => p.id !== "user-1", onCall }}>
      <ChannelSidebar server={server} channels={rooms} channelId={null} participants={people} voiceState={voiceState} selfId="user-1"
        loading={false} error="" onSelect={() => {}} onJoin={() => {}} onReload={() => {}} />
    </ProfileCardProvider>);
    await user.click(screen.getByRole("button", { name: "Mostrar quem está em papo" }));
    await user.click(screen.getByRole("button", { name: "Gabi. Abrir opções" }));
    const menu = screen.getByRole("menu", { name: "Ações de Gabi" });
    expect(within(menu).getByText("Em papo")).toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: "Chamar para sala" }));
    expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ id: "p0" }));
    // Nobody calls themselves.
    await user.click(screen.getByRole("button", { name: "Mostrar quem está em sala" }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "Levi (você). Abrir opções" }));
    expect(screen.queryByRole("menuitem", { name: "Chamar para sala" })).toBeNull();
  });
});
