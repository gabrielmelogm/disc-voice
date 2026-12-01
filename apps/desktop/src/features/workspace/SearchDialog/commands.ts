import type { ChosenStatus, Server, User } from "@noxxie/shared";
import { getLocale, lower, type Locale } from "@/i18n";
import { CHOSEN_STATUSES } from "@/lib/presence";
import { workspace } from "@/locales/workspace";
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
  /** The name in Portuguese, which works in every language. */
  name: string;
  /** The name shown in English or Spanish, when it differs; it works in every language too. */
  names?: Partial<Record<Exclude<Locale, "pt-BR">, string>>;
  aliases?: string[];
  /** In the current language (a getter). */
  description: string;
  /** Argument shown after the name, as in `/dm <pessoa>`; in the current language (a getter). */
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

const t = workspace.t;

/**
 * Every command of the spotlight. Adding a command is adding an entry here.
 * Texts are getters, so they follow the language at the time they are shown.
 * Every name and alias, in any language, works whatever the app's language.
 */
export const COMMANDS: Command[] = [
  {
    name: "invite",
    names: { es: "invitar" },
    aliases: ["convite", "invitacion"],
    get description() { return t("cmdInvite"); },
    get usage() { return t("cmdInviteUsage"); },
    targets: serverTargets,
    unavailable: (ctx, target) => {
      if (target) return null;
      if (!ctx.server) return t("cmdInviteNoServer");
      return ctx.canInvite ? null : t("cmdInviteNoPermission");
    },
    run: async (ctx, target) => {
      // The API checks "Criar convite" on any server, as for the invite button.
      await ctx.copyInvite((target?.server ?? ctx.server!).id);
      return { notice: t("cmdInviteCopied") };
    },
  },
  {
    name: "dm",
    aliases: ["mensagem", "message", "mensaje"],
    get description() { return t("cmdDm"); },
    get usage() { return t("cmdDmUsage"); },
    argRequired: true,
    targets: (ctx, text) => rankByName(ctx.people, text, p => p.name, TARGET_LIMIT)
      .map(user => ({ id: user.id, label: user.name, detail: user.pronouns || undefined, kind: "person", user })),
    unavailable: (ctx, target) => target || ctx.people.length ? null : t("cmdDmNoPeople"),
    run: async (ctx, target) => { if (target?.user) await ctx.messagePerson(target.user); },
  },
  {
    name: "config",
    names: { en: "settings", es: "ajustes" },
    aliases: ["configurações", "configuracoes", "configuracion"],
    get description() { return t("cmdConfig"); },
    unavailable: () => null,
    run: ctx => ctx.openSettings(),
  },
  {
    name: "servidor",
    names: { en: "server" },
    get description() { return t("cmdServer"); },
    unavailable: ctx => !ctx.server ? t("cmdServerNone")
      : ctx.canServerSettings ? null : t("cmdServerNoPermission"),
    run: ctx => ctx.openServerSettings(),
  },
  {
    name: "mute",
    names: { es: "silenciar" },
    aliases: ["mutar"],
    get description() { return t("cmdMute"); },
    unavailable: () => null,
    run: ctx => ctx.toggleMute(),
  },
  {
    name: "deafen",
    names: { es: "ensordecer" },
    aliases: ["ensurdecer"],
    get description() { return t("cmdDeafen"); },
    unavailable: () => null,
    run: ctx => ctx.toggleDeafen(),
  },
  {
    name: "sair",
    names: { en: "leave", es: "salir" },
    get description() { return t("cmdLeave"); },
    unavailable: ctx => ctx.inCall ? null : t("cmdLeaveNotInCall"),
    run: ctx => ctx.leaveCall(),
  },
  {
    name: "status",
    names: { es: "estado" },
    get description() { return t("cmdStatus"); },
    // "<online|ausente|não perturbe>", from the statuses' names.
    get usage() { return `<${CHOSEN_STATUSES.map(status => lower(status.label)).join("|")}>`; },
    argRequired: true,
    targets: (_ctx, text) => CHOSEN_STATUSES
      .filter(status => matchScore(status.label, text) || matchScore(status.value, text))
      .map(status => ({ id: status.value, label: status.label, detail: status.hint, kind: "status" })),
    unavailable: () => null,
    run: (ctx, target) => { if (target) ctx.setStatus(target.id as ChosenStatus); },
  },
  {
    name: "ajuda",
    names: { en: "help", es: "ayuda" },
    get description() { return t("cmdHelp"); },
    unavailable: () => null,
    run: () => ({ query: "/" }),
  },
];

/** The name shown for a command in the current language ("/leave", "/salir", "/sair"). */
export function commandName(command: Command) {
  const locale = getLocale();
  return (locale !== "pt-BR" && command.names?.[locale]) || command.name;
}

/** Every name a command answers to, in any language. */
const allNames = (c: Command) => [c.name, ...Object.values(c.names ?? {}).filter(n => n !== undefined), ...(c.aliases ?? [])];

/** The command with exactly this name or alias. */
export function findCommand(name: string): Command | undefined {
  const n = normalize(name);
  return COMMANDS.find(c => allNames(c).some(a => normalize(a) === n));
}

/** Commands whose name or alias matches what was typed, best first. */
export function matchCommands(name: string): Command[] {
  const score = (c: Command) => Math.max(...allNames(c).map(a => matchScore(a, name)));
  return COMMANDS.map((command, index) => ({ command, index, score: score(command) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.command);
}
