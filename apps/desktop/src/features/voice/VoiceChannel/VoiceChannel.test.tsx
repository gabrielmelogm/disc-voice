import { DEFAULT_INPUT } from "@/lib/voiceInput";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, RealtimeEvent, User, VoiceParticipant } from "@noxxie/shared";
import { ScreenAnnotations } from "@/lib/annotations";
import { desktopDrawing } from "@/lib/desktopOverlay";
import { api } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import type { CallLatency, Voice, VoiceState } from "@/lib/voice";
import { speakingStore } from "@/test/speaking";
import { CameraButton, DeafenButton, MicButton, ScreenButton } from "@/features/workspace/AppBar";
import { arrangeTiles, callShares, CallStatus, mainShare, moveTile, signalLevel, VoiceChannel } from "./VoiceChannel";
import { ServerRolesProvider } from "@/features/servers/ServerRoles";
import { serverRoles } from "@/test/serverRoles";

const channel = { id: "voice-1", serverId: "server-1", name: "conversa", type: "voice" as const };
const user = { id: "user-1", email: "amigo@example.com", name: "Amigo" };
const self: VoiceParticipant = { peerId: "self", user, muted: false, deafened: false, screen: false };
const friend: VoiceParticipant = { peerId: "friend", user: { ...user, id: "user-2", name: "Bia" }, muted: false, deafened: false, screen: false };
/** Bia sharing her screen. */
const sharer: VoiceParticipant = { ...friend, screen: true };
const caio: VoiceParticipant = { peerId: "caio", user: { ...user, id: "user-5", name: "Caio Lima" }, muted: false, deafened: false, screen: true };

function state(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    status: "connected", channel, since: null, participants: [self, friend], muted: false, deafened: false, error: "",
    devices: [], inputId: "", outputId: "", playbackBlocked: false, deviceBusy: false, peerId: "self",
    screenSupported: true, native: false, screen: "idle", screenInfo: null, localScreen: null, watchingOwnScreen: false, remoteScreens: {}, focusedScreen: null, pausedScreens: {}, screenPausedBy: {},
    shareAudio: true, screenAudio: false, screenVolumes: {}, voiceVolumes: {}, serverMuted: false, notice: "", input: { ...DEFAULT_INPUT }, talking: false, pttTrigger: null, pttError: "", screenQuality: "1080p", screenFrameRate: 30, screenShare: null, drawPolicy: { mode: "everyone", allowed: [] }, screenOverlay: true,
    cameraSupported: true, camera: "idle", cameraId: "", cameraQuality: "360p", cameras: [], localCamera: null, remoteCameras: {},
    cameraError: "", cameraPresence: "unknown", cameraLabel: "",
    ...overrides,
  };
}

