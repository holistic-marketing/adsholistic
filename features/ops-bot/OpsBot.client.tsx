"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  BOT_ACTIONS,
  BOT_KINDS,
  type BotActionView,
  type BotDraft,
  type BotKind,
  type BotStatus,
} from "@/lib/ops/support-bot/policy";
import { callBot, type ClienteHit, type ClienteInfo } from "./ops-bot-api";
import styles from "./OpsBot.module.css";

type Feed = { isSuperAdmin: boolean; pending: BotActionView[]; recent: BotActionView[] };
type View =
  | { name: "home" }
  | { name: "form"; kind: BotKind; draft: BotDraft | null }
  | { name: "action"; action: BotActionView };

const STATUS: Record<BotStatus, string> = {
  prepared: "Por confirmar",
  pending_approval: "Espera aprobación",
  executing: "En curso",
  succeeded: "Hecho",
  partial: "Quedó a medias",
  failed: "No se completó",
  rejected: "Rechazado",
  cancelled: "Cancelado",
};

const usd = (cents: number) => `USD ${(cents / 100).toFixed(2)}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Algo falló. Inténtalo de nuevo.");

function BotFace() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 6.5V4" />
      <circle cx="12" cy="3" r="1" fill="currentColor" stroke="none" />
      <rect x="4" y="6.5" width="16" height="12.5" rx="4" />
      <path d="M2 11.5v3M22 11.5v3M9.5 15.5c1.5 1 3.5 1 5 0" />
      <circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function OpsBot() {
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ name: "home" });
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await callBot<Feed>({ op: "list" });
      setFeed(next);
      setFeedError(null);
    } catch (error) {
      setFeedError(messageOf(error));
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [refresh]);

  const close = useCallback(() => {
    setOpen(false);
    fabRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  const pendingCount = feed?.isSuperAdmin ? feed.pending.length : 0;
  const goHome = () => {
    setView({ name: "home" });
    void refresh();
  };

  return (
    <>
      <button
        ref={fabRef}
        type="button"
        className={styles.fab}
        hidden={open}
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
        aria-label={pendingCount ? `Bot de soporte. ${pendingCount} por aprobar` : "Bot de soporte"}
      >
        <BotFace />
        {pendingCount ? <span className={styles.badge}>{pendingCount > 9 ? "9+" : pendingCount}</span> : null}
      </button>

      {/* Se oculta sin desmontar: cerrar por error no pierde lo escrito. */}
      <section ref={panelRef} className={styles.panel} hidden={!open} role="dialog" aria-labelledby={titleId} tabIndex={-1}>
        <header className={styles.header}>
          <span className={styles.mark}><BotFace /></span>
          <div className={styles.heading}>
            <h2 id={titleId}>Bot de soporte</h2>
            <p>Solo saldo y cuentas ads</p>
          </div>
          <button type="button" className={styles.close} onClick={close} aria-label="Cerrar">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div className={styles.body}>
          {view.name === "home" ? (
            <Home
              feed={feed}
              feedError={feedError}
              onPick={(kind, draft) => setView({ name: "form", kind, draft })}
              onOpen={(action) => setView({ name: "action", action })}
              onRetry={() => void refresh()}
            />
          ) : view.name === "form" ? (
            <ActionForm
              kind={view.kind}
              draft={view.draft}
              onBack={goHome}
              onReady={(action) => setView({ name: "action", action })}
            />
          ) : (
            <ActionCard
              key={view.action.id}
              initial={view.action}
              isSuperAdmin={Boolean(feed?.isSuperAdmin)}
              onDone={goHome}
              onChanged={() => void refresh()}
            />
          )}
        </div>
      </section>
    </>
  );
}

function Home({
  feed,
  feedError,
  onPick,
  onOpen,
  onRetry,
}: {
  feed: Feed | null;
  feedError: string | null;
  onPick: (kind: BotKind, draft: BotDraft | null) => void;
  onOpen: (action: BotActionView) => void;
  onRetry: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ blocked: boolean; text: string } | null>(null);
  const inputId = useId();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await callBot<{ draft?: BotDraft; message?: string }>({ op: "interpret", message: text });
      if (res.draft) onPick(res.draft.kind, res.draft);
      else setNotice({ blocked: true, text: res.message ?? "Eso no lo puedo hacer." });
    } catch (error) {
      setNotice({ blocked: false, text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {feedError ? (
        <div className={styles.error} role="alert">
          <p>{feedError}</p>
          <button type="button" className={styles.link} onClick={onRetry}>Reintentar</button>
        </div>
      ) : null}

      <form onSubmit={submit} className={styles.ask}>
        <label htmlFor={inputId}>¿Qué necesitas hacer?</label>
        <textarea
          id={inputId}
          rows={2}
          maxLength={500}
          value={text}
          placeholder="Ej.: recupera el saldo de la cuenta baneada de Ana"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <button type="submit" className={styles.primary} disabled={busy || !text.trim()}>
          {busy ? "Leyendo…" : "Continuar"}
        </button>
      </form>
      {notice ? (
        <div className={notice.blocked ? styles.blocked : styles.error} role="alert">
          {notice.blocked ? <strong>Bloqueado</strong> : null}
          <p>{notice.text}</p>
        </div>
      ) : null}

      {feed?.pending.length ? (
        <ActionList title={feed.isSuperAdmin ? "Por aprobar" : "Esperan aprobación"} actions={feed.pending} onOpen={onOpen} />
      ) : null}

      <h3 className={styles.sectionTitle}>O elige una acción</h3>
      <ul className={styles.actions}>
        {BOT_KINDS_ORDER.map((kind) => (
          <li key={kind}>
            <button type="button" onClick={() => onPick(kind, null)}>
              <span>
                <strong>{BOT_ACTIONS[kind].title}</strong>
                <small>{BOT_ACTIONS[kind].hint}</small>
              </span>
              <Chevron />
            </button>
          </li>
        ))}
      </ul>

      {feed?.recent.length ? <ActionList title="Últimas acciones" actions={feed.recent} onOpen={onOpen} /> : null}
    </>
  );
}

// Lo más pedido primero.
const BOT_KINDS_ORDER = [...BOT_KINDS].sort((a, b) => Number(b === "recargar") - Number(a === "recargar"));

function Chevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
  );
}

function statusLabel(action: BotActionView) {
  return action.stuck ? "Hay que revisarla" : STATUS[action.status];
}

function tone(action: BotActionView) {
  if (action.stuck || action.status === "partial") return "warn";
  if (action.status === "failed" || action.status === "rejected") return "bad";
  if (action.status === "succeeded") return "good";
  return "wait";
}

function ActionList({ title, actions, onOpen }: { title: string; actions: BotActionView[]; onOpen: (a: BotActionView) => void }) {
  return (
    <section>
      <h3 className={styles.sectionTitle}>{title}</h3>
      <ul className={styles.actions}>
        {actions.map((action) => (
          <li key={action.id}>
            <button type="button" onClick={() => onOpen(action)}>
              <span>
                <strong>{action.summary.title}</strong>
                <small>
                  {action.clienteName}
                  {action.amountCents ? ` · ${usd(action.amountCents)}` : ""}
                </small>
              </span>
              <em data-tone={tone(action)}>{statusLabel(action)}</em>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ClientePicker({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string | null;
  value: ClienteInfo | null;
  onChange: (cliente: ClienteInfo | null) => void;
}) {
  const [query, setQuery] = useState(hint ?? "");
  const [hits, setHits] = useState<ClienteHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  useEffect(() => {
    if (value || query.trim().length < 2) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await callBot<{ clientes: ClienteHit[] }>({ op: "search", query });
        if (!stale) {
          setHits(res.clientes);
          setError(null);
        }
      } catch (e) {
        if (!stale) setError(messageOf(e));
      }
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, value]);

  async function choose(id: string) {
    setLoading(true);
    setError(null);
    try {
      onChange((await callBot<{ cliente: ClienteInfo }>({ op: "cliente", clienteId: id })).cliente);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setLoading(false);
    }
  }

  if (value) {
    return (
      <div className={styles.field}>
        <span className={styles.label}>{label}</span>
        <div className={styles.chosen}>
          <span>
            <strong>{value.name}</strong>
            <small>{value.hasWallet ? `Cartera: ${usd(value.walletCents)}` : "Sin cartera en el panel"}</small>
          </span>
          <button type="button" className={styles.link} onClick={() => onChange(null)}>Cambiar</button>
        </div>
      </div>
    );
  }
  const short = query.trim().length < 2;
  return (
    <div className={styles.field}>
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        value={query}
        autoComplete="off"
        placeholder="Nombre o correo"
        onChange={(event) => {
          setQuery(event.target.value);
          setHits(null);
        }}
      />
      {error ? <p className={styles.fieldError} role="alert">{error}</p> : null}
      {loading ? <p className={styles.help}>Cargando sus cuentas…</p> : null}
      {!loading && !short && hits ? (
        hits.length ? (
          <ul className={styles.hits}>
            {hits.map((hit) => (
              <li key={hit.id}><button type="button" onClick={() => void choose(hit.id)}>{hit.name}</button></li>
            ))}
          </ul>
        ) : (
          <p className={styles.help}>No encontré clientes con ese nombre.</p>
        )
      ) : null}
    </div>
  );
}

function AccountSelect({
  label,
  cliente,
  value,
  onChange,
  emptyLabel,
  receiving,
}: {
  label: string;
  cliente: ClienteInfo;
  value: string;
  onChange: (id: string) => void;
  /** Texto de la opción "ninguna" cuando la cuenta es opcional. */
  emptyLabel: string | null;
  receiving: boolean;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{emptyLabel ?? "Elige una cuenta"}</option>
        {cliente.accounts.map((a) => (
          <option key={a.advertiserId} value={a.advertiserId} disabled={receiving && (a.disabled || a.blocked)}>
            {a.name} · {usd(a.balanceCents)}
            {a.disabled ? " · inactiva" : ""}
            {a.blocked ? " · bloqueada" : ""}
          </option>
        ))}
      </select>
      {cliente.accounts.length === 0 ? <p className={styles.help}>Este cliente no tiene cuentas vinculadas.</p> : null}
    </div>
  );
}

/** Coincidencia única por ID o nombre; si hay duda, elige soporte. */
function matchAccount(cliente: ClienteInfo, hint: string | null): string {
  if (!hint) return "";
  const q = hint.trim().toLowerCase();
  const hits = cliente.accounts.filter((a) => a.advertiserId === q || a.name.toLowerCase().includes(q));
  return hits.length === 1 ? hits[0].advertiserId : "";
}

function ActionForm({
  kind,
  draft,
  onBack,
  onReady,
}: {
  kind: BotKind;
  draft: BotDraft | null;
  onBack: () => void;
  onReady: (action: BotActionView) => void;
}) {
  const [cliente, setCliente] = useState<ClienteInfo | null>(null);
  const [target, setTarget] = useState<ClienteInfo | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState(kind === "vincular" ? (draft?.cuentaDestino ?? draft?.cuenta ?? "").replace(/\D/g, "") : "");
  const [amount, setAmount] = useState(draft?.monto ?? "");
  const [currency, setCurrency] = useState<"USD" | "PEN">(draft?.moneda ?? (kind === "recargar" ? "PEN" : "USD"));
  const [newName, setNewName] = useState(draft?.nombreNuevo ?? "");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();

  const between = kind === "entre_clientes";
  const needsFrom = ["transferir", "recuperar", "renombrar", "desvincular"].includes(kind);
  const needsTo = ["asignar", "transferir"].includes(kind);
  const money = ["asignar", "recargar", "transferir", "recuperar", "entre_clientes"].includes(kind);
  const needsReason = between || kind === "desvincular";
  const receiver = between ? target : cliente;

  function pickCliente(next: ClienteInfo | null) {
    setCliente(next);
    setFrom(next ? matchAccount(next, draft?.cuenta ?? null) : "");
    if (!between && kind !== "vincular") setTo(next ? matchAccount(next, draft?.cuentaDestino ?? null) : "");
  }
  function pickTarget(next: ClienteInfo | null) {
    setTarget(next);
    setTo(next ? matchAccount(next, draft?.cuentaDestino ?? null) : "");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!cliente) return setError("Elige el cliente de la lista.");
    if (between && !target) return setError("Elige el cliente que recibe el saldo.");
    if (kind === "recargar" && !file) return setError("Adjunta el comprobante del pago.");
    if (file && file.size > 4 * 1024 * 1024) return setError("El comprobante debe pesar menos de 4 MB.");
    setBusy(true);
    setError(null);
    try {
      const { action } = await callBot<{ action: BotActionView }>(
        {
          op: "prepare",
          kind,
          clienteId: cliente.id,
          targetClienteId: target?.id ?? null,
          fromAdvertiserId: from || null,
          toAdvertiserId: to || null,
          amount,
          currency,
          newName,
          reason,
        },
        file,
      );
      onReady(action);
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={styles.form}>
      <div className={styles.formHead}>
        <button type="button" className={styles.link} onClick={onBack}>Volver</button>
        <h3>{BOT_ACTIONS[kind].title}</h3>
        <p>{BOT_ACTIONS[kind].hint}</p>
      </div>

      <ClientePicker label={between ? "Cliente que pierde el saldo" : "Cliente"} hint={draft?.cliente ?? null} value={cliente} onChange={pickCliente} />

      {cliente && (needsFrom || between) ? (
        <AccountSelect
          label={kind === "renombrar" || kind === "desvincular" ? "Cuenta ads" : "Sale de"}
          cliente={cliente}
          value={from}
          onChange={setFrom}
          emptyLabel={between ? `Su cartera · ${usd(cliente.walletCents)}` : null}
          receiving={false}
        />
      ) : null}

      {between ? (
        <ClientePicker label="Cliente que recibe" hint={draft?.clienteDestino ?? null} value={target} onChange={pickTarget} />
      ) : null}

      {receiver && (needsTo || between || kind === "recargar") ? (
        <AccountSelect
          label="Va a"
          cliente={receiver}
          value={to}
          onChange={setTo}
          emptyLabel={needsTo ? null : "Su cartera"}
          receiving
        />
      ) : null}

      {kind === "vincular" ? (
        <div className={styles.field}>
          <label htmlFor={`${ids}-adv`}>ID de la cuenta ads</label>
          <input id={`${ids}-adv`} inputMode="numeric" autoComplete="off" value={to} placeholder="Solo números" onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} />
          <p className={styles.help}>Lo ves en Ads Manager, junto al nombre de la cuenta.</p>
        </div>
      ) : null}

      {money ? (
        <div className={styles.field}>
          <label htmlFor={`${ids}-amount`}>{kind === "recargar" ? "Monto que pagó" : "Monto en USD"}</label>
          <div className={styles.amount}>
            {kind === "recargar" ? (
              <select aria-label="Moneda" value={currency} onChange={(e) => setCurrency(e.target.value === "USD" ? "USD" : "PEN")}>
                <option value="PEN">S/</option>
                <option value="USD">USD</option>
              </select>
            ) : null}
            <input id={`${ids}-amount`} inputMode="decimal" autoComplete="off" value={amount} placeholder={kind === "recuperar" ? "Vacío = todo" : "0.00"} onChange={(e) => setAmount(e.target.value)} />
          </div>
          {kind === "recargar" ? <p className={styles.help}>Escribe el mismo monto del comprobante. La comisión se descuenta sola.</p> : null}
        </div>
      ) : null}

      {kind === "recargar" ? (
        <div className={styles.field}>
          <label htmlFor={`${ids}-file`}>Comprobante</label>
          <input id={`${ids}-file`} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <p className={styles.help}>Foto o PDF de hasta 4 MB.</p>
        </div>
      ) : null}

      {kind === "renombrar" ? (
        <div className={styles.field}>
          <label htmlFor={`${ids}-name`}>Nombre nuevo</label>
          <input id={`${ids}-name`} maxLength={100} autoComplete="off" value={newName} onChange={(e) => setNewName(e.target.value)} />
        </div>
      ) : null}

      {needsReason ? (
        <div className={styles.field}>
          <label htmlFor={`${ids}-reason`}>Motivo</label>
          <input id={`${ids}-reason`} maxLength={300} autoComplete="off" value={reason} placeholder="Queda guardado con tu nombre" onChange={(e) => setReason(e.target.value)} />
        </div>
      ) : null}

      {error ? <div className={styles.error} role="alert"><p>{error}</p></div> : null}
      <button type="submit" className={styles.primary} disabled={busy}>
        {busy ? (kind === "recargar" ? "Leyendo el comprobante…" : "Revisando…") : "Revisar antes de hacerlo"}
      </button>
    </form>
  );
}

function ActionCard({
  initial,
  isSuperAdmin,
  onDone,
  onChanged,
}: {
  initial: BotActionView;
  isSuperAdmin: boolean;
  onDone: () => void;
  onChanged: () => void;
}) {
  const [action, setAction] = useState(initial);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { summary, result, status } = action;
  const preparing = status === "prepared";
  const deciding = status === "pending_approval" && isSuperAdmin;
  const needsApproval = action.approvalReasons.length > 0;

  async function run(op: "confirm" | "cancel" | "approve" | "reject") {
    if (busy) return;
    setBusy(op);
    setError(null);
    try {
      const res = await callBot<{ action: BotActionView }>({ op, id: action.id, confirmed: checked });
      if (op === "cancel") return onDone();
      setAction({ ...res.action, voucherUrl: action.voucherUrl });
      onChanged();
    } catch (e) {
      // Si ya venció no hay nada que cancelar: igual se vuelve al inicio.
      if (op === "cancel") return onDone();
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={styles.form}>
      <div className={styles.formHead}>
        {busy ? null : <button type="button" className={styles.link} onClick={() => (preparing ? void run("cancel") : onDone())}>{preparing ? "Cancelar" : "Volver"}</button>}
        <h3>{summary.title}</h3>
        <p>{preparing ? "Revisa que todo esté bien. Todavía no se movió nada." : statusLabel(action)}</p>
      </div>

      {result ? (
        <div className={status === "partial" ? styles.warn : styles.success} role="status">
          <strong>{result.message}</strong>
          {result.steps.length > 1 || status === "partial" ? <ul>{result.steps.map((s) => <li key={s}>{s}</li>)}</ul> : null}
          {result.notes.map((n) => <p key={n}>{n}</p>)}
        </div>
      ) : action.error ? (
        <div className={styles.error} role="alert">
          <p>{action.error}</p>
          {action.amountCents ? <p>Mira el saldo del cliente antes de volver a intentarlo.</p> : null}
        </div>
      ) : status === "pending_approval" && !deciding ? (
        <div className={styles.warn} role="status"><p>Un super admin ya recibió el aviso. Nada se mueve hasta que lo apruebe.</p></div>
      ) : action.stuck ? (
        <div className={styles.warn} role="alert"><p>Se cortó antes de terminar. No la repitas: revisa el saldo del cliente y en TikTok.</p></div>
      ) : null}

      <dl className={styles.rows}>
        {summary.rows.map((row) => (
          <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
        ))}
        {preparing ? null : <div><dt>Lo pidió</dt><dd>{action.actorEmail}</dd></div>}
      </dl>
      {action.voucherUrl ? <a className={styles.link} href={action.voucherUrl} target="_blank" rel="noreferrer">Ver comprobante</a> : null}

      {(preparing || deciding) && summary.warnings.length ? (
        <div className={styles.warn}>{summary.warnings.map((w) => <p key={w}>{w}</p>)}</div>
      ) : null}
      {(preparing || status === "pending_approval") && needsApproval ? (
        <div className={styles.warn}>
          <strong>Necesita aprobación</strong>
          {action.approvalReasons.map((r) => <p key={r}>{r}</p>)}
        </div>
      ) : null}
      {preparing && summary.mustConfirm ? (
        <label className={styles.check}>
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{summary.mustConfirm}</span>
        </label>
      ) : null}

      {error ? <div className={styles.error} role="alert"><p>{error}</p></div> : null}

      {preparing ? (
        <button type="button" className={styles.primary} disabled={Boolean(busy) || (Boolean(summary.mustConfirm) && !checked)} onClick={() => void run("confirm")}>
          {busy ? "Trabajando, no cierres…" : needsApproval ? "Pedir aprobación" : "Confirmar"}
        </button>
      ) : deciding ? (
        <div className={styles.pair}>
          <button type="button" className={styles.secondary} disabled={Boolean(busy)} onClick={() => void run("reject")}>{busy === "reject" ? "Rechazando…" : "Rechazar"}</button>
          <button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => void run("approve")}>{busy === "approve" ? "Trabajando…" : "Aprobar y hacer"}</button>
        </div>
      ) : (
        <button type="button" className={styles.secondary} onClick={onDone}>Hacer otra cosa</button>
      )}
    </div>
  );
}
