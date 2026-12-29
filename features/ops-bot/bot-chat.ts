import { BOT_ACTIONS, isBotKind, type BotActionView, type BotDraft, type BotKind } from "@/lib/ops/support-bot/policy";
import {
  amountValue,
  clearField,
  FLOWS,
  hintsFromDraft,
  KIND_ORDER,
  nextField,
  readAmount,
  toRequest,
  usd,
  type Field,
  type FieldKey,
  type Value,
  type Values,
} from "./bot-flow";
import { BotCallError, type CallBot, type ClienteHit, type ClienteInfo, type FreeAccounts } from "./ops-bot-api";

/**
 * La conversación del bot, sin pantalla. Reúne los datos, pide al servidor que los
 * revise y solo ejecuta cuando soporte confirma. Todo cambio crea objetos nuevos.
 */

export type Option = { label: string; detail?: string; order?: string; pick?: Value; tone?: "primary" | "quiet" };

export type Message = {
  id: string;
  from: "yo" | "bot";
  text: string;
  type?: "archivo" | "resumen" | "ok" | "error" | "aviso";
  lines?: string[];
  at?: number;
  action?: BotActionView;
};

type Step = "datos" | "confirmar" | "corregir" | "ejecutando";
export type Flow = {
  kind: BotKind;
  step: Step;
  values: Values;
  hints: Partial<Record<FieldKey, string>>;
  candidates: { key: FieldKey; items: Option[] } | null;
  /** BM que pidió para la cuenta libre. */
  bm: string | null;
  actionId: string | null;
  mustConfirm: string | null;
  checked: boolean;
  needsApproval: boolean;
  previous: { key: FieldKey; values: Values } | null;
};

export type Chat = {
  id: string;
  title: string;
  messages: Message[];
  flow: Flow | null;
  /** Acción de otra persona o ya hecha, abierta para verla. */
  reviewId: string | null;
  at: number;
  read: boolean;
};

export type Feed = { userId: string; isSuperAdmin: boolean; pending: BotActionView[]; recent: BotActionView[] };

export type BotState = {
  chats: Chat[];
  activeId: string;
  /** Chats donde el bot está trabajando → qué está haciendo. */
  busy: Record<string, string>;
  feed: Feed | null;
  feedError: string | null;
  notice: string;
};

export type Attachment = { url: string; image: boolean };
type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const MAX_FILE = 4 * 1024 * 1024;
const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const KEEP_CHATS = 40;
const CANCEL: Option = { label: "Cancelar", order: "cancelar", tone: "quiet" };
const say = (text: string, extra: Partial<Message> = {}): Message => ({ id: newId(), from: "bot", text, ...extra });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Algo falló. Inténtalo de nuevo.");
const emptyChat = (): Chat => ({ id: newId(), title: "Nuevo chat", messages: [], flow: null, reviewId: null, at: Date.now(), read: true });
const WALLET = "Su cartera";

export const actionTitle = (action: BotActionView) => `${action.summary.title} · ${action.clienteName}`;

/** Mensaje con el resultado de una acción terminada o en espera. */
export function outcomeMessage(action: BotActionView): Message {
  const at = Date.now();
  const lines = action.result ? [...(action.result.steps.length > 1 || action.status === "partial" ? action.result.steps : []), ...action.result.notes] : [];
  if (action.stuck) return say("Se cortó antes de terminar. No la repitas: revisa el saldo del cliente y en TikTok.", { type: "aviso", at });
  switch (action.status) {
    case "succeeded":
      return say(action.result?.message ?? "Listo, hecho.", { type: "ok", lines, at });
    case "partial":
      return say(action.result?.message ?? action.error ?? "Quedó a medias.", { type: "aviso", lines: ["Quedó a medias: no la repitas.", ...lines], at });
    case "failed":
      return say(`No se pudo completar. ${action.error ?? ""}`.trim(), {
        type: "error",
        lines: action.amountCents ? ["Mira el saldo del cliente antes de volver a intentarlo."] : [],
        at,
      });
    case "pending_approval":
      return say("Espera la aprobación de un super admin, que ya recibió el aviso. Nada se mueve hasta que apruebe.", { type: "aviso", at });
    case "rejected":
      return say("Un super admin rechazó esta acción. No se hizo ningún cambio.", { type: "error", at });
    case "executing":
      return say("Todavía está en curso. Vuelve a mirarla en un momento.", { type: "aviso", at });
    default:
      return say("Cancelado. No hice ningún cambio.");
  }
}