function realtime() {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  return {
    client: {
      onEvent: (fn: (event: RealtimeEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      send: vi.fn(),
    } as unknown as Realtime,
    emit: (event: RealtimeEvent) => act(() => listeners.forEach(listener => listener(event))),
  };
}

/** Props of the room chat, with an empty history. */
function chat() {
  vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
  return { realtime: realtime().client, revision: 1 };
}

function voice(partial: Partial<CallLatency> = {}, speaking: string[] = []) {
  const latency: CallLatency = { peers: {}, server: null, routes: {}, ...partial };
  return {
    getLatency: () => latency, subscribeLatency: () => () => {}, ...speakingStore(speaking),
    startScreen: vi.fn().mockResolvedValue(undefined), stopScreen: vi.fn(), focusScreen: vi.fn(), setScreenPaused: vi.fn(), watchOwnScreen: vi.fn(), join: vi.fn(), leave: vi.fn(), hangUp: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn(),
    startCamera: vi.fn().mockResolvedValue(undefined), stopCamera: vi.fn(), setCamera: vi.fn(), setCameraQuality: vi.fn(), refreshCameras: vi.fn().mockResolvedValue(undefined),
    setInput: vi.fn().mockResolvedValue(undefined), setOutput: vi.fn().mockResolvedValue(undefined), refreshDevices: vi.fn().mockResolvedValue(undefined),
    annotations: new ScreenAnnotations({ send: vi.fn() }, () => ({ channelId: null, peerId: "", participants: [] }), () => undefined),
  };
}

const device = (kind: MediaDeviceKind, deviceId: string, label: string) => ({ kind, deviceId, label, groupId: "", toJSON: () => ({}) }) as MediaDeviceInfo;

describe("VoiceChannel audio controls in the app bar", () => {
  const devices = [device("audioinput", "mic-usb", "Headset USB"), device("audiooutput", "out-usb", "Fone USB")];

  it("switches the microphone and the output in the middle of the call", async () => {
    const controls = voice();
    const onMenu = vi.fn();
    const onPicked = vi.fn();
    const props = { voice: controls as unknown as Voice, onMenu, onPicked, onVoiceSettings: vi.fn() };
    const view = render(<MicButton {...props} state={state({ devices, native: true })} menuOpen={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher microfone e saída de áudio" }));
    expect(controls.refreshDevices).toHaveBeenCalledOnce();
    expect(onMenu).toHaveBeenCalledOnce();
    view.rerender(<MicButton {...props} state={state({ devices, native: true })} menuOpen />);
    const [systemInput] = screen.getAllByRole("menuitemradio", { name: "Padrão do sistema" });
    expect(systemInput).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Headset USB" }));
    expect(controls.setInput).toHaveBeenCalledWith("mic-usb");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Fone USB" }));
    expect(controls.setOutput).toHaveBeenCalledWith("out-usb");
    expect(onPicked).toHaveBeenCalledTimes(2);
  });

  it("marks the chosen devices and warns when one is unplugged", () => {
    render(<MicButton voice={voice() as unknown as Voice} state={state({ devices, native: true, inputId: "gone", outputId: "out-usb" })} menuOpen onMenu={vi.fn()} onPicked={vi.fn()} onVoiceSettings={vi.fn()} />);
    expect(screen.getByText("O microfone escolhido não está conectado.")).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Fone USB" })).toHaveAttribute("aria-checked", "true");
  });

  it("does not switch the microphone while a device change is in progress", () => {
    render(<MicButton voice={voice() as unknown as Voice} state={state({ devices, native: true, deviceBusy: true })} menuOpen onMenu={vi.fn()} onPicked={vi.fn()} onVoiceSettings={vi.fn()} />);
    expect(screen.getByRole("menuitemradio", { name: "Headset USB" })).toBeDisabled();
  });

  it("mutes from the main part of the button", async () => {
    const controls = voice();
    render(<MicButton voice={controls as unknown as Voice} state={state()} menuOpen={false} onMenu={vi.fn()} onPicked={vi.fn()} onVoiceSettings={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Silenciar microfone" }));
    expect(controls.toggleMute).toHaveBeenCalledOnce();
  });

  it("turns the received audio off and on next to the microphone", async () => {
    const controls = voice();
    const view = render(<DeafenButton voice={controls as unknown as Voice} state={state()} />);
    await userEvent.click(screen.getByRole("button", { name: "Desativar áudio recebido" }));
    expect(controls.toggleDeafen).toHaveBeenCalledOnce();
    view.rerender(<DeafenButton voice={controls as unknown as Voice} state={state({ deafened: true })} />);
    expect(screen.getByRole("button", { name: "Ativar áudio recebido" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows what each call button does with its shortcut", () => {
    const controls = voice() as unknown as Voice;
    render(<>
      <MicButton voice={controls} state={state()} menuOpen={false} onMenu={vi.fn()} onPicked={vi.fn()} onVoiceSettings={vi.fn()} />
      <DeafenButton voice={controls} state={state()} />
      <ScreenButton voice={controls} state={state()} />
    </>);
    expect(screen.getAllByRole("tooltip", { hidden: true }).map(hint => hint.textContent)).toEqual([
      "Silenciar microfoneCtrlD", "Desativar áudio recebidoCtrlM", "Compartilhar telaCtrlShiftS",
    ]);
    expect(screen.getByRole("button", { name: "Silenciar microfone" })).toHaveAttribute("aria-keyshortcuts", "Control+D");
    expect(screen.getByRole("button", { name: "Compartilhar tela" })).not.toHaveAttribute("title");
  });
});

describe("VoiceChannel screen sharing", () => {
  beforeEach(() => {
    // jsdom has no modal dialogs.
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
    });
  });

  it("starts and stops sharing from the app bar call controls", async () => {
    const controls = voice();
    const view = render(<><ScreenButton voice={controls as unknown as Voice} state={state()} /><VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice} state={state()} participants={[self, friend]} online /></>);
    await userEvent.click(screen.getByRole("button", { name: "Compartilhar tela" }));
    await userEvent.click(screen.getByRole("button", { name: "Escolher tela" }));
    expect(controls.startScreen).toHaveBeenCalledOnce();
    view.rerender(<><ScreenButton voice={controls as unknown as Voice} state={state({ screen: "picking" })} /><VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice} state={state({ screen: "picking" })} participants={[self, friend]} online /></>);
    expect(screen.getByText(/Escolha uma tela ou janela/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar escolha da tela" }));
    expect(controls.stopScreen).toHaveBeenCalledOnce();
  });

  it("disables sharing where native capture is unavailable", () => {
    render(<ScreenButton voice={voice() as unknown as Voice} state={state({ screenSupported: false })} />);
    expect(screen.queryByRole("button", { name: "Compartilhar tela" })).toBeNull();
    expect(screen.getByRole("button", { name: "Compartilhar tela (indisponível)" })).toBeDisabled();
  });

  it("shows who is sharing and their screen once it arrives", () => {
    const controls = voice() as unknown as Voice;
    const view = render(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state()} participants={[self, sharer]} online />);
    expect(screen.getByRole("heading", { name: "Tela de Bia" })).toBeVisible();
    expect(screen.getByText("AO VIVO")).toBeVisible();
    expect(screen.getByText("1 assistindo")).toBeVisible();
    expect(screen.getByText("Recebendo a tela de Bia…")).toBeVisible();
    // Bia keeps her own tile next to her screen.
    expect(screen.getByRole("listitem", { name: /^Bia\./ })).toBeVisible();
    const stream = {} as MediaStream;
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ remoteScreens: { friend: stream } })} participants={[self, sharer]} online />);
    expect(screen.getByLabelText<HTMLVideoElement>("Tela de Bia", { selector: "video" }).srcObject).toBe(stream);
  });

  it("keeps one screen in focus and the others as thumbnails", async () => {
    const controls = voice();
    const bia = {} as MediaStream, caioScreen = {} as MediaStream, ours = {} as MediaStream;
    const props = { ...chat(), channel, voice: controls as unknown as Voice, participants: [self, sharer, caio], online: true };
    const view = render(<VoiceChannel {...props} state={state({ remoteScreens: { friend: bia, caio: caioScreen }, localScreen: ours, screen: "live" })} />);
    // The first screen received goes in focus; the others (ours too) are thumbnails.
    expect(screen.getByRole("heading", { name: "Tela de Bia" })).toBeVisible();
    const strip = screen.getByRole("list", { name: "Outras telas e participantes" });
    expect(within(strip).getByLabelText("Tela de Caio Lima")).toBeInTheDocument();
    // Ours is not drawn until we ask to see it.
    expect(within(strip).queryByLabelText("Sua tela")).toBeNull();
    expect(within(strip).getByRole("button", { name: "Ver minha tela" })).toBeInTheDocument();
    expect(screen.getAllByLabelText("Tela de Bia", { selector: "video" })).toHaveLength(1);

    await userEvent.click(within(strip).getByRole("button", { name: /^Colocar em destaque a tela de Caio Lima\./ }));
    expect(controls.focusScreen).toHaveBeenCalledWith("caio");
    view.rerender(<VoiceChannel {...props} state={state({ remoteScreens: { friend: bia, caio: caioScreen }, localScreen: ours, screen: "live", focusedScreen: "caio" })} />);
    expect(screen.getByRole("heading", { name: "Tela de Caio Lima" })).toBeVisible();
    expect(within(strip).getByLabelText("Tela de Bia")).toBeInTheDocument();
  });

  it("stops and resumes receiving a screen, from the focus or its thumbnail", async () => {
    const controls = voice();
    const props = { ...chat(), channel, voice: controls as unknown as Voice, participants: [self, sharer, caio], online: true };
    const screens = { friend: {} as MediaStream, caio: {} as MediaStream };
    const view = render(<VoiceChannel {...props} state={state({ remoteScreens: screens })} />);
    await userEvent.click(screen.getByRole("button", { name: "Parar de receber" }));
    expect(controls.setScreenPaused).toHaveBeenCalledWith("friend", true);
    await userEvent.click(screen.getByRole("button", { name: "Parar de receber a tela de Caio" }));
    expect(controls.setScreenPaused).toHaveBeenCalledWith("caio", true);

    // Chosen while paused: the focus says so and brings it back.
    view.rerender(<VoiceChannel {...props} state={state({ remoteScreens: screens, pausedScreens: { friend: true }, focusedScreen: "friend" })} />);
    expect(screen.getByText("Você parou de receber a tela de Bia")).toBeVisible();
    expect(screen.queryByLabelText("Tela de Bia", { selector: "video" })).toBeNull();
    expect(screen.getByText("1 assistindo")).toBeVisible();
    const back = screen.getAllByRole("button", { name: "Voltar a receber" });
    expect(back).toHaveLength(2);
    await userEvent.click(back[1]);
    expect(controls.setScreenPaused).toHaveBeenLastCalledWith("friend", false);
  });

  it("reorders screen thumbnails among the tiles by dragging or with Alt and the arrows", () => {
    const room = { ...channel, id: "voice-screens-order" };
    const props = { ...chat(), channel: room, voice: voice() as unknown as Voice, participants: [self, sharer, caio], online: true };
    render(<VoiceChannel {...props} state={state({ channel: room, remoteScreens: { friend: {} as MediaStream, caio: {} as MediaStream } })} />);
    const strip = screen.getByRole("list", { name: "Outras telas e participantes" });
    const order = () => within(strip).getAllByRole("listitem").map(item =>
      item.querySelector("[data-reorder]") ? `tela ${within(item).getByText(/Caio|Bia/).textContent}` : item.getAttribute("aria-label")!.split(/[ .]/)[0]);
    expect(order()).toEqual(["tela Caio Lima", "Amigo", "Bia", "Caio"]);

    const [thumb, , , last] = within(strip).getAllByRole("listitem");
    const layout = rowLayout();
    dragOnto(thumb, last);
    expect(order()).toEqual(["Amigo", "Bia", "Caio", "tela Caio Lima"]);
    layout.restore();

    fireEvent.keyDown(within(strip).getByRole("button", { name: /^Colocar em destaque a tela de Caio Lima\./ }), { key: "ArrowLeft", altKey: true });
    expect(order()).toEqual(["Amigo", "Bia", "tela Caio Lima", "Caio"]);
  });

  it("puts the screen in focus first when nothing was chosen, among the ones still received", () => {
    const shares = callShares(state({ pausedScreens: { friend: true }, localScreen: {} as MediaStream }), [self, sharer, caio]);
    expect(shares.map(share => share.peerId)).toEqual(["friend", "caio", "self"]);
    expect(mainShare(shares, null)?.peerId).toBe("caio");
    expect(mainShare(shares, "friend")?.peerId).toBe("friend");
    expect(mainShare(shares, "gone")?.peerId).toBe("caio");
    expect(mainShare(shares.slice(2), null)?.peerId).toBe("self");
  });

  it("says when our screen is in focus, with a way to stop it", async () => {
    const controls = voice();
    render(<VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice}
      state={state({ screen: "live", localScreen: {} as MediaStream, screenPausedBy: { friend: true } })} participants={[self, friend, { ...caio, screen: false }]} online />);
    expect(screen.getByRole("heading", { name: "Sua tela" })).toBeVisible();
    // Bia stopped receiving it.
    expect(screen.getByText("1 assistindo")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Parar de receber" })).toBeNull();
    expect(screen.getByText("Você está compartilhando sua tela")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Parar" }));
    expect(controls.stopScreen).toHaveBeenCalledOnce();
  });

  it("starts without drawing our own screen, and shows or hides it on request", async () => {
    const controls = voice();
    const props = { ...chat(), channel, voice: controls as unknown as Voice, participants: [self, friend], online: true };
    const view = render(<VoiceChannel {...props} state={state({ screen: "live", localScreen: {} as MediaStream })} />);
    // Nothing drawn: a note says the others still see it.
    expect(screen.queryByLabelText("Sua tela", { selector: "video" })).toBeNull();
    expect(screen.getByText("Sua tela não aparece aqui")).toBeVisible();
    const [header, note] = screen.getAllByRole("button", { name: "Ver minha tela" });
    await userEvent.click(header);
    expect(controls.watchOwnScreen).toHaveBeenLastCalledWith(true);
    await userEvent.click(note);
    expect(controls.watchOwnScreen).toHaveBeenCalledTimes(2);

    view.rerender(<VoiceChannel {...props} state={state({ screen: "live", localScreen: {} as MediaStream, watchingOwnScreen: true })} />);
    expect(screen.getByLabelText("Sua tela", { selector: "video" })).toBeInTheDocument();
    expect(screen.queryByText("Sua tela não aparece aqui")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Esconder minha tela" }));
    expect(controls.watchOwnScreen).toHaveBeenLastCalledWith(false);
  });

  it("shows our hidden screen when we take the pointer to it", async () => {
    const controls = voice();
    render(<VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice} participants={[self, friend]} online
      state={state({ screen: "live", localScreen: {} as MediaStream })} />);
    // Who asks to draw stays in sight while the picture is hidden.
    await userEvent.click(screen.getByRole("button", { name: "Apontar" }));
    expect(controls.watchOwnScreen).toHaveBeenCalledWith(true);
  });

  it("puts the screen in focus in full screen from its button", async () => {
    const requestFullscreen = vi.fn(function (this: HTMLElement) {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: this });
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    const exitFullscreen = vi.fn(() => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: requestFullscreen });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFullscreen });
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    const stream = {} as MediaStream;
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ remoteScreens: { friend: stream } })} participants={[self, sharer]} online />);

    await userEvent.click(screen.getByRole("button", { name: "Tela cheia" }));
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(requestFullscreen.mock.contexts[0]).toBe(screen.getByRole("region", { name: "Tela de Bia" }));
    await userEvent.click(screen.getByRole("button", { name: "Sair da tela cheia" }));
    expect(exitFullscreen).toHaveBeenCalledOnce();
  });

  it("draws screens from the native call engine on a canvas", () => {
    const pull = vi.fn(() => new Promise<ArrayBuffer>(() => {}));
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ native: true, remoteScreens: { friend: { pull } } })} participants={[self, sharer]} online />);
    expect(screen.getByLabelText("Tela de Bia", { selector: "canvas" })).toBeInTheDocument();
  });

  it("asks for the quality, the frame rate and the audio every time it shares", async () => {
    const controls = voice();
    render(<ScreenButton voice={controls as unknown as Voice} state={state({ screenQuality: "720p", screenFrameRate: 60, shareAudio: false })} />);
    await userEvent.click(screen.getByRole("button", { name: "Compartilhar tela" }));
    expect(controls.startScreen).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Compartilhar tela" });
    // Starts from the last choices.
    expect(within(dialog).getByRole("radio", { name: /720p/ })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: /^60 fps/ })).toBeChecked();
    expect(within(dialog).getByRole("switch", { name: /Compartilhar o áudio do computador/ })).not.toBeChecked();
    expect(within(dialog).getAllByRole("radio").map(radio => (radio as HTMLInputElement).value)).toEqual(["360p", "720p", "1080p", "30", "60", "everyone", "chosen"]);

    await userEvent.click(within(dialog).getByRole("radio", { name: /1080p/ }));
    await userEvent.click(within(dialog).getByRole("radio", { name: /^30 fps/ }));
    await userEvent.click(within(dialog).getByRole("switch", { name: /Compartilhar o áudio do computador/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Escolher tela" }));
    expect(controls.startScreen).toHaveBeenCalledWith({
      quality: "1080p", frameRate: 30, audio: true, draw: { mode: "everyone", allowed: [] }, overlay: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks who may draw on the screen before sharing it", async () => {
    const controls = voice();
    const twin = { ...friend, peerId: "friend-web" };
    render(<ScreenButton voice={controls as unknown as Voice} state={state({ participants: [self, friend, twin, { ...caio, screen: false }] })} />);
    await userEvent.click(screen.getByRole("button", { name: "Compartilhar tela" }));
    const dialog = screen.getByRole("dialog", { name: "Compartilhar tela" });
    expect(within(dialog).getByRole("radio", { name: /Todos/ })).toBeChecked();

    // Picking people starts from everyone here, once per account and without us.
    await userEvent.click(within(dialog).getByRole("radio", { name: /Escolher/ }));
    expect(within(dialog).getAllByRole("switch", { name: /^Permitir que .* desenhe$/ }).map(s => s.getAttribute("aria-label")))
      .toEqual(["Permitir que Bia desenhe", "Permitir que Caio Lima desenhe"]);
    await userEvent.click(within(dialog).getByRole("switch", { name: "Permitir que Caio Lima desenhe" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Escolher tela" }));
    expect(controls.startScreen).toHaveBeenLastCalledWith(expect.objectContaining({ draw: { mode: "chosen", allowed: ["user-2"] } }));

    // Turning the drawing off for others: only us.
    await userEvent.click(screen.getByRole("button", { name: "Compartilhar tela" }));
    await userEvent.click(screen.getByRole("switch", { name: /Permitir que outras pessoas desenhem/ }));
    expect(screen.queryByRole("radio", { name: /Escolher/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Escolher tela" }));
    expect(controls.startScreen).toHaveBeenLastCalledWith(expect.objectContaining({ draw: { mode: "onlyMe", allowed: [] } }));
  });

  it("cancelling the share dialog shares nothing", async () => {
    const controls = voice();
    render(<ScreenButton voice={controls as unknown as Voice} state={state()} />);
    await userEvent.click(screen.getByRole("button", { name: "Compartilhar tela" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(controls.startScreen).not.toHaveBeenCalled();
  });

  it("shows the quality being shared", () => {
    const stream = {} as MediaStream;
    const live = state({ screen: "live", localScreen: stream, screenAudio: true, screenShare: { quality: "720p", frameRate: 60 } });
    render(<><ScreenButton voice={voice() as unknown as Voice} state={live} /><VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={live} participants={[self, friend]} online /></>);
    expect(screen.getByLabelText("Qualidade: 720p · 60 fps")).toBeVisible();
    expect(screen.getByRole("button", { name: "Parar compartilhamento de tela (720p · 60 fps, com áudio)" })).toBeVisible();
  });

  it("marks screens with audio and sets each one's volume locally", async () => {
    const controls = { ...voice(), setScreenVolume: vi.fn(), toggleScreenMute: vi.fn() };
    const withAudio = { ...sharer, screenAudio: true };
    const stream = {} as MediaStream;
    const view = render(<VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice}
      state={state({ participants: [self, withAudio], remoteScreens: { friend: stream }, screenVolumes: { "user-2": { volume: 0.4, muted: false } } })}
      participants={[self, withAudio]} online />);
    const slider = screen.getByRole("slider", { name: "Volume da tela de Bia" });
    expect(slider).toHaveValue("40");
    fireEvent.change(slider, { target: { value: "75" } });
    expect(controls.setScreenVolume).toHaveBeenCalledWith("user-2", 0.75);
    await userEvent.click(screen.getByRole("button", { name: "Silenciar o áudio da tela de Bia" }));
    expect(controls.toggleScreenMute).toHaveBeenCalledWith("user-2");

    // Without audio: no volume control. Our own screen only shows that it has audio.
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice}
      state={state({ localScreen: stream, screen: "live", screenAudio: true, remoteScreens: { friend: stream } })}
      participants={[self, friend]} online />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByRole("img", { name: "Com áudio do computador" })).toBeVisible();
  });
});

describe("VoiceChannel pointing and drawing on a screen", () => {
  beforeEach(() => {
    localStorage.removeItem("noxxie.screenTool");
    // jsdom lays nothing out: give the screen a size so the drawing layer covers it.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1600, height: 900, right: 1600, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
  });
  afterEach(() => vi.restoreAllMocks());

  /** A call whose drawings go through a real store, with what it sends. */
  function annotated(participants: VoiceParticipant[]) {
    const send = vi.fn();
    const store = new ScreenAnnotations({ send }, () => ({ channelId: channel.id, peerId: "self", participants }), () => user.id);
    return { controls: { ...voice(), annotations: store } as unknown as Voice, send, store };
  }

  it("points at the screen in focus, and draws on it from the tool's menu", async () => {
    const participants = [self, sharer];
    const { controls, send } = annotated(participants);
    render(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ remoteScreens: { friend: {} as MediaStream } })} participants={participants} online />);

    await userEvent.click(screen.getByRole("button", { name: "Apontar" }));
    expect(screen.getByRole("button", { name: "Apontando" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerMove(screen.getByRole("application", { name: /Apontar na tela compartilhada/ }), { clientX: 800, clientY: 225 });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "screen.point", screenId: "friend", at: [5_000, 2_500] }));
    expect(screen.getByText("você apontando")).toBeVisible();
    // Escape puts the tool down and hides our pointer.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(send).toHaveBeenLastCalledWith({ type: "screen.point", screenId: "friend", at: null });
    expect(screen.queryByRole("application")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Escolher entre apontar e desenhar" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Desenhar/ }));
    const toolbar = screen.getByRole("toolbar", { name: "Ferramentas de desenho" });
    await userEvent.click(within(toolbar).getByRole("button", { name: "Marca-texto" }));
    await userEvent.click(within(toolbar).getByRole("button", { name: "Azul" }));
    const area = screen.getByRole("application", { name: "Área de desenho sobre a tela compartilhada" });
    fireEvent.pointerDown(area, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(area, { clientX: 1600, clientY: 900, pointerId: 1 });
    fireEvent.pointerUp(area, { pointerId: 1 });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "screen.draw", screenId: "friend", tool: "marker", color: "blue", points: [[0, 0], [10_000, 10_000]] }));
    // Someone else's pointer shows with their name.
    act(() => (controls.annotations as ScreenAnnotations).handle({ type: "screen.point", channelId: channel.id, screenId: "friend", peerId: "caio", userId: "user-2", at: [10, 10] }));
    expect(screen.getByText("Bia apontando")).toBeVisible();

    await userEvent.click(within(toolbar).getByRole("button", { name: "Apagar meus desenhos" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.erase", screenId: "friend" });
    await userEvent.click(within(toolbar).getByRole("button", { name: "Concluir" }));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("asks to draw when the person sharing picks who draws", async () => {
    const participants = [self, { ...sharer, draw: { mode: "chosen" as const, allowed: [] } }];
    const { controls, send } = annotated(participants);
    render(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ remoteScreens: { friend: {} as MediaStream } })} participants={participants} online />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher entre apontar e desenhar" }));
    const draw = screen.getByRole("menuitemradio", { name: /Desenhar/ });
    expect(draw).toHaveAttribute("aria-disabled", "true");
    expect(draw).toHaveTextContent("Bia não liberou o desenho");
    await userEvent.click(screen.getByRole("button", { name: "Pedir para desenhar" }));
    expect(send).toHaveBeenCalledWith({ type: "screen.ask", screenId: "friend" });
    await userEvent.click(screen.getByRole("button", { name: "Escolher entre apontar e desenhar" }));
    expect(screen.getByRole("button", { name: "Pedido enviado" })).toBeDisabled();
  });

  it("chooses who draws on our screen, answers requests and erases the drawings", async () => {
    const mine = { ...self, screen: true, draw: { mode: "everyone" as const, allowed: [] } };
    const props = { ...chat(), channel, participants: [mine, friend], online: true };
    const { controls, send, store } = annotated(props.participants);
    const view = render(<VoiceChannel {...props} voice={controls} state={state({ screen: "live", localScreen: {} as MediaStream })} />);
    act(() => store.handle({ type: "screen.asked", channelId: channel.id, screenId: "self", user: friend.user as User }));
    expect(screen.getAllByLabelText("1 pedido para desenhar")[0]).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Escolher entre apontar e desenhar" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /Quem pode desenhar/ }));
    const panel = screen.getByRole("complementary", { name: "Quem pode desenhar" });
    // Everyone draws: nobody's switch can be changed until people are picked.
    expect(within(panel).getByRole("switch", { name: "Permitir que Bia desenhe" })).toBeDisabled();
    // Picking people right after "everyone" keeps whoever is in the room.
    await userEvent.click(within(panel).getByRole("radio", { name: "Escolher" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.policy", mode: "chosen", allowed: ["user-2"] });

    const chosen = [{ ...mine, draw: { mode: "chosen" as const, allowed: [] } }, friend];
    view.rerender(<VoiceChannel {...props} participants={chosen} voice={controls} state={state({ screen: "live", localScreen: {} as MediaStream })} />);
    expect(within(panel).getByRole("switch", { name: "Permitir que Bia desenhe" })).not.toBeChecked();
    expect(within(panel).getByText("Bia quer desenhar")).toBeVisible();
    await userEvent.click(within(panel).getByRole("button", { name: "Permitir" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.policy", mode: "chosen", allowed: ["user-2"] });
    await userEvent.click(within(panel).getByRole("radio", { name: "Só eu" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.policy", mode: "onlyMe", allowed: [] });

    await userEvent.click(within(panel).getByRole("button", { name: "Apagar meus desenhos" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.erase", screenId: "self" });
    await userEvent.click(within(panel).getByRole("button", { name: "Apagar todos os desenhos" }));
    expect(send).toHaveBeenLastCalledWith({ type: "screen.erase", screenId: "self", all: true });
    await userEvent.click(within(panel).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("complementary", { name: "Quem pode desenhar" })).toBeNull();
  });

  it("draws on our real screen, through the overlay over it, instead of on the preview", async () => {
    const mine = { ...self, screen: true, draw: { mode: "everyone" as const, allowed: [] } };
    const participants = [mine, friend];
    const { controls } = annotated(participants);
    act(() => desktopDrawing.set({ open: true }));
    render(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ screen: "live", localScreen: {} as MediaStream })} participants={participants} online />);

    await userEvent.click(screen.getByRole("button", { name: "Escolher entre apontar e desenhar" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Desenhar/ }));
    expect(desktopDrawing.get().drawing).toBe(true);
    // The tools and the drawing area are on the overlay, not here.
    expect(screen.queryByRole("toolbar", { name: "Ferramentas de desenho" })).toBeNull();
    expect(screen.queryByRole("application")).toBeNull();
    expect(screen.getByRole("button", { name: "Desenhando" })).toHaveAttribute("aria-pressed", "true");

    // "Concluir" on the overlay puts the tool down here too.
    act(() => desktopDrawing.set({ drawing: false }));
    expect(screen.getByRole("button", { name: "Desenhar" })).toHaveAttribute("aria-pressed", "false");
    act(() => desktopDrawing.set({ open: false }));
  });
});

describe("VoiceChannel webcam", () => {
  it("turns the camera on and off from the app bar", async () => {
    const controls = voice();
    const view = render(<CameraButton voice={controls as unknown as Voice} state={state()} menuOpen={false} onMenu={vi.fn()} onPicked={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Ligar câmera" }));
    expect(controls.startCamera).toHaveBeenCalledOnce();
    view.rerender(<CameraButton voice={controls as unknown as Voice} state={state({ camera: "live" })} menuOpen={false} onMenu={vi.fn()} onPicked={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Desligar câmera" }));
    expect(controls.stopCamera).toHaveBeenCalledOnce();
  });

  it("shows the camera off in red, and dims it with the reason when the webcam is missing", async () => {
    const controls = voice();
    const props = { voice: controls as unknown as Voice, menuOpen: false, onMenu: vi.fn(), onPicked: vi.fn() };
    const view = render(<CameraButton {...props} state={state()} />);
    expect(screen.getByRole("button", { name: "Ligar câmera" })).toHaveClass("off");
    // No notice: just the hint with the action and its shortcut.
    expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent("Ligar câmeraCtrlE");

    view.rerender(<CameraButton {...props} state={state({ cameraId: "cam-9", cameraLabel: "Logitech C920", cameraPresence: "missing" })} />);
    const button = screen.getByRole("button", { name: "Câmera indisponível" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleDescription("Logitech C920 não está disponívelReconecte a câmera ou escolha outra na seta ao lado.");
    expect(screen.getByRole("button", { name: "Escolher câmera e qualidade" })).toBeEnabled();

    view.rerender(<CameraButton {...props} state={state({ cameraPresence: "none" })} />);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Nenhuma câmera encontrada");

    // Other failures keep the button usable and say why.
    view.rerender(<CameraButton {...props} state={state({ cameraPresence: "ready", cameraError: "Acesso à câmera negado." })} />);
    expect(screen.getByRole("button", { name: "Ligar câmera" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Acesso à câmera negado.");
  });

  it("keeps camera errors out of the call status", () => {
    render(<CallStatus voice={voice() as unknown as Voice} state={state({ cameraError: "A câmera selecionada não está disponível.", cameraPresence: "missing" })} onOpen={vi.fn()} />);
    expect(screen.queryByText(/câmera/)).toBeNull();
    expect(screen.queryByLabelText("Chamada atual")).toBeNull();
  });

  it("leaves the connecting progress to the call's screen while it is open", () => {
    const controls = voice() as unknown as Voice;
    const view = render(<CallStatus voice={controls} state={state({ status: "connecting" })} onOpen={vi.fn()} />);
    expect(screen.getByLabelText("Chamada atual")).toHaveTextContent("Conectando áudio…");
    view.rerender(<CallStatus voice={controls} state={state({ status: "connecting" })} viewing onOpen={vi.fn()} />);
    expect(screen.queryByLabelText("Chamada atual")).toBeNull();
    // A failure still needs its card, with the way to try again.
    view.rerender(<CallStatus voice={controls} state={state({ status: "error", error: "A conexão de voz demorou demais." })} viewing onOpen={vi.fn()} />);
    const card = screen.getByLabelText("Chamada atual");
    expect(screen.getByRole("alert")).toHaveTextContent("A conexão de voz demorou demais.");
    expect(screen.getByRole("alert").parentElement).toBe(screen.getByRole("button", { name: /Falha na conexão/ }).parentElement);
    expect(card.lastElementChild).toBe(screen.getByRole("button", { name: "Tentar novamente" }));
  });

  it("chooses the camera and the quality before turning it on", async () => {
    const controls = voice();
    const onMenu = vi.fn();
    const cameras = [{ deviceId: "cam-2", label: "Webcam USB" }];
    const view = render(<CameraButton voice={controls as unknown as Voice} state={state({ cameras })} menuOpen={false} onMenu={onMenu} onPicked={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher câmera e qualidade" }));
    expect(controls.refreshCameras).toHaveBeenCalledOnce();
    expect(onMenu).toHaveBeenCalledOnce();
    view.rerender(<CameraButton voice={controls as unknown as Voice} state={state({ cameras })} menuOpen onMenu={onMenu} onPicked={vi.fn()} />);
    expect(screen.getByRole("menuitemradio", { name: /360p/ })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Webcam USB" }));
    expect(controls.setCamera).toHaveBeenCalledWith("cam-2");
    await userEvent.click(screen.getByRole("menuitemradio", { name: /720p/ }));
    expect(controls.setCameraQuality).toHaveBeenCalledWith("720p");
  });

  it("shows cameras in the tiles: ours mirrored, others as they arrive", () => {
    const controls = voice() as unknown as Voice;
    const camFriend = { ...friend, screen: false, camera: true };
    const local = {} as MediaStream;
    const view = render(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ camera: "live", localCamera: local })} participants={[self, camFriend]} online />);
    expect(screen.getByLabelText<HTMLVideoElement>("Sua câmera").srcObject).toBe(local);
    expect(screen.getByLabelText("Sua câmera")).toHaveClass("mirrored");
    expect(screen.getByText("Carregando câmera…")).toBeVisible();
    const pull = vi.fn(() => new Promise<ArrayBuffer>(() => {}));
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ camera: "live", localCamera: local, remoteCameras: { friend: { pull } } })} participants={[self, camFriend]} online />);
    expect(screen.getByLabelText("Câmera de Bia").tagName).toBe("CANVAS");
    expect(screen.getByLabelText("Câmera de Bia")).not.toHaveClass("mirrored");
    // A camera that was turned off shows the avatar again, even if its track remains.
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={controls} state={state({ remoteCameras: { friend: { pull } } })} participants={[self, { ...camFriend, camera: false }]} online />);
    expect(screen.queryByLabelText("Câmera de Bia")).toBeNull();
    expect(screen.queryByLabelText("Sua câmera")).toBeNull();
  });
});

describe("VoiceChannel camera spotlight", () => {
  const camFriend: VoiceParticipant = { ...friend, camera: true };
  const camCaio: VoiceParticipant = { ...caio, screen: false, camera: true };
  const tile = (name: string) => screen.getByRole("listitem", { name: new RegExp(`^${name}`) });
  const cameras = { friend: {} as MediaStream, caio: {} as MediaStream };

  it("puts a camera in the spotlight with a click and back to the grid from its button", async () => {
    const room = { ...channel, id: "voice-spotlight" };
    render(<VoiceChannel {...chat()} channel={room} voice={voice() as unknown as Voice} state={state({ channel: room, remoteCameras: cameras })} participants={[self, camFriend, camCaio]} online />);
    await userEvent.click(tile("Bia"));
    expect(screen.getByRole("heading", { name: "Câmera de Bia" })).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Câmera de Bia" })).getByLabelText<HTMLVideoElement>("Câmera de Bia", { selector: "video" }).srcObject).toBe(cameras.friend);
    // The others go to the strip; Bia only shows up in the spotlight.
    const strip = screen.getByRole("list", { name: "Outros participantes" });
    expect(within(strip).getAllByRole("listitem").map(item => item.getAttribute("aria-label")!.split(/[ .]/)[0])).toEqual(["Amigo", "Caio"]);
    expect(screen.getAllByLabelText("Câmera de Bia", { selector: "video" })).toHaveLength(1);

    // Another one swaps the spotlight.
    await userEvent.click(tile("Caio"));
    expect(screen.getByRole("heading", { name: "Câmera de Caio Lima" })).toBeVisible();
    expect(within(screen.getByRole("list", { name: "Outros participantes" })).getByRole("listitem", { name: /^Bia\./ })).toBeInTheDocument();

    // The button goes back to the grid.
    await userEvent.click(screen.getByRole("button", { name: "Voltar para a grade" }));
    expect(screen.queryByRole("heading", { name: "Câmera de Caio Lima" })).toBeNull();
    expect(screen.getByRole("list", { name: "Participantes do canal de voz" })).toBeVisible();
  });

  it("ignores clicks on the tile's own controls", async () => {
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ remoteCameras: cameras })} participants={[self, camFriend]} online />);
    await userEvent.click(within(tile("Bia")).getByRole("button", { name: "Bia" }));
    expect(screen.queryByRole("heading", { name: "Câmera de Bia" })).toBeNull();
  });

  it("puts the camera in the spotlight in full screen with a double click", async () => {
    const requestFullscreen = vi.fn(function (this: HTMLElement) {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: this });
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: requestFullscreen });
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ remoteCameras: cameras })} participants={[self, camFriend]} online />);
    await userEvent.click(tile("Bia"));
    await userEvent.dblClick(screen.getByLabelText("Câmera de Bia", { selector: "video" }));
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(requestFullscreen.mock.contexts[0]).toBe(screen.getByRole("region", { name: "Câmera de Bia" }));
    // Still in the spotlight.
    expect(screen.getByRole("heading", { name: "Câmera de Bia" })).toBeVisible();
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
  });

  it("spotlights someone without a camera by their avatar, following the camera on and off", async () => {
    const props = { ...chat(), channel, voice: voice() as unknown as Voice, online: true };
    const view = render(<VoiceChannel {...props} state={state({ remoteCameras: cameras })} participants={[self, friend]} />);
    await userEvent.click(tile("Bia"));
    expect(screen.getByRole("heading", { name: "Bia" })).toBeVisible();
    const stage = screen.getByRole("region", { name: "Bia" });
    expect(within(stage).queryByRole("video")).toBeNull();
    expect(within(stage).getByText("B")).toBeVisible();
    // No picture, no full screen.
    expect(screen.queryByRole("button", { name: "Tela cheia" })).toBeNull();

    // The camera turns on: it takes the avatar's place; off, the avatar comes back, still in the spotlight.
    view.rerender(<VoiceChannel {...props} state={state({ remoteCameras: cameras })} participants={[self, camFriend]} />);
    expect(screen.getByRole("heading", { name: "Câmera de Bia" })).toBeVisible();
    expect(screen.getByLabelText("Câmera de Bia", { selector: "video" })).toBeInTheDocument();
    view.rerender(<VoiceChannel {...props} state={state({ remoteCameras: cameras })} participants={[self, friend]} />);
    expect(screen.getByRole("heading", { name: "Bia" })).toBeVisible();

    // Leaving the call ends it, even if they come back.
    view.rerender(<VoiceChannel {...props} state={state()} participants={[self]} />);
    expect(screen.queryByRole("heading", { name: "Bia" })).toBeNull();
    view.rerender(<VoiceChannel {...props} state={state()} participants={[self, friend]} />);
    expect(screen.queryByRole("heading", { name: "Bia" })).toBeNull();
    expect(screen.getByRole("list", { name: "Participantes do canal de voz" })).toBeVisible();
  });

  it("only spotlights inside the call", async () => {
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ channel: null, status: "idle" })} participants={[friend]} online />);
    await userEvent.click(tile("Bia"));
    expect(screen.queryByRole("heading", { name: "Bia" })).toBeNull();
  });

  it("spotlights our own camera, mirrored", async () => {
    const local = {} as MediaStream;
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ camera: "live", localCamera: local })} participants={[self, friend]} online />);
    await userEvent.click(tile("Amigo"));
    expect(screen.getByRole("heading", { name: "Sua câmera" })).toBeVisible();
    expect(screen.getByLabelText("Sua câmera", { selector: "video" })).toHaveClass("mirrored");
  });

  it("takes the place of a shared screen, with a way back to it", async () => {
    const controls = voice();
    const props = { ...chat(), channel, voice: controls as unknown as Voice, participants: [self, { ...sharer, camera: true }, camCaio], online: true };
    render(<VoiceChannel {...props} state={state({ remoteScreens: { friend: {} as MediaStream }, remoteCameras: cameras })} />);
    expect(screen.getByRole("heading", { name: "Tela de Bia" })).toBeVisible();
    await userEvent.click(tile("Caio"));
    expect(screen.getByRole("heading", { name: "Câmera de Caio Lima" })).toBeVisible();
    // The screen that was in focus waits in the strip.
    const strip = screen.getByRole("list", { name: "Outras telas e participantes" });
    expect(within(strip).getByLabelText("Tela de Bia", { selector: "video" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar para a tela" }));
    expect(screen.getByRole("heading", { name: "Tela de Bia" })).toBeVisible();

    // Picking the screen's thumbnail leaves the spotlight too.
    await userEvent.click(tile("Caio"));
    await userEvent.click(within(screen.getByRole("list", { name: "Outras telas e participantes" })).getByRole("button", { name: /^Colocar em destaque a tela de Bia\./ }));
    expect(controls.focusScreen).toHaveBeenCalledWith("friend");
    expect(screen.getByRole("heading", { name: "Tela de Bia" })).toBeVisible();
  });

  it("spotlights from the participant's menu", async () => {
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ remoteCameras: cameras })} participants={[self, camFriend]} online />);
    // Ourselves too, camera off.
    fireEvent.contextMenu(tile("Amigo"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Colocar em destaque" }));
    expect(screen.getByRole("heading", { name: "Amigo (você)" })).toBeVisible();
    fireEvent.contextMenu(tile("Bia"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Colocar em destaque" }));
    expect(screen.getByRole("heading", { name: "Câmera de Bia" })).toBeVisible();
  });
});

describe("VoiceChannel ping", () => {
  it("shows a signal for everyone in the call, with the ping on hover", async () => {
    render(<VoiceChannel {...chat()} channel={channel} voice={voice({ peers: { friend: 212 }, server: 34 }) as unknown as Voice} state={state()} participants={[self, friend]} online />);
    const friendTile = screen.getByRole("listitem", { name: /^Bia\./ });
    const signal = within(friendTile).getByLabelText("Ping: 212 ms");
    expect(signal).toHaveClass("fair");
    expect(within(signal).getByRole("tooltip", { hidden: true })).toHaveTextContent("Ping: 212 ms");
    const ours = within(screen.getByRole("listitem", { name: /^Amigo \(você\)/ })).getByLabelText("Ping com o servidor: 34 ms");
    expect(ours).toHaveClass("good");
  });

  it("tells a direct connection from one relayed through TURN", () => {
    const view = render(<VoiceChannel {...chat()} channel={channel} voice={voice({ peers: { friend: 30 }, routes: { friend: { family: "ipv6", relay: false } } }) as unknown as Voice} state={state()} participants={[self, friend]} online />);
    expect(screen.getByLabelText("Ping: 30 ms · conexão direta (IPv6)")).toBeInTheDocument();
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={voice({ peers: { friend: 90 }, routes: { friend: { family: "ipv4", relay: true } } }) as unknown as Voice} state={state()} participants={[self, friend]} online />);
    expect(screen.getByLabelText("Ping: 90 ms · via TURN (IPv4)")).toBeInTheDocument();
  });

  it("says it is measuring until a ping arrives, and hides it outside the call", () => {
    const view = render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online />);
    expect(screen.getByLabelText("Ping: medindo…")).toHaveClass("unknown");
    view.rerender(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state({ channel: null, status: "idle" })} participants={[self, friend]} online />);
    expect(screen.queryByLabelText(/Ping/)).toBeNull();
  });

  it("grades the signal like a phone", () => {
    expect(signalLevel(40).tone).toBe("good");
    expect(signalLevel(120).tone).toBe("good");
    expect(signalLevel(200).tone).toBe("fair");
    expect(signalLevel(450).tone).toBe("poor");
    expect(signalLevel(null).tone).toBe("unknown");
  });
});

/**
 * jsdom lays nothing out: puts the items of each list in a row, 188 px wide
 * every 200 px, so the pointer can be dragged from one to another.
 */
function rowLayout() {
  const index = (el: HTMLElement) => el.parentElement ? Array.from(el.parentElement.children).indexOf(el) : 0;
  const spies = [
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) { return this.parentElement; }),
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return index(this) * 200; }),
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(188),
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(106),
  ];
  return { restore: () => spies.forEach(spy => spy.mockRestore()) };
}

