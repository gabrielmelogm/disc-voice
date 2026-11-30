import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Channel } from "@disc-voice/shared";
import type { VoiceState } from "@/lib/voice";
import { ChannelSidebar } from "./ChannelSidebar";

const server = { id: "server-1", name: "Amigos", ownerId: "user-1", icon: null };
const channels: Channel[] = [
  { id: "text-1", serverId: server.id, name: "geral", type: "text" },
  { id: "voice-1", serverId: server.id, name: "sala", type: "voice" },
];
const voiceState = { channel: null, status: "idle", participants: [], speaking: [] } as unknown as VoiceState;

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
