"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

type Mode = "idle" | "rename" | "move";
type Match = { id: string; name: string };

/**
 * Solo gerencia: renombrar la cuenta o pasarla a otro cliente desde la ficha del cliente.
 * Renombrar cambia el nombre en la plataforma (no en TikTok). Mover hace que el cliente
 * actual deje de verla y el nuevo la vea en Mis cuentas y Pagos.
 */
export function ClienteCuentaStaffActions({
  clienteId,
  advertiserId,
  name,
}: {
  clienteId: string;
  advertiserId: string;
  name: string;
}) {
  const router = useRouter();
  const api = `/api/clientes/${clienteId}/cuentas`;
  const [mode, setMode] = useState<Mode>("idle");
  const [value, setValue] = useState(name);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [target, setTarget] = useState<Match | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function close() {
    setMode("idle");
    setError(null);
    setTarget(null);
    setQuery("");
    setMatches([]);
  }

  async function search(text: string) {
    setQuery(text);
    setTarget(null);
    if (text.trim().length < 3) {
      setMatches([]);
      return;
    }
    try {
      const res = await fetch(`${api}?q=${encodeURIComponent(text.trim())}`, {
        credentials: "include",
        cache: "no-store",
      });
      const j = (await res.json().catch(() => ({}))) as { clientes?: Match[]; error?: string };
      if (!res.ok) throw new Error(j.error || "No se pudo buscar.");
      setMatches((j.clientes ?? []).filter((c) => c.id !== clienteId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo buscar.");
    }
  }

  async function send(method: "PATCH" | "POST", body: Record<string, string>, ok: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(api, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ advertiserId, ...body }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error || "No se guardó.");
      setDone(ok);
      close();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se guardó.");
    } finally {
      setBusy(false);
    }
  }

  if (mode === "rename") {
    return (
      <div className="flex min-w-[16rem] flex-col gap-2">
        <Input value={value} onChange={(e) => setValue(e.target.value)} maxLength={120} aria-label="Nuevo nombre" />
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy || value.trim().length < 3 || value.trim() === name}
            onClick={() => send("PATCH", { name: value }, "Nombre actualizado.")}
          >
            {busy ? "Guardando…" : "Guardar"}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={close}>
            Cancelar
          </Button>
        </div>
        {error ? <p className="text-xs text-danger">{error}</p> : null}
      </div>
    );
  }

  if (mode === "move") {
    return (
      <div className="flex min-w-[16rem] flex-col gap-2">
        <Input
          value={query}
          onChange={(e) => void search(e.target.value)}
          placeholder="Buscar cliente por nombre"
          aria-label="Cliente destino"
        />
        {!target && matches.length > 0 ? (
          <ul className="max-h-40 overflow-auto rounded-md border border-line text-sm">
            {matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  className="w-full px-2 py-1.5 text-left hover:bg-accent-soft"
                  onClick={() => {
                    setTarget(m);
                    setQuery(m.name);
                    setMatches([]);
                  }}
                >
                  {m.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {target ? (
          <p className="text-xs text-ink-2">
            {name} pasará a <strong className="font-semibold text-ink">{target.name}</strong>. El cliente actual dejará de verla.
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy || !target}
            onClick={() => target && send("POST", { toClienteId: target.id }, `Cuenta pasada a ${target.name}.`)}
          >
            {busy ? "Moviendo…" : "Mover cuenta"}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={close}>
            Cancelar
          </Button>
        </div>
        {error ? <p className="text-xs text-danger">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => { setValue(name); setDone(null); setMode("rename"); }}>
          Renombrar
        </Button>
        <Button size="sm" variant="outline" onClick={() => { setDone(null); setMode("move"); }}>
          Pasar a otro cliente
        </Button>
      </div>
      {done ? <p className="text-xs text-ink-3">{done}</p> : null}
    </div>
  );
}
