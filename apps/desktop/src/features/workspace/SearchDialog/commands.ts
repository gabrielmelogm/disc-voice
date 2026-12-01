import type { ChosenStatus, Server, User } from "@noxxie/shared";
import { CHOSEN_STATUSES } from "@/lib/presence";
import { matchScore, normalize, rankByName } from "./spotlight";

/** What the commands can see and do in the app. */
export interface CommandContext {
  /** The open server, if any. */
  server: Server | null;
  servers: Server[];
  /** Whether the user may create invites to the open server. */
  canInvite: boolean;
  /** Whether the user may open the open server's settings. */
  canServerSettings: boolean;
  inCall: boolean;
  muted: boolean;
  deafened: boolean;
  /** People the user can message: DM contacts first, then members of the open server. */
  people: User[];
  copyInvite: (serverId: string) => Promise<void>;
  openSettings: () => void;
  openServerSettings: () => void;
  messagePerson: (person: User) => Promise<void>;
  toggleMute: () => void;
  toggleDeafen: () => void;
  leaveCall: () => void;
  setStatus: (status: ChosenStatus) => void;
}

/** An argument suggestion: a server, a person or a status. */
export interface CommandTarget {
  id: string;
  label: string;
  detail?: string;
  kind: "server" | "person" | "status";
  server?: Server;
  user?: User;
}

/** void closes the spotlight; a notice shows inside it; a query replaces what was typed. */
export type CommandResult = void | { notice: string } | { query: string };

export interface Command {
  name: string;
  aliases?: string[];
  description: string;
  /** Argument shown after the name, as in `/dm <pessoa>`. */
  usage?: string;
  /** Whether the command can't run without an argument. */
  argRequired?: boolean;
  /** Argument suggestions for what was typed after the name. */
  targets?: (ctx: CommandContext, text: string) => CommandTarget[];
  /** Why the command can't run now (with that argument), or null when it can. */
  unavailable: (ctx: CommandContext, target: CommandTarget | null) => string | null;
  run: (ctx: CommandContext, target: CommandTarget | null) => CommandResult | Promise<CommandResult>;
}

const TARGET_LIMIT = 8;

const serverTargets = (ctx: CommandContext, text: string): CommandTarget[] =>
  rankByName(ctx.servers, text, s => s.name, TARGET_LIMIT).map(server => ({ id: server.id, label: server.name, kind: "server", server }));

/** Every command of the spotlight. Adding a command is adding an entry here. */
export const COMMANDS: Command[] = [
  {
    name: "invite",
    aliases: ["convite"],
    description: "Copia o link de convite do servidor aberto ou do servidor informado.",
    usage: "[servidor]",
    targets: serverTargets,
    unavailable: (ctx, target) => {
      if (target) return null;
      if (!ctx.server) return "Abra um servidor ou informe qual.";
      return ctx.canInvite ? null : "Você não tem a permissão “Criar convite” neste servidor.";
    },
    run: async (ctx, target) => {
      // The API checks "Criar convite" on any server, as for the invite button.
      await ctx.copyInvite((target?.server ?? ctx.server!).id);
      return { notice: "Convite copiado" };
    },
  },
  {
    name: "dm",
    aliases: ["mensagem"],
    description: "Abre a conversa privada com a pessoa.",
    usage: "<pessoa>",
    argRequired: true,
    targets: (ctx, text) => rankByName(ctx.people, text, p => p.name, TARGET_LIMIT)
      .map(user => ({ id: user.id, label: user.name, detail: user.pronouns || undefined, kind: "person", user })),
    unavailable: (ctx, target) => target || ctx.people.length ? null : "Nenhuma pessoa disponível para conversar.",
    run: async (ctx, target) => { if (target?.user) await ctx.messagePerson(target.user); },
  },
  {
    name: "config",
    aliases: ["configurações", "configuracoes"],
    description: "Abre as configurações do app.",
    unavailable: () => null,
    run: ctx => ctx.openSettings(),
  },
  {
    name: "servidor",
    aliases: ["server"],
    description: "Abre as configurações do servidor aberto.",
    unavailable: ctx => !ctx.server ? "Nenhum servidor aberto."
      : ctx.canServerSettings ? null : "Você não tem permissão para configurar este servidor.",
    run: ctx => ctx.openServerSettings(),
  },
  {
    name: "mute",
    aliases: ["mutar"],
    description: "Liga ou desliga o microfone na chamada.",
    unavailable: ctx => ctx.inCall ? null : "Você não está em uma chamada.",
    run: ctx => ctx.toggleMute(),
  },
  {
    name: "deafen",
    aliases: ["ensurdecer"],
    description: "Liga ou desliga o áudio da chamada.",
    unavailable: ctx => ctx.inCall ? null : "Você não está em uma chamada.",
    run: ctx => ctx.toggleDeafen(),
  },
  {
    name: "sair",
    aliases: ["leave"],
    description: "Sai da chamada de voz atual.",
    unavailable: ctx => ctx.inCall ? null : "Você não está em uma chamada.",
    run: ctx => ctx.leaveCall(),
  },
  {
    name: "status",
    description: "Troca o seu status.",
    usage: "<online|ausente|não perturbe>",
    argRequired: true,
    targets: (_ctx, text) => CHOSEN_STATUSES
      .filter(status => matchScore(status.label, text) || matchScore(status.value, text))
      .map(status => ({ id: status.value, label: status.label, detail: status.hint, kind: "status" })),
    unavailable: () => null,
    run: (ctx, target) => { if (target) ctx.setStatus(target.id as ChosenStatus); },
  },
  {
    name: "ajuda",
    aliases: ["help"],
    description: "Lista todos os comandos.",
    unavailable: () => null,
    run: () => ({ query: "/" }),
  },
];

/** The command with exactly this name or alias. */
export function findCommand(name: string): Command | undefined {
  const n = normalize(name);
  return COMMANDS.find(c => c.name === n || c.aliases?.some(a => normalize(a) === n));
}

/** Commands whose name or alias matches what was typed, best first. */
export function matchCommands(name: string): Command[] {
  const score = (c: Command) => Math.max(matchScore(c.name, name), ...(c.aliases ?? []).map(a => matchScore(a, name)));
  return COMMANDS.map((command, index) => ({ command, index, score: score(command) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.command);
}