export class BotChatStore {
  private state: BotState;
  private listeners = new Set<() => void>();
  private files = new Map<string, File>();
  private clientes = new Map<string, Promise<ClienteInfo>>();
  private free: { at: number; data: Promise<FreeAccounts> } | null = null;
  private storageKey: string | null = null;
  private visible = false;
  readonly attachments = new Map<string, Attachment>();
  /** Lo que quedó a medio escribir en cada chat. */
  readonly drafts = new Map<string, string>();

  constructor(
    private readonly call: CallBot,
    private readonly storage: Storage | null,
  ) {
    const first = emptyChat();
    this.state = { chats: [first], activeId: first.id, busy: {}, feed: null, feedError: null, notice: "" };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getState = () => this.state;

  private set(patch: Partial<BotState>) {
    this.state = { ...this.state, ...patch };
    if (patch.chats && this.storageKey) {
      try {
        const chats = this.state.chats
          .filter((c) => c.messages.length)
          .sort((a, b) => b.at - a.at)
          .slice(0, KEEP_CHATS);
        this.storage?.setItem(this.storageKey, JSON.stringify(chats));
      } catch {
        // Sin espacio o en modo privado: la conversación sigue, pero no se guarda.
      }
    }
    this.listeners.forEach((l) => l());
  }

  private chat = (id: string) => this.state.chats.find((c) => c.id === id);
  private patchChat(id: string, patch: Partial<Chat>) {
    this.set({ chats: this.state.chats.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  }
  private patchFlow(id: string, patch: Partial<Flow>) {
    const flow = this.chat(id)?.flow;
    if (flow) this.patchChat(id, { flow: { ...flow, ...patch } });
  }
  private setBusy(id: string, label: string | null) {
    const busy = { ...this.state.busy };
    if (label == null) delete busy[id];
    else busy[id] = label;
    this.set({ busy });
  }

  /** Los chats se guardan por persona: en una PC compartida nadie ve los de otro. */
  private restore(userId: string) {
    if (this.storageKey) return;
    this.storageKey = `ops-bot-chats:${userId}`;
    let saved: Chat[] = [];
    try {
      const raw = JSON.parse(this.storage?.getItem(this.storageKey) ?? "[]") as Chat[];
      if (Array.isArray(raw)) saved = raw.filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages) && (!c.flow || isBotKind(c.flow.kind)));
    } catch {
      // Guardado dañado: se empieza de cero.
    }
    const cut = say("La página se cerró antes de recibir la respuesta. Mira cómo quedó en «Últimas acciones» antes de repetirlo.", { type: "error" });
    saved = saved.map((c) => (c.flow?.step === "ejecutando" ? { ...c, flow: null, messages: [...c.messages, cut] } : c));
    const known = new Set(this.state.chats.map((c) => c.id));
    this.set({ chats: [...this.state.chats, ...saved.filter((c) => !known.has(c.id))] });
  }

  async refresh() {
    try {
      const feed = await this.call<Feed>({ op: "list" });
      this.restore(feed.userId);
      this.set({ feed, feedError: null });
    } catch (error) {
      this.set({ feedError: messageOf(error) });
    }
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) this.patchChat(this.state.activeId, { read: true });
  }

  newChat() {
    const blank = this.state.chats.find((c) => !c.messages.length);
    if (blank) return this.openChat(blank.id);
    const chat = emptyChat();
    this.set({ chats: [chat, ...this.state.chats], activeId: chat.id, notice: "" });
  }

  openChat(id: string) {
    this.set({ activeId: id, notice: "", chats: this.state.chats.map((c) => (c.id === id ? { ...c, read: true } : c)) });
  }

  deleteChat(id: string) {
    const chat = this.chat(id);
    if (!chat || chat.flow?.step === "ejecutando") return;
    if (chat.flow?.actionId) this.dropPrepared(chat.flow.actionId);
    this.files.delete(id);
    const rest = this.state.chats.filter((c) => c.id !== id);
    this.set({ chats: rest });
    if (id !== this.state.activeId) return;
    const next = [...rest].sort((a, b) => b.at - a.at)[0];
    if (next) this.openChat(next.id);
    else this.newChat();
  }

