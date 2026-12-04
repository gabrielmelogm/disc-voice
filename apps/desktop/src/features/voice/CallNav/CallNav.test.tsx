import { DEFAULT_INPUT } from "@/lib/voiceInput";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Channel, RealtimeEvent, Server, VoiceParticipant } from "@noxxie/shared";
import { setLanguagePreference } from "@/i18n";
import { api } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import type { Voice, VoiceState } from "@/lib/voice";
import { AppBar } from "@/features/workspace/AppBar";
import { CallBanner, formatElapsed } from "./CallNav";
import { ChannelSidebar } from "@/features/workspace/ChannelSidebar";
import { ChannelDetails } from "@/features/workspace/ChannelDetails";
import { VoiceChannel } from "@/features/voice/VoiceChannel";
import { speakingStore } from "@/test/speaking";

const room: Channel = { id: "voice-1", serverId: "server-1", name: "Sala de reunião", type: "voice" };
const studio: Server = { id: "server-1", name: "Estúdio Norte", ownerId: "user-1" } as Server;
const club: Server = { id: "server-2", name: "Clube do Livro", ownerId: "user-9" } as Server;
const user = { id: "user-1", email: "levi@example.com", name: "Levi" };
const self: VoiceParticipant = { peerId: "self", user, muted: false, deafened: false, screen: false };
const ana: VoiceParticipant = { peerId: "ana", user: { ...user, id: "user-2", name: "Ana Souza" }, muted: false, deafened: false, screen: false };

function state(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    status: "connected", channel: room, since: Date.now() - 65_000, participants: [self, ana], muted: false, deafened: false, error: "",
    devices: [], inputId: "", outputId: "", playbackBlocked: false, deviceBusy: false, peerId: "self",
    screenSupported: true, native: false, screen: "idle", screenInfo: null, localScreen: null, watchingOwnScreen: false, remoteScreens: {}, focusedScreen: null, pausedScreens: {}, screenPausedBy: {},
    shareAudio: true, screenAudio: false, screenVolumes: {}, voiceVolumes: {}, serverMuted: false, notice: "", input: { ...DEFAULT_INPUT }, talking: false, pttTrigger: null, pttError: "", screenQuality: "1080p", screenFrameRate: 30, screenShare: null, drawPolicy: { mode: "everyone", allowed: [] }, screenOverlay: true,
    cameraSupported: true, camera: "idle", cameraId: "", cameraQuality: "360p", cameras: [], localCamera: null, remoteCameras: {},
    cameraError: "", cameraPresence: "unknown", cameraLabel: "",
    ...overrides,
  };
}

const noLatency = { peers: {}, server: null, routes: {} };
function voice() {
  return {
    getLatency: () => noLatency, subscribeLatency: () => () => {}, ...speakingStore(),
    join: vi.fn(), leave: vi.fn(), hangUp: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn(), startScreen: vi.fn(), stopScreen: vi.fn(),
    startCamera: vi.fn(), stopCamera: vi.fn(), refreshCameras: vi.fn(), refreshDevices: vi.fn(),
  };
}

function bar(voiceState: VoiceState, viewingCall: boolean, onOpenCall = vi.fn()) {
  return <AppBar user={user} servers={[studio, club]} server={studio} view="server" voice={voice() as unknown as Voice} voiceState={voiceState}
    viewingCall={viewingCall} onOpenCall={onOpenCall} onSelectServer={vi.fn()} onCreateServer={vi.fn()} onJoinServer={vi.fn()}
    onDms={vi.fn()} onVoice={vi.fn()} onSettings={vi.fn()} onVoiceSettings={vi.fn()} onSearch={vi.fn()} />;
}

