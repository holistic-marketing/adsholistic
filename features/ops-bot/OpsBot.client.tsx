"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { BOT_ACTIONS, type BotActionView, type BotStatus } from "@/lib/ops/support-bot/policy";
import { actionTitle, BotChatStore, type Attachment, type Chat, type Message, type Option } from "./bot-chat";
import { fieldForRow, fieldOf, FLOWS, KIND_ORDER, usd } from "./bot-flow";
import { callBot } from "./ops-bot-api";
import styles from "./OpsBot.module.css";

/** Clases del diseño → clases del módulo. */
const cx = (...names: Array<string | false | null | undefined>) =>
  names
    .filter(Boolean)
    .flatMap((n) => String(n).split(" "))
    .map((n) => styles[n] ?? n)
    .join(" ");

const ICON = {
  bot: "M12 7V4M8 7h8a3.5 3.5 0 0 1 3.5 3.5v5A3.5 3.5 0 0 1 16 19H8a3.5 3.5 0 0 1-3.5-3.5v-5A3.5 3.5 0 0 1 8 7zM2 11.5v3M22 11.5v3M9.5 11.5v.5M14.5 11.5v.5M9.5 15.2c1.4 1 3.6 1 5 0",
  menu: "M4 6h16M4 12h16M4 18h10",
  back: "M15 5l-7 7 7 7",
  plus: "M12 5v14M5 12h14",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  close: "M5 5l14 14M19 5L5 19",
  clip: "M20 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7",
  send: "M12 19V5M5.5 11.5L12 5l6.5 6.5",
  next: "M9 5l7 7-7 7",
  pencil: FLOWS.renombrar.icon,
  trash: "M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13",
  ok: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.7 2.7L16 9.5",
  error: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v5.5M12 16.3v.1",
  aviso: "M12 4L2.8 20h18.4L12 4zM12 10v4.500M12 17.200v.1",
};

const STATUS: Record<BotStatus, [string, string]> = {
  prepared: ["Por confirmar", ""],
  pending_approval: ["Espera aprobación", "aviso"],
  executing: ["En curso", ""],
  succeeded: ["Hecho", "ok"],
  partial: ["A medias", "aviso"],
  failed: ["No se completó", "error"],
  rejected: ["Rechazado", "error"],
  cancelled: ["Cancelado", ""],
};

const GROUPS = ["Saldo", "Cuentas ads"] as const;
const narrow = () => window.matchMedia("(max-width: 520px)").matches;
const waiting = (chat: Chat) => chat.flow?.step === "confirmar";

function Icon({ d, size = 18, className }: { d: string; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className={className}>
      <path d={d} />
    </svg>
  );
}

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function dayGroup(at: number): string {
  const start = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((start(Date.now()) - start(at)) / 86_400_000);
  return days <= 0 ? "Hoy" : days === 1 ? "Ayer" : days < 7 ? "Esta semana" : "Antes";
}

function clock(at: number): string {
  const date = new Date(at);
  return ["Hoy", "Ayer"].includes(dayGroup(at))
    ? date.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", hour12: false })
    : date.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" });
}