  /** Abre una acción de la lista: para aprobarla, rechazarla o ver cómo quedó. */
  openAction(action: BotActionView) {
    const existing = this.state.chats.find((c) => c.reviewId === action.id);
    // El enlace al comprobante vence: no se guarda con el chat.
    const snapshot: BotActionView = { ...action, voucherUrl: null };
    const messages = [say(action.summary.title, { type: "resumen", action: snapshot })];
    const deciding = action.status === "pending_approval" && this.state.feed?.isSuperAdmin;
    if (deciding) messages.push(say(`${action.actorEmail} pide tu aprobación. ¿Lo hago?`));
    else messages.push(outcomeMessage(action));
    const chat: Chat = { ...(existing ?? emptyChat()), title: actionTitle(action), messages, reviewId: action.id, at: Date.now(), read: true };
    this.set({ chats: [chat, ...this.state.chats.filter((c) => c.id !== chat.id)], activeId: chat.id, notice: "" });
  }

  toggleCheck() {
    const flow = this.chat(this.state.activeId)?.flow;
    if (flow) this.patchFlow(this.state.activeId, { checked: !flow.checked });
  }

  currentField(chat: Chat): Field | null {
    return chat.flow?.step === "datos" ? nextField(chat.flow.kind, chat.flow.values) : null;
  }

  acceptsFile(chat: Chat): boolean {
    if (this.state.busy[chat.id] != null || chat.reviewId) return false;
    return !chat.flow || (chat.flow.step === "datos" && chat.flow.kind === "recargar" && !chat.flow.values.comprobante);
  }

  options(chat: Chat): Option[] {
    if (!chat.messages.length || this.state.busy[chat.id] != null) return [];
    if (chat.reviewId) {
      const waiting = this.state.feed?.pending.some((a) => a.id === chat.reviewId);
      if (waiting && this.state.feed?.isSuperAdmin) {
        return [
          { label: "Aprobar y hacer", order: "aprobar", tone: "primary" },
          { label: "Rechazar", order: "rechazar", tone: "quiet" },
        ];
      }
      return [{ label: "Hacer otra cosa", order: "nuevo" }];
    }
    const flow = chat.flow;
    if (!flow) return KIND_ORDER.map((kind) => ({ label: BOT_ACTIONS[kind].title, order: `accion:${kind}` }));
    if (flow.step === "confirmar") {
      return [{ label: flow.needsApproval ? "Pedir aprobación" : "Confirmar", order: "confirmar", tone: "primary" }, CANCEL];
    }
    if (flow.step === "corregir") {
      return [
        { label: "Revisar otra vez", order: "revisar" },
        ...FLOWS[flow.kind].fields.map((f) => ({ label: `Cambiar ${f.label.toLowerCase()}`, order: `campo:${f.key}` })),
        CANCEL,
      ];
    }
    const field = this.currentField(chat);
    const list: Option[] = [];
    if (field && flow.candidates?.key === field.key) list.push(...flow.candidates.items);
    if (field?.all) list.push({ label: "Todo el saldo", pick: { text: "Todo el saldo", amount: "" } });
    if (field && flow.previous?.key === field.key) list.push({ label: `Dejar ${flow.previous.values[field.key]?.text}`, order: "mantener" });
    return [...list, CANCEL];
  }

  // ---- Lo que hace la persona ----

  sendFile(file: File) {
    const chat = this.chat(this.state.activeId)!;
    if (!this.acceptsFile(chat)) return this.set({ notice: "En este paso no necesito un archivo." });
    if (!FILE_TYPES.includes(file.type)) return this.set({ notice: "Ese archivo no sirve. Adjunta una foto (JPG, PNG o WEBP) o un PDF." });
    if (file.size > MAX_FILE) return this.set({ notice: "El comprobante debe pesar menos de 4 MB." });
    return this.send({ label: file.name || "comprobante", file });
  }