describe("in-call navigation", () => {
  it("formats the elapsed time", () => {
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_725_000)).toBe("1:02:05");
  });

  it("keeps the call controls in the bar everywhere and shows the green strip away from the room", async () => {
    const onOpenCall = vi.fn();
    const { rerender } = render(bar(state(), true, onOpenCall));
    const onCall = screen.getByRole("toolbar", { name: "Controles da chamada" });
    expect(within(onCall).getByRole("button", { name: "Ligar câmera" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Voltar para a chamada/ })).not.toBeInTheDocument();

    rerender(bar(state(), false, onOpenCall));
    const away = screen.getByRole("toolbar", { name: "Controles da chamada" });
    for (const name of ["Silenciar microfone", "Desativar áudio recebido", "Compartilhar tela", "Sair da chamada"]) {
      expect(within(away).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(within(away).queryByRole("button", { name: "Ligar câmera" })).not.toBeInTheDocument();
    expect(screen.getByText("Estúdio Norte · 1:05")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar para a chamada em Sala de reunião, Estúdio Norte" }));
    expect(onOpenCall).toHaveBeenCalled();
  });

  it("keeps only the mic and the sound outside a call", () => {
    render(bar(state({ status: "idle", channel: null, since: null, participants: [] }), false));
    const controls = screen.getByRole("toolbar", { name: "Microfone e áudio" });
    expect(within(controls).getByRole("button", { name: "Silenciar microfone" })).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "Desativar áudio recebido" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Compartilhar tela" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sair da chamada" })).not.toBeInTheDocument();
  });

  it("marks the server with the call in the row of servers", async () => {
    render(bar(state(), false));
    const toggle = screen.getByRole("button", { name: /Trocar de servidor.*Em chamada em Estúdio Norte/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const row = screen.getByRole("navigation", { name: "Seus servidores" });
    const callServer = within(row).getByRole("button", { name: "Abrir servidor Estúdio Norte, em chamada" });
    expect(callServer.querySelector(".call-mark")).not.toBeNull();
    expect(within(row).getByRole("button", { name: "Abrir servidor Clube do Livro" }).querySelector(".call-mark")).toBeNull();
  });

  it("fits a phone: search moves into the account menu and an unsupported screen share leaves the bar", async () => {
    const onSearch = vi.fn();
    render(<AppBar user={user} servers={[studio]} server={studio} view="server" voice={voice() as unknown as Voice}
      voiceState={state({ screenSupported: false })} viewingCall onSelectServer={vi.fn()} onCreateServer={vi.fn()} onJoinServer={vi.fn()}
      onDms={vi.fn()} onVoice={vi.fn()} onSettings={vi.fn()} onVoiceSettings={vi.fn()} onSearch={onSearch} compact />);
    expect(screen.queryByRole("button", { name: "Buscar mensagens, pessoas e canais" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Compartilhar/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sua conta e configurações" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Buscar mensagens, pessoas e canais" }));
    expect(onSearch).toHaveBeenCalled();
  });

  it("hides every indicator once the call ends", () => {
    render(bar(state({ status: "idle", channel: null, since: null, participants: [] }), false));
    expect(screen.queryByRole("group", { name: "Você está em uma chamada" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Trocar de servidor. Atual: Estúdio Norte" })).toBeInTheDocument();
  });

  it("follows the chosen language", () => {
    setLanguagePreference("en");
    render(<CallBanner state={state()} serverName="Estúdio Norte" onOpen={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Back to the call in Sala de reunião, Estúdio Norte" })).toBeInTheDocument();
    act(() => setLanguagePreference("es"));
    expect(screen.getByRole("button", { name: "Volver a la llamada en Sala de reunião, Estúdio Norte" })).toBeInTheDocument();
  });

  it("shows no call banner on any sidebar and only the green highlight on the room card", () => {
    const sidebar = (server: Server, channels: Channel[]) => <ChannelSidebar server={server} channels={channels} channelId={null} participants={{}}
      voiceState={state()} loading={false} error=""
      onSelect={vi.fn()} onJoin={vi.fn()} onReload={vi.fn()} />;
    const { rerender } = render(sidebar(club, []));
    expect(screen.queryByText("Você está em uma chamada")).not.toBeInTheDocument();

    rerender(sidebar(studio, [room]));
    expect(screen.queryByText("Você está em uma chamada")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mostrar quem está em Sala de reunião" })).toHaveTextContent("2");
    expect(screen.getByText("Sala de reunião").closest("nav > section")).toHaveClass("is-here");
    expect(screen.queryByText("Você está aqui")).not.toBeInTheDocument();
    expect(screen.queryByText("Em chamada · voltar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Entrar em Sala de reunião" })).not.toBeInTheDocument();
  });

  it("keeps only the people section in the conversation details", () => {
    render(<ChannelDetails user={user} selfStatus="online" members={{ members: [], loading: false, error: "", retry: vi.fn() }}
      voiceChannels={[room]} participants={{}} voiceState={state()} onShowMembers={vi.fn()} width={320} onResize={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("region", { name: "Pessoas" })).toBeInTheDocument();
    expect(screen.queryByText("Sala de reunião agora")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar para a chamada" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sobre a conversa")).not.toBeInTheDocument();
  });

  it("offers to rejoin after leaving from the call screen", async () => {
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    const realtime = { onEvent: (_fn: (event: RealtimeEvent) => void) => () => {}, send: vi.fn() } as unknown as Realtime;
    const controls = voice();
    const onBack = vi.fn();
    const view = (voiceState: VoiceState) => <VoiceChannel channel={room} voice={controls as unknown as Voice} state={voiceState} participants={[ana]} online
      realtime={realtime} revision={1} self={user} onBack={onBack} />;
    const { rerender } = render(view(state()));
    act(() => { rerender(view(state({ status: "idle", channel: null, since: null, participants: [] }))); });
    expect(screen.getByText("Você saiu da Sala de reunião")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Chat da chamada" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Entrar de novo" }));
    expect(controls.join).toHaveBeenCalledWith(room);
    await userEvent.click(screen.getByRole("button", { name: "Voltar para geral" }));
    expect(onBack).toHaveBeenCalled();
  });
});
