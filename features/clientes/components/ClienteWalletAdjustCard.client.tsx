"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { PanelCard } from "@/components/ui/PageHeader";
import { Note } from "@/components/ui/PanelKit";
import { cn } from "@/lib/cn";

type Direction = "give" | "take";
type Wallet = { clienteName: string; availableCents: number; reservedCents: number };
type Preview = Wallet & { direction: Direction; amountCents: number; afterAvailableCents: number };
type Log = { at: string; by: string; direction: Direction; amountCents: number; reason: string; journalId: string; reversed: boolean };

const usd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

const MODES = [
  ["give", "Dar saldo", "Suma a su cartera"],
  ["take", "Quitar saldo", "Resta de su cartera"],
] as const;

function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `r${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
}

/** Solo gerencia: dar o quitar saldo en la cartera del cliente, con motivo, vista previa e historial. */
export function ClienteWalletAdjustCard({ clienteId }: { clienteId: string }) {
  const api = `/api/clientes/${clienteId}/wallet`;
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [history, setHistory] = useState<Log[] | null>(null);
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<Direction>("give");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [requestId, setRequestId] = useState(newRequestId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [undoReason, setUndoReason] = useState("");

  const load = useCallback(() => {
    fetch(api, { credentials: "include", cache: "no-store" })
      .then((r) => r.json())
      .then((j: { wallet?: Wallet | null; history?: Log[] }) => {
        setWallet(j.wallet ?? null);
        setHistory(j.history ?? []);
      })
      .catch(() => setHistory([]));
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  function reset() {
    setPreview(null);
    setError(null);
  }

  async function check() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const q = new URLSearchParams({ direction, amount: amount.replace(",", ".") });
      const res = await fetch(`${api}?${q}`, { credentials: "include", cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as { preview?: Preview; error?: string };
      if (!res.ok || !j.preview) throw new Error(j.error || "No se pudo calcular.");
      setPreview(j.preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo calcular.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(api, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: preview.direction, amount: (preview.amountCents / 100).toFixed(2), reason, requestId }),
      });
      const j = (await res.json().catch(() => ({}))) as { afterCents?: number; error?: string };
      if (!res.ok) throw new Error(j.error || "No se guardó.");
      setDone(
        `Listo: ${preview.direction === "give" ? "se le dieron" : "se le quitaron"} ${usd(preview.amountCents)}. Cartera disponible: ${usd(j.afterCents ?? preview.afterAvailableCents)}.`,
      );
      setPreview(null);
      setOpen(false);
      setAmount("");
      setReason("");
      setRequestId(newRequestId());
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se guardó.");
    } finally {
      setBusy(false);
    }
  }

  async function undo(h: Log) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(api, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journalId: h.journalId, reason: undoReason }),
      });
      const j = (await res.json().catch(() => ({}))) as { afterCents?: number; error?: string };
      if (!res.ok) throw new Error(j.error || "No se pudo revertir.");
      setDone(`Listo: se revirtió ${h.direction === "give" ? "el abono" : "el retiro"} de ${usd(h.amountCents)}. Cartera disponible: ${usd(j.afterCents ?? 0)}.`);
      setUndoing(null);
      setUndoReason("");
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo revertir.");
    } finally {
      setBusy(false);
    }
  }

  const reasonOk = reason.trim().length >= 5;

  return (
    <PanelCard
      title="Saldo en cartera"
      description={
        wallet ? (
          <>
            Disponible: <strong className="font-semibold text-ink tabular-nums">{usd(wallet.availableCents)}</strong>
            {wallet.reservedCents ? <span className="tabular-nums"> · reservado {usd(wallet.reservedCents)}</span> : null}
          </>
        ) : (
          "Este cliente aún no tiene cartera en la plataforma."
        )
      }
      action={
        open || !wallet ? null : (
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
              setDone(null);
            }}
          >
            Dar o quitar saldo
          </Button>
        )
      }
    >
      {done ? (
        <Note tone="ok" icon="check-circle">
          {done}
        </Note>
      ) : null}
      {!open && error ? <Note tone="warn">{error}</Note> : null}

      {open ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Qué hacer">
            {MODES.map(([value, title, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={direction === value}
                onClick={() => {
                  setDirection(value);
                  reset();
                }}
                className={cn(
                  "rounded-box border px-3.5 py-3 text-left transition-colors",
                  direction === value ? "border-accent bg-accent-soft ring-1 ring-accent" : "border-line bg-surface hover:border-line-strong",
                )}
              >
                <b className="block text-sm font-semibold text-ink">{title}</b>
                <small className="mt-0.5 block text-xs leading-snug text-ink-3">{hint}</small>
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
            <label className="grid min-w-0 gap-1.5">
              <span className="text-sm font-medium text-ink">Monto (USD)</span>
              <Input
                inputMode="decimal"
                value={amount}
                placeholder="ej. 45"
                className="num"
                onChange={(e) => {
                  setAmount(e.target.value.replace(/[^\d.,]/g, ""));
                  reset();
                }}
              />
            </label>
            <label className="grid min-w-0 gap-1.5">
              <span className="text-sm font-medium text-ink">Motivo (obligatorio)</span>
              <Input
                value={reason}
                maxLength={200}
                placeholder="ej. Reembolso pedido por Branlyn"
                onChange={(e) => {
                  setReason(e.target.value);
                  reset();
                }}
              />
            </label>
          </div>

          {preview ? (
            <div className="space-y-1.5 rounded-box border border-line bg-field px-3.5 py-3 text-[13px] leading-relaxed text-ink">
              <p>
                {preview.direction === "give" ? "Dar" : "Quitar"} <strong className="font-semibold tabular-nums">{usd(preview.amountCents)}</strong>{" "}
                {preview.direction === "give" ? "a" : "de"} la cartera de <strong className="font-semibold">{preview.clienteName}</strong>.
              </p>
              <p>
                Disponible: <span className="tabular-nums">{usd(preview.availableCents)}</span> →{" "}
                <strong className="font-semibold tabular-nums">{usd(preview.afterAvailableCents)}</strong>.
              </p>
              <p className="text-xs text-ink-2">No genera cobro. Queda en el libro contable y en el historial con tu correo y el motivo.</p>
            </div>
          ) : null}

          {error ? <Note tone="warn">{error}</Note> : null}

          <div className="flex flex-wrap gap-2">
            {preview ? (
              <Button disabled={busy || !reasonOk} onClick={() => void save()}>
                {busy ? "Guardando…" : `Confirmar: ${direction === "give" ? "dar" : "quitar"} ${usd(preview.amountCents)}`}
              </Button>
            ) : (
              <Button disabled={busy || !amount || !reasonOk} onClick={() => void check()}>
                {busy ? "Calculando…" : "Ver cómo queda"}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setAmount("");
                setReason("");
                reset();
              }}
            >
              Cancelar
            </Button>
          </div>
        </div>
      ) : null}

      {history && history.length ? (
        <div className={cn((open || done) && "mt-5 border-t border-line pt-4")}>
          <h3 className="text-sm font-semibold text-ink">Historial</h3>
          <ul className="mt-1">
            {history.map((h) => (
              <li
                key={`${h.at}-${h.amountCents}`}
                className="border-b border-line py-2.5 text-[13px] last:border-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <span className="min-w-0">
                    <b className={cn("font-semibold text-ink tabular-nums", h.reversed && "line-through opacity-60")}>
                      {h.direction === "give" ? "+" : "−"}
                      {usd(h.amountCents)}
                    </b>{" "}
                    <span className="text-ink-2">{h.reason}</span>
                    {h.reversed ? <span className="ml-2 rounded-full bg-field px-2 py-0.5 text-[11px] font-medium text-ink-2">Revertido</span> : null}
                    <small className="block text-xs text-ink-3">{h.by}</small>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="num text-xs text-ink-3">
                      {new Date(h.at).toLocaleString("es-PE", { timeZone: "America/Lima", dateStyle: "short", timeStyle: "short" })}
                    </span>
                    {!h.reversed && h.journalId && undoing !== h.journalId ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setUndoing(h.journalId);
                          setUndoReason("");
                          setError(null);
                          setDone(null);
                        }}
                      >
                        Revertir
                      </Button>
                    ) : null}
                  </span>
                </div>
                {undoing === h.journalId ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Input
                      className="min-w-0 flex-1"
                      value={undoReason}
                      maxLength={200}
                      placeholder="Motivo de la reversa (obligatorio)"
                      onChange={(e) => setUndoReason(e.target.value)}
                    />
                    <Button size="sm" disabled={busy || undoReason.trim().length < 5} onClick={() => void undo(h)}>
                      {busy ? "Revirtiendo…" : "Confirmar reversa"}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setUndoing(null)}>
                      Cancelar
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : history && wallet && !open && !done ? (
        <p className="text-[13px] text-ink-3">Sin ajustes de gerencia registrados.</p>
      ) : null}
    </PanelCard>
  );
}