  async send(input: Option & { file?: File }) {
    const id = this.state.activeId;
    const chat = this.chat(id)!;
    const text = input.label.trim().slice(0, 500);
    if (!text || this.state.busy[id] != null) return;
    if (input.order === "nuevo") return this.newChat();
    const mine: Message = { id: newId(), from: "yo", text, ...(input.file ? { type: "archivo" as const } : {}) };
    if (input.file) this.attachments.set(mine.id, { url: URL.createObjectURL(input.file), image: input.file.type.startsWith("image/") });
    this.set({
      notice: "",
      busy: { ...this.state.busy, [id]: "" },
      chats: this.state.chats.map((c) =>
        c.id === id ? { ...c, messages: [...c.messages, mine], at: Date.now(), title: chat.messages.length ? c.title : text.slice(0, 60) } : c,
      ),
    });
    let out: Message[];
    try {
      out = await this.reply(id, { ...input, label: text });
    } catch (error) {
      out = [say(messageOf(error), { type: "error" })];
    }
    this.setBusy(id, null);
    const now = this.chat(id);
    if (now) this.patchChat(id, { messages: [...now.messages, ...out], at: Date.now(), read: this.visible && id === this.state.activeId });
  }

  private async reply(id: string, input: Option & { file?: File }): Promise<Message[]> {
    const { label: text, order, pick, file } = input;
    const chat = this.chat(id)!;
    if (order === "aprobar" || order === "rechazar") return this.decide(chat, order === "aprobar");
    if (chat.reviewId) return [say("Aquí solo se ve esta acción. Para pedir otra, abre un chat nuevo.")];
    if (order?.startsWith("accion:")) return this.start(id, order.slice(7) as BotKind, {});

    const flow = chat.flow;
    if (!flow) {
      if (file) return this.start(id, "recargar", {}, { file });
      const res = await this.call<{ draft?: BotDraft; message?: string }>({ op: "interpret", message: text });
      if (!res.draft) return [say(res.message ?? "Eso no lo puedo hacer.", { type: "aviso", lines: ["Escríbelo de otra forma o elige una opción."] })];
      return this.start(id, res.draft.kind, hintsFromDraft(res.draft), { bm: res.draft.bm });
    }

    if (order === "cancelar" || (!pick && !file && /^cancel(ar|a|o|alo)?[.!]*$/i.test(text))) {
      if (flow.actionId) this.dropPrepared(flow.actionId);
      this.files.delete(id);
      this.patchChat(id, { flow: null });
      return [say("Cancelado. No hice ningún cambio.")];
    }
    if (order === "mantener" && flow.previous) {
      this.patchFlow(id, { values: flow.previous.values, previous: null, candidates: null });
      return this.advance(id);
    }
    if (order?.startsWith("campo:") && (flow.step === "confirmar" || flow.step === "corregir")) {
      const key = order.slice(6) as FieldKey;
      if (flow.actionId) this.dropPrepared(flow.actionId);
      this.patchFlow(id, {
        step: "datos",
        actionId: null,
        candidates: null,
        previous: flow.values[key] ? { key, values: flow.values } : null,
        values: clearField(flow.kind, flow.values, key),
      });
      return this.advance(id);
    }
    if (order === "revisar") {
      this.forget();
      this.patchFlow(id, { step: "datos" });
      return this.advance(id);
    }
    if (flow.step === "confirmar") {
      if (order === "confirmar" || /^(s[ií]|confirmo|confirmar)[.!]*$/i.test(text)) return this.confirm(id);
      return [say("Toca Confirmar o Cancelar. Para corregir un dato, toca el lápiz a su lado.")];
    }
    if (flow.step === "corregir") return [say("Elige abajo el dato que quieres corregir.")];

    if (file) {
      this.files.set(id, file);
      this.put(id, "comprobante", { text: file.name || "comprobante" });
      return this.advance(id);
    }
    const field = nextField(flow.kind, flow.values)!;
    if (pick) {
      this.put(id, field.key, pick);
      return this.advance(id);
    }
    if (field.type === "archivo") return [say("Necesito el archivo. Toca el clip, o pega o arrastra aquí la imagen o el PDF.")];
    const problem = await this.resolve(id, field, text);
    return problem ? [say(problem)] : this.advance(id);
  }