export function OpsBot() {
  const [store] = useState(() => new BotChatStore(callBot, browserStorage()));
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const { chats, activeId, busy, feed } = state;
  const chat = chats.find((c) => c.id === activeId)!;
  const working = busy[chat.id] != null;
  const field = store.currentField(chat);
  const options = store.options(chat);
  const unread = chats.filter((c) => !c.read).length + (feed?.isSuperAdmin ? feed.pending.length : 0);
  const started = chat.messages.length > 0;

  useEffect(() => {
    const first = window.setTimeout(() => void store.refresh(), 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void store.refresh();
    }, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [store]);

  // En pantalla angosta no hay lugar para la lista al lado.
  useEffect(() => {
    const query = window.matchMedia("(max-width: 940px)");
    const shrink = () => query.matches && setWide(false);
    query.addEventListener("change", shrink);
    return () => query.removeEventListener("change", shrink);
  }, []);

  const toEnd = useCallback(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = started ? body.scrollHeight : 0;
  }, [started]);
  useLayoutEffect(toEnd, [toEnd, activeId, chat.messages.length, working, options.length, open]);

  const focusInput = useCallback(() => {
    if (!narrow()) inputRef.current?.focus();
  }, []);

  function show(next: boolean) {
    setOpen(next);
    store.setVisible(next);
    if (next) {
      void store.refresh();
      window.setTimeout(focusInput, 0);
    } else {
      window.setTimeout(() => openRef.current?.focus(), 0);
    }
  }

  function choose(option: Option) {
    void store.send(option);
    focusInput();
  }

  function openChat(id: string) {
    store.openChat(id);
    if (!wide) setListOpen(false);
    focusInput();
  }

  const hasFile = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
  const total = chat.flow ? FLOWS[chat.flow.kind].fields.length + 1 : 0;
  const done = chat.flow ? FLOWS[chat.flow.kind].fields.filter((f) => chat.flow!.values[f.key]).length : 0;
  const subtitle = chat.flow
    ? `Paso ${Math.min(done + 1, total)} de ${total} · ${field?.label ?? (chat.flow.step === "corregir" ? "Corregir" : "Confirmar")}`
    : started
      ? "Bot de soporte"
      : "Solo saldo y cuentas ads";
  const lastSummary = chat.messages.findLast((m) => m.type === "resumen")?.id;

  return (
    <>
      <button
        ref={openRef}
        type="button"
        className={cx("bot-abrir")}
        hidden={open}
        onClick={() => show(true)}
        aria-label={unread ? `Abrir bot de soporte. ${unread} por ver` : "Abrir bot de soporte"}
      >
        <Icon d={ICON.bot} size={26} />
        {unread ? <span className={cx("bot-globo")}>{unread > 9 ? "9+" : unread}</span> : null}
      </button>

      {/* Se oculta sin desmontar: cerrar por error no pierde lo escrito. */}
      <section
        className={cx("bot", wide && "ampliado")}
        aria-label="Bot de soporte"
        hidden={!open}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          if (listOpen && !wide) setListOpen(false);
          else show(false);
        }}
        onPaste={(event) => {
          const file = event.clipboardData.files[0];
          if (!file) return;
          event.preventDefault();
          void store.sendFile(file);
        }}
        onDragOver={(event) => {
          if (!hasFile(event)) return;
          event.preventDefault();
          setDropping(store.acceptsFile(chat));
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={(event) => {
          if (!hasFile(event)) return;
          event.preventDefault();
          setDropping(false);
          const file = event.dataTransfer.files[0];
          if (file) void store.sendFile(file);
        }}
      >
        {listOpen || wide ? (
          <ChatList
            chats={chats}
            activeId={activeId}
            busy={busy}
            onHide={() => setListOpen(false)}
            onNew={() => {
              store.newChat();
              if (!wide) setListOpen(false);
              focusInput();
            }}
            onOpen={openChat}
            onDelete={(id) => store.deleteChat(id)}
          />
        ) : null}
        {listOpen && !wide ? <div className={cx("bot-velo")} onClick={() => setListOpen(false)} /> : null}

        <div className={cx("bot-principal")} inert={listOpen && !wide}>
          <header className={cx("bot-cabecera")}>
            <button type="button" className={cx("bot-ico solo-compacto")} onClick={() => setListOpen(true)} aria-label="Ver tus chats">
              <Icon d={ICON.menu} size={20} />
            </button>
            <span className={cx("bot-avatar")} aria-hidden="true"><Icon d={ICON.bot} size={20} /></span>
            <div className={cx("bot-nombre")}>
              <p className={cx("bot-corta")}>{started ? chat.title : "Bot de soporte"}</p>
              <p className={cx("bot-corta")}>{subtitle}</p>
            </div>
            <button type="button" className={cx("bot-ico solo-compacto")} onClick={() => { store.newChat(); focusInput(); }} aria-label="Nuevo chat" title="Nuevo chat">
              <Icon d={ICON.plus} size={20} />
            </button>
            <button type="button" className={cx("bot-ico bot-ampliar")} aria-pressed={wide} onClick={() => { setWide(!wide); setListOpen(false); }} aria-label={wide ? "Reducir" : "Ampliar"} title={wide ? "Reducir" : "Ampliar"}>
              <Icon d={ICON.expand} />
            </button>
            <button type="button" className={cx("bot-ico")} onClick={() => show(false)} aria-label="Cerrar" title="Cerrar">
              <Icon d={ICON.close} />
            </button>
          </header>
          {chat.flow ? (
            <div className={cx("bot-avance")} aria-hidden="true">
              {Array.from({ length: total }, (_, i) => <i key={i} className={cx(i < done ? "hecho" : i === done && "ahora")} />)}
            </div>
          ) : null}

          <div className={cx("bot-cuerpo")} ref={bodyRef}>
            {started ? null : (
              <Home
                store={store}
                chats={chats}
                onPick={choose}
                onOpenChat={openChat}
              />
            )}
            <div className={cx("bot-mensajes")} role="log" aria-label="Conversación">
              {chat.messages.map((message) => (
                <Bubble
                  key={message.id}
                  message={message}
                  attachment={store.attachments.get(message.id)}
                  editable={message.id === lastSummary && waiting(chat) && !working}
                  checked={Boolean(chat.flow?.checked)}
                  voucherUrl={chat.reviewId ? feed?.pending.find((a) => a.id === chat.reviewId)?.voucherUrl : null}
                  onEdit={(key, label) => choose({ label: `Cambiar ${label.toLowerCase()}`, order: `campo:${key}` })}
                  onCheck={() => store.toggleCheck()}
                  onLoad={toEnd}
                />
              ))}
            </div>
            {working ? (
              <div className={cx("bot-escribe")} role="status" aria-label={busy[chat.id] || "El bot está escribiendo"}>
                <span>{busy[chat.id]}</span><i /><i /><i />
              </div>
            ) : null}
            <div className={cx("bot-opciones")}>
              {options.map((option) => (
                <button
                  key={`${option.order ?? ""}${option.pick?.id ?? ""}${option.label}`}
                  type="button"
                  className={cx("bot-opcion", option.tone === "primary" && "principal", option.tone === "quiet" && "discreta")}
                  disabled={option.order === "confirmar" && Boolean(chat.flow?.mustConfirm) && !chat.flow?.checked}
                  onClick={() => choose(option)}
                >
                  {option.label}
                  {option.detail ? <small>{option.detail}</small> : null}
                </button>
              ))}
            </div>
          </div>

          <Composer key={chat.id} store={store} chat={chat} working={working} notice={state.notice} inputRef={inputRef} />
          {dropping ? <div className={cx("bot-soltar")}>Suelta aquí el comprobante</div> : null}
        </div>
      </section>
    </>
  );
}