/** Drags `item` by the pointer until its center is over `over`, and drops it. */
function dragOnto(item: HTMLElement, over: HTMLElement) {
  const x = (el: HTMLElement) => el.offsetLeft + 10;
  fireEvent.pointerDown(item, { button: 0, pointerId: 1, clientX: x(item), clientY: 10 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x(over), clientY: 10 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x(over), clientY: 10 });
}

describe("VoiceChannel tile order", () => {
  const bob = { ...friend, peerId: "bob", screen: false, user: { ...user, id: "user-3", name: "Bob" } };
  const names = () => screen.getAllByRole("listitem").map(tile => tile.getAttribute("aria-label")!.split(/[ .]/)[0]);

  it("reorders tiles by dragging and keeps the order while the app runs", () => {
    const room = { ...channel, id: "voice-drag" };
    const view = render(<VoiceChannel {...chat()} channel={room} voice={voice() as unknown as Voice} state={state({ channel: room })} participants={[self, friend, bob]} online />);
    expect(names()).toEqual(["Amigo", "Bia", "Bob"]);
    const [first, , last] = screen.getAllByRole("listitem");
    const layout = rowLayout();
    // A press that doesn't move is not a drag.
    fireEvent.pointerDown(last, { button: 0, pointerId: 1, clientX: 410, clientY: 10 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 412, clientY: 10 });
    expect(names()).toEqual(["Amigo", "Bia", "Bob"]);
    // The others make room while it is held; Esc puts it back.
    fireEvent.pointerDown(last, { button: 0, pointerId: 1, clientX: 410, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(names()).toEqual(["Bob", "Amigo", "Bia"]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(names()).toEqual(["Amigo", "Bia", "Bob"]);
    dragOnto(last, first);
    expect(names()).toEqual(["Bob", "Amigo", "Bia"]);
    layout.restore();
    // Leaving the channel view and coming back keeps it; newcomers go last.
    view.unmount();
    const carol = { ...bob, peerId: "carol", user: { ...user, id: "user-4", name: "Carol" } };
    render(<VoiceChannel {...chat()} channel={room} voice={voice() as unknown as Voice} state={state({ channel: room })} participants={[carol, self, friend, bob]} online />);
    expect(names()).toEqual(["Bob", "Amigo", "Bia", "Carol"]);
  });

  it("doesn't drag the tile under its menu's volume slider", () => {
    const room = { ...channel, id: "voice-slider" };
    render(<VoiceChannel {...chat()} channel={room} voice={{ ...voice(), setVoiceVolume: vi.fn() } as unknown as Voice} state={state({ channel: room })} participants={[self, friend, bob]} online />);
    const layout = rowLayout();
    const bobTile = screen.getAllByRole("listitem")[2];
    fireEvent.contextMenu(bobTile);
    // The menu lives in a portal, but React events still bubble to the tile.
    const slider = within(screen.getByRole("menu", { name: "Ações de Bob" })).getByRole("slider");
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 410, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(bobTile).not.toHaveAttribute("data-dragging");
    expect(names()).toEqual(["Amigo", "Bia", "Bob"]);
    layout.restore();
  });

  it("moves the focused tile with Alt and the arrow keys", () => {
    const room = { ...channel, id: "voice-keys" };
    render(<VoiceChannel {...chat()} channel={room} voice={voice() as unknown as Voice} state={state({ channel: room })} participants={[self, friend, bob]} online />);
    fireEvent.keyDown(screen.getAllByRole("listitem")[0], { key: "ArrowRight", altKey: true });
    expect(names()).toEqual(["Bia", "Amigo", "Bob"]);
    fireEvent.keyDown(screen.getAllByRole("listitem")[0], { key: "ArrowLeft", altKey: true });
    expect(names()).toEqual(["Bia", "Amigo", "Bob"]);
    fireEvent.keyDown(screen.getAllByRole("listitem")[2], { key: "ArrowRight" });
    expect(names()).toEqual(["Bia", "Amigo", "Bob"]);
  });

  it("orders by user and moves items", () => {
    const people = [{ user: { id: "a" } }, { user: { id: "b" } }, { user: { id: "c" } }];
    expect(arrangeTiles(people, ["c", "a"]).map(p => p.user.id)).toEqual(["c", "a", "b"]);
    expect(moveTile(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveTile(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  });
});

describe("VoiceChannel room chat", () => {
  beforeEach(() => localStorage.removeItem("noxxie.roomChatOpen"));
  afterEach(() => vi.restoreAllMocks());
  const owner = { ...user, id: "user-2", name: "Bia" };
  const sent = (id: string, content: string, author = user): ChatMessage => ({
    id, channelId: channel.id, clientId: `c-${id}`, author, content, createdAt: new Date().toISOString(),
  });

  it("loads the room history, shows roles and takes messages live", async () => {
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [sent("1", "Começando a pauta", owner)], hasMore: false });
    const live = realtime();
    render(<ServerRolesProvider value={serverRoles(user.id, [{ user: owner, owner: true, roles: [] }])}>
      <VoiceChannel channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online
        realtime={live.client} revision={1} self={user} /></ServerRolesProvider>);
    const panel = screen.getByRole("complementary", { name: "Chat da chamada" });
    expect(await within(panel).findByText("Começando a pauta")).toBeVisible();
    expect(within(panel).getByText("Dono")).toHaveClass("role-badge");
    expect(api.messages).toHaveBeenCalledWith(channel.id, {}, expect.anything());

    live.emit({ type: "message.created", message: sent("2", "Link: https://example.com", owner), channelType: "voice" });
    expect(within(panel).getByText(/Link:/)).toBeVisible();
    // Messages of other channels stay out.
    live.emit({ type: "message.created", message: { ...sent("3", "Em outro canal"), channelId: "text-1" } });
    expect(within(panel).queryByText("Em outro canal")).not.toBeInTheDocument();
  });

  it("sends messages to the voice channel", async () => {
    const chatProps = chat();
    const send = vi.spyOn(api, "sendMessage").mockImplementation(async (_channel, clientId, content) => ({ ...sent("5", content), clientId }));
    render(<VoiceChannel channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online {...chatProps} self={user} />);
    const field = screen.getByRole("textbox", { name: "Mensagem para o chat da sala" });
    expect(field).toHaveAttribute("placeholder", "Escrever em conversa");
    await userEvent.type(field, "Sem microfone hoje{Enter}");
    expect(send).toHaveBeenCalledWith(channel.id, expect.any(String), "Sem microfone hoje");
    expect(await screen.findByText("Sem microfone hoje")).toBeVisible();
    expect(field).toHaveValue("");
  });

  it("closes and reopens the panel without leaving the call", async () => {
    const controls = voice();
    render(<VoiceChannel {...chat()} channel={channel} voice={controls as unknown as Voice} state={state()} participants={[self, friend]} online />);
    await userEvent.click(screen.getByRole("button", { name: "Fechar chat da sala" }));
    expect(screen.queryByRole("complementary", { name: "Chat da chamada" })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Participantes do canal de voz" })).toBeVisible();
    expect(controls.leave).not.toHaveBeenCalled();
    expect(controls.hangUp).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Abrir chat da sala" }));
    expect(screen.getByRole("textbox", { name: "Mensagem para o chat da sala" })).toBeVisible();
  });

  it("pops the chat out into its own window and docks it back when that window closes", async () => {
    const popup = { closed: false, focus: vi.fn(), close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online />);
    await userEvent.click(screen.getByRole("button", { name: "Destacar chat" }));
    expect(open).toHaveBeenCalledWith("/#room-chat/server-1/voice-1", "noxxie-room-chat-voice-1", expect.stringContaining("popup"));
    expect(screen.queryByRole("complementary", { name: "Chat da chamada" })).not.toBeInTheDocument();

    // While out, the call screen brings that window forward instead of opening another.
    await userEvent.click(screen.getByRole("button", { name: "Mostrar a janela do chat da sala" }));
    expect(popup.focus).toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);

    popup.closed = true;
    expect(await screen.findByRole("complementary", { name: "Chat da chamada" }, { timeout: 2000 })).toBeInTheDocument();
  });

  it("keeps the chat docked when the window can't open", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online />);
    await userEvent.click(screen.getByRole("button", { name: "Destacar chat" }));
    expect(await screen.findByText("Não foi possível abrir o chat em outra janela.")).toHaveAttribute("role", "alert");
    expect(screen.getByRole("complementary", { name: "Chat da chamada" })).toBeInTheDocument();
  });

  it("remembers whether the chat was open after leaving the room", async () => {
    const room = () => <VoiceChannel {...chat()} channel={channel} voice={voice() as unknown as Voice} state={state()} participants={[self, friend]} online />;
    const first = render(room());
    await userEvent.click(screen.getByRole("button", { name: "Fechar chat da sala" }));
    // Opening a text channel unmounts the room; coming back mounts it again.
    first.unmount();
    const second = render(room());
    expect(screen.queryByRole("complementary", { name: "Chat da chamada" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Abrir chat da sala" }));
    second.unmount();
    render(room());
    expect(screen.getByRole("complementary", { name: "Chat da chamada" })).toBeInTheDocument();
  });
});

describe("VoiceChannel participant menu", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
    });
  });
  afterEach(() => vi.restoreAllMocks());
  const owner = { ...user, id: "user-3", name: "Dona" };
  const bia = friend.user;
  const stage = { ...channel, id: "voice-2", name: "palco" };
  const moderation = { id: "mod", name: "Voz", color: null, position: 1, permissions: 512 | 1024, everyone: false };
  const everyoneRole = { id: "server", name: "@everyone", color: null, position: 0, permissions: 8, everyone: true };

  function open(options: { moderator?: boolean; participants?: VoiceParticipant[]; volumes?: VoiceState["voiceVolumes"]; speaking?: string[] } = {}) {
    const controls = { ...voice(undefined, options.speaking), setVoiceVolume: vi.fn(), toggleVoiceMute: vi.fn() };
    const roles = serverRoles(user.id, [
      { user: owner, owner: true, roles: [] },
      { user, owner: false, roles: options.moderator ? ["mod"] : [] },
      { user: bia, owner: false, roles: [] },
    ], [moderation, everyoneRole]);
    render(<ServerRolesProvider value={roles}>
      <VoiceChannel channel={channel} voice={controls as unknown as Voice} state={state({ voiceVolumes: options.volumes ?? {} })}
        participants={options.participants ?? [self, friend]} online {...chat()} self={user} rooms={[channel, stage]} />
    </ServerRolesProvider>);
    return controls;
  }
  const tile = (name: string) => screen.getByRole("listitem", { name: new RegExp(`^${name}`) });

  it("sets someone's voice volume and silences them for us only", async () => {
    const controls = open({ volumes: { "user-2": { volume: 1.5, muted: false } } });
    fireEvent.contextMenu(tile("Bia"));
    const menu = screen.getByRole("menu", { name: "Ações de Bia" });
    const slider = within(menu).getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemax", "200");
    expect(slider).toHaveAttribute("aria-valuenow", "150");
    expect(within(menu).getByText("150%")).toBeVisible();
    // A step of 5%.
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(controls.setVoiceVolume).toHaveBeenCalledWith("user-2", 1.45);
    expect(within(menu).getByText("145%")).toBeVisible();
    // Without the permissions, no moderation.
    expect(within(menu).queryByRole("menuitem", { name: "Silenciar no servidor" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Desconectar da chamada" })).not.toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Silenciar para mim" }));
    expect(controls.toggleVoiceMute).toHaveBeenCalledWith("user-2");

    // Our own tile has none of it.
    fireEvent.contextMenu(tile("Amigo"));
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("shows who is silenced, by the moderation or for us", () => {
    open({ participants: [self, { ...friend, muted: true, serverMuted: true }], volumes: { "user-1": { volume: 1, muted: true } } });
    expect(within(tile("Bia")).getByLabelText("Silenciado pela moderação")).toBeInTheDocument();
    expect(within(tile("Bia")).queryByLabelText("Microfone desligado")).not.toBeInTheDocument();
    // Our own volume settings never mark us.
    expect(within(tile("Amigo")).queryByLabelText("Silenciado para você")).not.toBeInTheDocument();
  });

  it("blinks the speaking ring red for whoever we silenced", () => {
    open({ speaking: ["self", "friend"], volumes: { "user-2": { volume: 1, muted: true }, "user-1": { volume: 1, muted: true } } });
    expect(tile("Bia")).toHaveClass("is-speaking", "is-muted-speaking");
    expect(within(tile("Bia")).getByText("Falando, silenciado para você")).toBeInTheDocument();
    // We never silence ourselves: our ring stays green.
    expect(tile("Amigo")).toHaveClass("is-speaking");
    expect(tile("Amigo")).not.toHaveClass("is-muted-speaking");
  });

  it("silences, moves and disconnects for whoever has the permissions", async () => {
    const mute = vi.spyOn(api, "voiceMute").mockResolvedValue(undefined);
    const move = vi.spyOn(api, "voiceMove").mockResolvedValue(undefined);
    const disconnect = vi.spyOn(api, "voiceDisconnect").mockRejectedValue(new Error("Você só pode moderar pessoas com cargos abaixo do seu."));
    open({ moderator: true });
    fireEvent.contextMenu(tile("Bia"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Silenciar no servidor" }));
    expect(mute).toHaveBeenCalledWith(channel.id, "user-2", true);

    fireEvent.contextMenu(tile("Bia"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Mover para outra sala" }));
    const dialog = screen.getByRole("dialog", { name: "Mover Bia" });
    expect(within(dialog).getByRole("combobox", { name: "Sala de voz" })).toHaveDisplayValue("palco");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mover" }));
    expect(move).toHaveBeenCalledWith(channel.id, "user-2", "voice-2");
    expect(screen.queryByRole("dialog", { name: "Mover Bia" })).not.toBeInTheDocument();

    fireEvent.contextMenu(tile("Bia"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Desconectar da chamada" }));
    expect(disconnect).toHaveBeenCalledWith(channel.id, "user-2");
    expect(await screen.findByRole("alert")).toHaveTextContent("Você só pode moderar pessoas com cargos abaixo do seu.");
  });

  it("offers no moderation over the owner", () => {
    open({ moderator: true, participants: [self, { ...friend, peerId: "owner", user: owner }] });
    fireEvent.contextMenu(tile("Dona"));
    const menu = screen.getByRole("menu", { name: "Ações de Dona" });
    expect(within(menu).getByRole("slider")).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Silenciar no servidor" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Mover para outra sala" })).not.toBeInTheDocument();
  });
});