  private async start(id: string, kind: BotKind, hints: Flow["hints"], extra: { file?: File; bm?: string | null } = {}): Promise<Message[]> {
    this.clientes.clear();
    this.files.delete(id);
    if (extra.file) this.files.set(id, extra.file);
    this.patchChat(id, {
      title: BOT_ACTIONS[kind].title,
      flow: {
        kind,
        step: "datos",
        values: extra.file ? { comprobante: { text: extra.file.name || "comprobante" } } : {},
        hints,
        candidates: null,
        bm: extra.bm ?? null,
        actionId: null,
        mustConfirm: null,
        checked: false,
        needsApproval: false,
        previous: null,
      },
    });
    // Las libres tardan en llegar de TikTok: se piden mientras elige al cliente.
    if (kind === "vincular") void this.freeAccounts().catch(() => undefined);
    return [say(`${BOT_ACTIONS[kind].title}. ${extra.file ? "Ya tengo el comprobante." : "Vamos con eso."}`), ...(await this.advance(id))];
  }

  private put(id: string, key: FieldKey, value: Value) {
    const flow = this.chat(id)!.flow!;
    // Si corrige y pone otro cliente, sus cuentas anteriores ya no valen.
    this.patchFlow(id, { values: { ...flow.values, [key]: value }, candidates: null, previous: null });
  }

  /** Avanza hasta la próxima pregunta, o hasta el resumen si ya están todos los datos. */
  private async advance(id: string): Promise<Message[]> {
    const out: Message[] = [];
    for (;;) {
      const chat = this.chat(id);
      const flow = chat?.flow;
      if (!chat || !flow) return out;
      const who = flow.values.cliente?.text;
      this.patchChat(id, { title: `${who ? `${who} · ` : ""}${BOT_ACTIONS[flow.kind].title}` });
      const field = nextField(flow.kind, flow.values);
      if (!field) return [...out, ...(await this.prepare(id))];
      if (field.type === "archivo" && this.files.has(id)) {
        this.put(id, field.key, { text: this.files.get(id)!.name || "comprobante" });
        continue;
      }
      if (flow.candidates?.key === field.key) return [...out, say(this.candidatesQuestion(field, flow.candidates.items))];

      const hint = flow.hints[field.key];
      if (hint) {
        this.patchFlow(id, { hints: { ...flow.hints, [field.key]: undefined } });
        const problem = await this.resolve(id, field, hint);
        if (problem) out.push(say(problem));
        else continue;
      }
      if (field.type === "cuenta") {
        const { items, onlyWallet, empty } = await this.accountChoices(id, field);
        if (empty) {
          out.push(say(empty, { type: "aviso" }));
          this.patchFlow(id, { step: "corregir" });
          return out;
        }
        if (onlyWallet) {
          this.put(id, field.key, onlyWallet);
          continue;
        }
        this.patchFlow(id, { candidates: { key: field.key, items } });
      }
      if (field.type === "libre") {
        const { items, failed } = await this.freeChoices(id);
        this.patchFlow(id, { candidates: items.length ? { key: field.key, items } : null });
        if (failed.length) out.push(say(`TikTok no respondió la lista de cuentas libres del BM ${failed.join(" y ")}.`));
        if (!items.length) return [...out, say("No encontré cuentas libres. Escribe el ID de la cuenta que quieres darle.")];
      }
      return [...out, say(field.ask)];
    }
  }

  private candidatesQuestion(field: Field, items: Option[]): string {
    if (field.type === "monto") return "¿Fue en soles o en dólares?";
    return items.length > 1 ? "Encontré varias coincidencias. ¿Cuál es?" : "Encontré esta coincidencia. ¿Es la correcta?";
  }

  // ---- Buscar clientes y cuentas ----

  private cliente(id: string): Promise<ClienteInfo> {
    let info = this.clientes.get(id);
    if (!info) {
      info = this.call<{ cliente: ClienteInfo }>({ op: "cliente", clienteId: id }).then((r) => r.cliente);
      info.catch(() => this.clientes.delete(id));
      this.clientes.set(id, info);
    }
    return info;
  }

  private freeAccounts(): Promise<FreeAccounts> {
    if (!this.free || Date.now() - this.free.at > 60_000) {
      const data = this.call<FreeAccounts>({ op: "libres" });
      this.free = { at: Date.now(), data };
      data.then((r) => r.failed.length && (this.free = null)).catch(() => (this.free = null));
    }
    return this.free.data;
  }