function Home({ store, chats, onPick, onOpenChat }: { store: BotChatStore; chats: Chat[]; onPick: (option: Option) => void; onOpenChat: (id: string) => void }) {
  const { feed, feedError } = store.getState();
  const mine = chats.filter(waiting).sort((a, b) => b.at - a.at).slice(0, 3);
  const pending = feed?.pending ?? [];
  return (
    <div>
      <h2 className={cx("bot-titular")}>¿Qué necesitas hacer?</h2>
      <p className={cx("bot-ayuda")}>Escríbelo abajo, elige una acción o pega un comprobante.</p>
      {feedError ? (
        <p className={cx("bot-falla")} role="alert">
          {feedError} <button type="button" onClick={() => void store.refresh()}>Reintentar</button>
        </p>
      ) : null}
      {mine.length || pending.length ? (
        <div className={cx("bot-pendientes")}>
          <ul className={cx("bot-lista")}>
            {pending.map((action) => (
              <Pending key={action.id} text={`${feed?.isSuperAdmin ? "Por aprobar" : "Espera aprobación"}: ${actionTitle(action)}`} onClick={() => store.openAction(action)} />
            ))}
            {mine.map((c) => <Pending key={c.id} text={`Por confirmar: ${c.title}`} onClick={() => onOpenChat(c.id)} />)}
          </ul>
        </div>
      ) : null}
      {GROUPS.map((group) => (
        <div key={group} className={cx("bot-grupo")}>
          <h3 className={cx("bot-rotulo")}>{group}</h3>
          <ul className={cx("bot-lista")}>
            {KIND_ORDER.filter((kind) => FLOWS[kind].group === group).map((kind) => (
              <li key={kind}>
                <button type="button" className={cx("bot-accion")} onClick={() => onPick({ label: BOT_ACTIONS[kind].title, order: `accion:${kind}` })}>
                  <span className={cx("bot-ficha")}><Icon d={FLOWS[kind].icon} size={16} /></span>
                  <span className={cx("bot-texto")}><strong>{BOT_ACTIONS[kind].title}</strong><span>{BOT_ACTIONS[kind].hint}</span></span>
                  <Icon d={ICON.next} size={14} className={cx("bot-flecha")} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {feed?.recent.length ? (
        <div className={cx("bot-grupo")}>
          <h3 className={cx("bot-rotulo")}>Últimas acciones</h3>
          <ul className={cx("bot-lista")}>
            {feed.recent.map((action) => <Recent key={action.id} action={action} onClick={() => store.openAction(action)} />)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function Pending({ text, onClick }: { text: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className={cx("bot-accion")} onClick={onClick}>
        <span className={cx("bot-texto bot-corta")}>{text}</span>
        <Icon d={ICON.next} size={14} className={cx("bot-flecha")} />
      </button>
    </li>
  );
}

function Recent({ action, onClick }: { action: BotActionView; onClick: () => void }) {
  const [label, tone] = action.stuck ? ["Hay que revisarla", "aviso"] : STATUS[action.status];
  return (
    <li>
      <button type="button" className={cx("bot-accion")} onClick={onClick}>
        <span className={cx("bot-texto")}>
          <strong>{action.summary.title}</strong>
          <span>{action.clienteName}{action.amountCents ? ` · ${usd(action.amountCents)}` : ""}</span>
        </span>
        <span className={cx("bot-estado")} data-tono={tone}>{label}</span>
      </button>
    </li>
  );
}

function ChatList({
  chats, activeId, busy, onHide, onNew, onOpen, onDelete,
}: {
  chats: Chat[];
  activeId: string;
  busy: Record<string, string>;
  onHide: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const q = filter.trim().toLowerCase();
  const seen = [...chats]
    .sort((a, b) => b.at - a.at)
    .filter((c) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q)));
  const days = [...new Set(seen.map((c) => dayGroup(c.at)))];
  return (
    <aside className={cx("bot-lateral")} aria-label="Tus chats">
      <div className={cx("bot-lateral-cab")}>
        <span>Tus chats</span>
        <button type="button" className={cx("bot-ico solo-compacto")} onClick={onHide} aria-label="Ocultar la lista de chats"><Icon d={ICON.back} /></button>
      </div>
      <button type="button" className={cx("bot-nuevo")} onClick={onNew}><Icon d={ICON.plus} size={16} />Nuevo chat</button>
      {chats.length >= 6 || filter ? (
        <label className={cx("bot-filtro")}>
          <Icon d={ICON.search} size={16} />
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Buscar chat" aria-label="Buscar chat" />
        </label>
      ) : null}
      <div className={cx("bot-chats")}>
        {seen.length ? null : <p className={cx("bot-nada")}>Ningún chat coincide con tu búsqueda.</p>}
        {days.map((day) => (
          <div key={day}>
            <h3 className={cx("bot-rotulo")}>{day}</h3>
            <ul>
              {seen.filter((c) => dayGroup(c.at) === day).map((c) => (
                <li key={c.id} className={cx(c.id === activeId && "activo", !c.read && "sin-leer")}>
                  <button type="button" className={cx("bot-chat")} aria-current={c.id === activeId || undefined} onClick={() => onOpen(c.id)}>
                    <span className={cx("bot-chat-1")}><span className={cx("bot-corta")}>{c.title}</span><time>{clock(c.at)}</time></span>
                    <span className={cx("bot-chat-2")}>
                      {waiting(c) && busy[c.id] == null ? (
                        <span className={cx("bot-pastilla")}>Por confirmar</span>
                      ) : (
                        <span className={cx("bot-corta")}>{busy[c.id] != null ? "Escribiendo…" : (c.messages.at(-1)?.text ?? "Sin mensajes")}</span>
                      )}
                      {c.read ? null : <span className={cx("bot-punto")} role="img" aria-label="Sin leer" />}
                    </span>
                  </button>
                  {c.messages.length && busy[c.id] == null ? (
                    <button
                      type="button"
                      className={cx("bot-ico bot-borrar", deleting === c.id && "seguro")}
                      aria-label={deleting === c.id ? `Confirmar: eliminar ${c.title}` : `Eliminar ${c.title}`}
                      onClick={() => (deleting === c.id ? onDelete(c.id) : setDeleting(c.id))}
                    >
                      {deleting === c.id ? "Eliminar" : <Icon d={ICON.trash} size={16} />}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </aside>
  );
}

function Bubble({
  message, attachment, editable, checked, voucherUrl, onEdit, onCheck, onLoad,
}: {
  message: Message;
  attachment: Attachment | undefined;
  editable: boolean;
  checked: boolean;
  voucherUrl: string | null | undefined;
  onEdit: (key: string, label: string) => void;
  onCheck: () => void;
  onLoad: () => void;
}) {
  const mine = message.from === "yo" && "yo";
  if (message.type === "resumen" && message.action) {
    return <Summary action={message.action} editable={editable} checked={checked} voucherUrl={voucherUrl} onEdit={onEdit} onCheck={onCheck} />;
  }
  if (message.type === "archivo") {
    return (
      <div className={cx("bot-msj nuevo archivo", mine, attachment?.image && "con-foto")}>
        {attachment?.image ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- archivo local, aún sin subir */}
            <a href={attachment.url} target="_blank" rel="noopener"><img src={attachment.url} alt="Ver comprobante" onLoad={onLoad} /></a>
            <span>{message.text}</span>
          </>
        ) : (
          <>
            <Icon d={ICON.clip} size={16} />
            {attachment ? <a href={attachment.url} target="_blank" rel="noopener">{message.text}</a> : <span>{message.text}</span>}
          </>
        )}
      </div>
    );
  }
  if (message.type === "ok" || message.type === "error" || message.type === "aviso") {
    return (
      <div className={cx("bot-msj nuevo", message.type)}>
        <Icon d={ICON[message.type]} />
        <div>
          <p>{message.text}</p>
          {message.lines?.length ? <ul className={cx("bot-lineas")}>{message.lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}
          {message.at ? (
            <small>{new Date(message.at).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}</small>
          ) : null}
        </div>
      </div>
    );
  }
  return <div className={cx("bot-msj nuevo", mine)}>{message.text}</div>;
}

function Summary({
  action, editable, checked, voucherUrl, onEdit, onCheck,
}: {
  action: BotActionView;
  editable: boolean;
  checked: boolean;
  voucherUrl: string | null | undefined;
  onEdit: (key: string, label: string) => void;
  onCheck: () => void;
}) {
  const { summary, kind } = action;
  // El monto va grande arriba. En una recarga lo que se corrige es lo que pagó, no lo que recibe.
  const shown = summary.rows.filter((row) => !(action.amountCents && ["Monto", "Recibe"].includes(row.label)));
  const edit = (key: string | null, label: string) =>
    editable && key ? (
      <button type="button" className={cx("bot-ico bot-cambiar")} title="Cambiar" aria-label={`Cambiar ${label.toLowerCase()}`} onClick={() => onEdit(key, label)}>
        <Icon d={ICON.pencil} size={14} />
      </button>
    ) : null;
  return (
    <div className={cx("bot-msj nuevo resumen", editable && "vigente")}>
      <div className={cx("bot-resumen-cab")}>
        <div>
          <p>{kind === "recargar" ? `${summary.title} · recibe` : summary.title}</p>
          {action.amountCents ? <p className={cx("bot-cifra")}>{usd(action.amountCents)}</p> : null}
        </div>
        {action.amountCents && kind !== "recargar" ? edit("monto", "Monto") : null}
      </div>
      <dl>
        {shown.map((row) => {
          const key = fieldForRow(kind, row.label);
          return (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd className={cx(/^\d{6,}$/.test(row.value) && "cifras")}>{row.value}</dd>
              {edit(key, key ? (fieldOf(kind, key)?.label ?? row.label) : row.label)}
            </div>
          );
        })}
      </dl>
      {voucherUrl ? <a className={cx("bot-enlace")} href={voucherUrl} target="_blank" rel="noreferrer">Ver comprobante</a> : null}
      {summary.warnings.length || action.approvalReasons.length ? (
        <div className={cx("bot-resumen-nota")}>
          {action.approvalReasons.map((reason) => <p key={reason}><strong>Necesita aprobación:</strong> {reason}</p>)}
          {summary.warnings.map((warning) => <p key={warning}>{warning}</p>)}
        </div>
      ) : null}
      {editable && summary.mustConfirm ? (
        <label className={cx("bot-casilla")}>
          <input type="checkbox" checked={checked} onChange={onCheck} />
          <span>{summary.mustConfirm}</span>
        </label>
      ) : null}
    </div>
  );
}

function Composer({
  store, chat, working, notice, inputRef,
}: {
  store: BotChatStore;
  chat: Chat;
  working: boolean;
  notice: string;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [text, setDraft] = useState(() => store.drafts.get(chat.id) ?? "");
  const [hits, setHits] = useState<Option[]>([]);
  const [marked, setMarked] = useState(-1);
  const fileRef = useRef<HTMLInputElement>(null);
  const field = store.currentField(chat);
  const wantsFile = field?.type === "archivo" && !working;
  const accepts = store.acceptsFile(chat);
  const setText = (value: string) => {
    store.drafts.set(chat.id, value);
    setDraft(value);
  };

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "";
    if (text) input.style.height = `${Math.min(input.scrollHeight, 112)}px`;
  }, [text, inputRef]);

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(async () => {
      const found = text.trim() ? await store.suggest(text).catch((): Option[] => []) : [];
      if (stale) return;
      setHits(found);
      setMarked(-1);
    }, text.trim() ? 250 : 0);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [store, text]);

  function send(option: Option) {
    if (working) return;
    setText("");
    setHits([]);
    void store.send(option);
    inputRef.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (hits.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const size = hits.length + 1;
      setMarked((m) => ((m + 1 + (event.key === "ArrowDown" ? 1 : -1) + size) % size) - 1);
    } else if (hits.length && event.key === "Escape") {
      event.preventDefault();
      setHits([]);
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (hits[marked]) send(hits[marked]);
      else if (text.trim()) send({ label: text });
    }
  }

  const placeholder =
    field?.placeholder ?? (chat.flow?.step === "confirmar" ? "Escribe «sí» para confirmar" : chat.messages.length ? "Escribe tu mensaje" : "Ej.: dale una cuenta libre a Ana");

  return (
    <div className={cx("bot-pie")}>
      {notice ? <p className={cx("bot-aviso")} role="alert">{notice}</p> : null}
      {hits.length ? (
        <ul className={cx("bot-sugerencias")} id="ops-bot-hits" role="listbox" aria-label="Sugerencias">
          {hits.map((hit, i) => (
            <li
              key={`${hit.pick?.id}${hit.label}`}
              id={`ops-bot-hit-${i}`}
              role="option"
              aria-selected={i === marked}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => send(hit)}
            >
              <span className={cx("bot-corta")}>{hit.label}</span>
              {hit.detail ? <small className={cx("bot-corta")}>{hit.detail}</small> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className={cx("bot-caja")}
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) send({ label: text });
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void store.sendFile(file);
          }}
        />
        {accepts ? (
          <button type="button" className={cx("bot-ico", wantsFile && "resalta")} onClick={() => fileRef.current?.click()} aria-label="Adjuntar comprobante" title="Adjuntar comprobante">
            <Icon d={ICON.clip} />
          </button>
        ) : null}
        <textarea
          ref={inputRef}
          rows={1}
          maxLength={500}
          value={text}
          placeholder={placeholder}
          inputMode={field?.type === "monto" && !field.payment ? "decimal" : "text"}
          aria-label="Escribe tu mensaje"
          aria-controls={hits.length ? "ops-bot-hits" : undefined}
          aria-activedescendant={marked >= 0 ? `ops-bot-hit-${marked}` : undefined}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className={cx("bot-ico bot-enviar")} aria-label="Enviar" disabled={working || !text.trim()}>
          <Icon d={ICON.send} />
        </button>
      </form>
    </div>
  );
}