  private async usableAccounts(flow: Flow, field: Field) {
    const info = await this.cliente(flow.values[field.owner!]!.id!);
    // La misma cuenta no puede ser origen y destino.
    const taken = field.key === "cuentaDestino" && field.owner === "cliente" ? flow.values.cuentaOrigen?.id : null;
    const accounts = info.accounts.filter((a) => a.advertiserId !== taken);
    const movesOut = field.key === "cuentaOrigen" && ["transferir", "recuperar", "entre_clientes"].includes(flow.kind);
    const usable = accounts.filter((a) => (field.receives ? !a.disabled && !a.blocked : !movesOut || a.balanceCents > 0));
    return { info, accounts, usable };
  }

  private accountOption(a: ClienteInfo["accounts"][number]): Option {
    const detail = [a.bmBucket ? `BM ${a.bmBucket}` : null, usd(a.balanceCents), a.disabled ? "inactiva" : null].filter(Boolean).join(" · ");
    return { label: a.name, detail, pick: { text: a.name, id: a.advertiserId } };
  }

  private async accountChoices(id: string, field: Field): Promise<{ items: Option[]; onlyWallet?: Value; empty?: string }> {
    const flow = this.chat(id)!.flow!;
    this.setBusy(id, "Buscando sus cuentas");
    const { info, usable } = await this.usableAccounts(flow, field);
    this.setBusy(id, "");
    const wallet: Value = { text: WALLET, id: "" };
    if (field.wallet && !usable.length) return { items: [], onlyWallet: wallet };
    if (!usable.length) {
      const why = field.receives ? "cuentas ads activas que puedan recibir saldo" : ["transferir", "recuperar"].includes(flow.kind) ? "cuentas ads con saldo" : "cuentas ads";
      return { items: [], empty: `${info.name} no tiene ${flow.kind === "transferir" && field.receives ? "otras " : ""}${why}.` };
    }
    const items = [...usable].sort((a, b) => b.balanceCents - a.balanceCents).slice(0, 6).map((a) => this.accountOption(a));
    if (field.wallet) items.unshift({ label: WALLET, detail: usd(info.walletCents), pick: wallet });
    return { items };
  }

  /** La primera libre de cada BM; antes las de los BM donde el cliente ya tiene cuentas. */
  private async freeChoices(id: string): Promise<{ items: Option[]; failed: string[] }> {
    const flow = this.chat(id)!.flow!;
    this.setBusy(id, "Buscando cuentas libres");
    const [free, info] = await Promise.all([
      this.freeAccounts().catch((): FreeAccounts => ({ accounts: [], failed: ["300", "200", "30", "10"] })),
      this.cliente(flow.values.cliente!.id!),
    ]);
    this.setBusy(id, "");
    const option = (a: FreeAccounts["accounts"][number], detail: string): Option => ({ label: a.name, detail, pick: { text: a.name, id: a.advertiserId } });
    if (flow.bm) {
      const asked = free.accounts.filter((a) => a.bmBucket === flow.bm).slice(0, 5);
      if (asked.length) return { items: asked.map((a) => option(a, `BM ${a.bmBucket}`)), failed: [] };
    }
    const his = new Set(info.accounts.map((a) => a.bmBucket));
    const buckets = [...new Set(free.accounts.map((a) => a.bmBucket))].sort((a, b) => Number(his.has(b)) - Number(his.has(a)));
    return {
      items: buckets.map((bm) => {
        const list = free.accounts.filter((a) => a.bmBucket === bm);
        return option(list[0], `BM ${bm} · ${list.length} ${list.length === 1 ? "libre" : "libres"}`);
      }),
      failed: free.failed,
    };
  }

  private async searchClientes(query: string, except?: string): Promise<Option[]> {
    const { clientes } = await this.call<{ clientes: ClienteHit[] }>({ op: "search", query });
    return clientes.filter((c) => c.id !== except).map((c) => ({ label: c.name, detail: c.detail, pick: { text: c.name, id: c.id } }));
  }

  private exceptFor(flow: Flow, field: Field) {
    return field.key === "clienteDestino" ? flow.values.cliente?.id : undefined;
  }

  /** Convierte lo escrito en un dato. Devuelve el problema, o nulo si quedó puesto o hay que elegir. */
  private async resolve(id: string, field: Field, raw: string): Promise<string | null> {
    const flow = this.chat(id)!.flow!;
    const text = raw.trim();
    const choose = (items: Option[]) => {
      this.patchFlow(id, { candidates: { key: field.key, items: items.slice(0, 6) } });
      return null;
    };

    if (field.type === "texto") {
      if (text.length < 3) return "Escribe al menos 3 letras.";
      this.put(id, field.key, { text: text.slice(0, field.maxLength) });
      return null;
    }

    if (field.type === "monto") {
      if (field.all && /^todo( el saldo)?[.!]*$/i.test(text)) {
        this.put(id, field.key, { text: "Todo el saldo", amount: "" });
        return null;
      }
      const read = readAmount(text);
      if (!read) return `No pude leer el monto. Escríbelo así: ${field.payment ? "S/ 100 o 30 dólares" : "150 o 150.50"}.`;
      if (!field.payment && read.currency === "PEN") return "El saldo se maneja solo en dólares. ¿Cuánto es en dólares?";
      const currency = read.currency ?? (field.payment ? null : "USD");
      if (!currency) return choose((["PEN", "USD"] as const).map((c) => ({ label: amountValue(read.amount, c).text, pick: amountValue(read.amount, c) })));
      this.put(id, field.key, amountValue(read.amount, currency));
      return null;
    }

    if (field.type === "cliente") {
      if (text.length < 2) return "Escribe al menos 2 letras del nombre, o el correo.";
      this.setBusy(id, "Buscando al cliente");
      const hits = await this.searchClientes(text, this.exceptFor(flow, field));
      this.setBusy(id, "");
      if (!hits.length) {
        return text.includes("@")
          ? `Ningún cliente tiene el correo ${text}. Revísalo, o escribe el nombre del cliente.`
          : `No encontré a «${text}». Revisa cómo está escrito, prueba con otra parte del nombre o con su correo.`;
      }
      const exact = hits.filter((h) => h.label.toLowerCase() === text.toLowerCase() || h.detail === text.toLowerCase());
      if (exact.length === 1) {
        this.put(id, field.key, exact[0].pick!);
        return null;
      }
      return choose(exact.length ? exact : hits);
    }

    const q = text.toLowerCase();
    if (field.type === "libre") {
      const free = await this.freeAccounts().catch(() => null);
      const hits = (free?.accounts ?? []).filter((a) => a.advertiserId === text || a.name.toLowerCase().includes(q));
      const exact = hits.filter((a) => a.advertiserId === text || a.name.toLowerCase() === q);
      if (exact.length === 1) this.put(id, field.key, { text: exact[0].name, id: exact[0].advertiserId });
      // Otra cuenta por su ID: el servidor revisa que sea nuestra y que no tenga dueño.
      else if (/^\d{10,25}$/.test(text)) this.put(id, field.key, { text, id: text });
      else if (hits.length) choose(hits.map((a) => ({ label: a.name, detail: `BM ${a.bmBucket}`, pick: { text: a.name, id: a.advertiserId } })));
      else return `No hay una cuenta libre «${text}». Elige una de la lista o escribe el ID completo de otra.`;
      return null;
    }

    if (field.wallet && /^(a |de )?(su |la )?(cartera|tarjeta)[.!]*$/i.test(text)) {
      this.put(id, field.key, { text: WALLET, id: "" });
      return null;
    }
    this.setBusy(id, "Buscando sus cuentas");
    const { info, accounts, usable } = await this.usableAccounts(flow, field);
    this.setBusy(id, "");
    const match = (list: typeof accounts) => list.filter((a) => a.advertiserId === text || a.name.toLowerCase().includes(q));
    const hits = match(usable);
    const exact = hits.filter((a) => a.advertiserId === text || a.name.toLowerCase() === q);
    if (exact.length === 1) {
      this.put(id, field.key, { text: exact[0].name, id: exact[0].advertiserId });
      return null;
    }
    if (hits.length) return choose((exact.length ? exact : hits).map((a) => this.accountOption(a)));
    if (match(accounts).length) {
      return field.receives ? "Esa cuenta está inactiva o bloqueada: no puede recibir saldo. Elige otra." : "Esa cuenta no tiene saldo asignado para mover. Elige otra.";
    }
    return `${info.name} no tiene una cuenta «${text}».`;
  }

  /** Sugerencias mientras escribe. */
  async suggest(text: string): Promise<Option[]> {
    const chat = this.chat(this.state.activeId)!;
    const field = this.currentField(chat);
    if (!field || this.state.busy[chat.id] != null || !text.trim()) return [];
    const q = text.trim().toLowerCase();
    if (field.type === "cliente") return q.length < 2 ? [] : (await this.searchClientes(text.trim(), this.exceptFor(chat.flow!, field))).slice(0, 5);
    if (field.type === "cuenta") {
      const { usable } = await this.usableAccounts(chat.flow!, field);
      return usable.filter((a) => a.advertiserId.includes(q) || a.name.toLowerCase().includes(q)).slice(0, 5).map((a) => this.accountOption(a));
    }
    if (field.type === "libre") {
      const { accounts } = await this.freeAccounts();
      return accounts
        .filter((a) => a.advertiserId.includes(q) || `${a.name} bm ${a.bmBucket}`.toLowerCase().includes(q))
        .slice(0, 5)
        .map((a) => ({ label: a.name, detail: `BM ${a.bmBucket}`, pick: { text: a.name, id: a.advertiserId } }));
    }
    return [];
  }

  // ---- Servidor: revisar, confirmar, aprobar ----

  private dropPrepared(actionId: string) {
    void this.call({ op: "cancel", id: actionId }).catch(() => undefined);
  }

  private async prepare(id: string): Promise<Message[]> {
    const flow = this.chat(id)!.flow!;
    const file = this.files.get(id) ?? null;
    if (flow.kind === "recargar" && !file) {
      this.patchFlow(id, { values: clearField(flow.kind, flow.values, "comprobante") });
      return [say("Se recargó la página y perdí el comprobante. Adjúntalo otra vez.")];
    }
    this.setBusy(id, flow.kind === "recargar" ? "Leyendo el comprobante" : "Revisando los datos");
    let action: BotActionView;
    try {
      ({ action } = await this.call<{ action: BotActionView }>({ op: "prepare", ...toRequest(flow.kind, flow.values) }, file));
    } catch (error) {
      this.patchFlow(id, { step: "corregir" });
      return [say(messageOf(error), { type: "error", lines: ["No se movió nada. Puedes cambiar un dato o revisarlo otra vez."] })];
    }
    if (!this.chat(id)) {
      this.dropPrepared(action.id);
      return [];
    }
    const needsApproval = action.approvalReasons.length > 0;
    this.patchFlow(id, { step: "confirmar", actionId: action.id, mustConfirm: action.summary.mustConfirm, checked: false, needsApproval, previous: null });
    return [
      say(action.summary.title, { type: "resumen", action }),
      say(needsApproval ? "Esto lo tiene que aprobar un super admin. ¿Le mando el pedido?" : "¿Está todo bien? No hago nada hasta que confirmes."),
    ];
  }

  private async confirm(id: string): Promise<Message[]> {
    const flow = this.chat(id)!.flow!;
    if (flow.mustConfirm && !flow.checked) return [say("Antes marca la casilla del resumen: tienes que haber visto que el dinero llegó.")];
    this.patchFlow(id, { step: "ejecutando" });
    this.setBusy(id, flow.needsApproval ? "Mandando el pedido" : "Haciendo el cambio, no cierres");
    const finish = () => {
      this.files.delete(id);
      this.patchChat(id, { flow: null });
      this.forget();
      void this.refresh();
    };
    try {
      const { action } = await this.call<{ action: BotActionView }>({ op: "confirm", id: flow.actionId, confirmed: flow.checked });
      finish();
      return [outcomeMessage(action)];
    } catch (error) {
      if (error instanceof BotCallError && !error.uncertain) {
        this.patchFlow(id, { step: "corregir", actionId: null });
        return [say(error.message, { type: "error", lines: ["Mira «Últimas acciones» antes de repetirla."] })];
      }
      finish();
      return [say(messageOf(error), { type: "error", at: Date.now() })];
    }
  }

  private async decide(chat: Chat, approve: boolean): Promise<Message[]> {
    this.setBusy(chat.id, approve ? "Haciendo el cambio, no cierres" : "Rechazando");
    try {
      const { action } = await this.call<{ action: BotActionView }>({ op: approve ? "approve" : "reject", id: chat.reviewId });
      return [approve ? outcomeMessage(action) : say("Rechazado. No se hizo ningún cambio.")];
    } finally {
      this.forget();
      await this.refresh();
    }
  }

  /** Los saldos y las cuentas libres cambiaron: la próxima vez se leen de nuevo. */
  private forget() {
    this.clientes.clear();
    this.free = null;
  }
}
