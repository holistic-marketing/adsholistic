"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import {
  HUMAN_AFTER_USER_MESSAGES,
  MAX_USER_CHARS,
  buildHumanPrefill,
  buildWhatsAppUrl,
  contactInfo,
  looksLikeSoftwareIssue,
  type ContactKind,
} from "@/lib/support-bot/policy";

type Msg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  at: number;
  failed?: boolean;
  /** Id del registro en el servidor (para calificar la respuesta). */
  turnId?: string;
  /** Respuesta del cliente a "¿Te ayudó?". */
  helpful?: boolean;
};

const STORE_KEY = "ah-support-bot-v1";

const WELCOME =
  "Hola, soy el asistente de Ads Holistic. Reviso tu saldo, tus píxeles y tus campañas al instante. ¿En qué te ayudo?";

const ASK_ADVISOR_TEXT = "Quiero hablar con un asesor";

const QUICK = [
  { label: "Revisar mi saldo", text: "¿Cuánto saldo tengo en mis cuentas?" },
  { label: "Mi píxel no funciona", text: "Mi píxel no funciona, ¿puedes revisarlo?" },
  { label: "Estado de mis campañas", text: "¿Cómo van mis campañas? ¿Alguna tiene problemas?" },
  { label: "Mi cuenta está suspendida", text: "Mi cuenta publicitaria aparece suspendida, ¿qué hago?" },
];

function uid(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function timeLabel(at: number): string {
  return new Intl.DateTimeFormat("es-PE", { hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
}

type Saved = { messages: Msg[]; offerHuman: boolean; contact: ContactKind; conversationId: string };

function loadSaved(): Saved {
  const empty: Saved = { messages: [], offerHuman: false, contact: "asesor", conversationId: "" };
  try {
    const raw = window.sessionStorage.getItem(STORE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Saved>;
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter((m) => m && typeof m.content === "string").slice(-40)
      : [];
    return {
      messages,
      offerHuman: parsed.offerHuman === true,
      contact: parsed.contact === "software" ? "software" : "asesor",
      conversationId: typeof parsed.conversationId === "string" ? parsed.conversationId : "",
    };
  } catch {
    return empty;
  }
}

function IconChat({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6A8.4 8.4 0 0 1 12.5 3H13a8.5 8.5 0 0 1 8 8z" />
      <path d="M9 11.5h.01M12.5 11.5h.01M16 11.5h.01" />
    </svg>
  );
}

function IconSpark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2zm7 12l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9L19 14z" />
    </svg>
  );
}

function IconClose({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function IconSend({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

function IconPerson({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
    </svg>
  );
}

function IconRefresh({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
    </svg>
  );
}

function IconWhatsApp({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.5l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3z" />
    </svg>
  );
}

function Avatar({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-full bg-[var(--ui-accent-soft)] text-[var(--ui-accent-text)] ring-1 ring-[var(--ui-accent-line)]",
        className,
      )}
      aria-hidden="true"
    >
      <IconSpark className="size-[55%]" />
    </span>
  );
}

export function SupportBot({ userName }: { userName?: string | null }) {
  const [open, setOpen] = useState(false);
  // La invitación está siempre visible; solo la X la oculta, y al actualizar la página vuelve.
  const [inviteClosed, setInviteClosed] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [offerHuman, setOfferHuman] = useState(false);
  const [contact, setContact] = useState<ContactKind>("asesor");
  const [conversationId, setConversationId] = useState("");
  const [hydrated, setHydrated] = useState(false);

  const launcherRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Restaura la conversación de esta pestaña.
  useEffect(() => {
    const saved = loadSaved();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage solo existe en el navegador
    setMessages(saved.messages);
    setOfferHuman(saved.offerHuman);
    setContact(saved.contact);
    setConversationId(saved.conversationId || uid());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.sessionStorage.setItem(
        STORE_KEY,
        JSON.stringify({ messages: messages.slice(-40), offerHuman, contact, conversationId } satisfies Saved),
      );
    } catch {
      /* sin almacenamiento: la conversación solo vive en pantalla */
    }
  }, [messages, offerHuman, contact, conversationId, hydrated]);

  const dismissInvite = useCallback(() => setInviteClosed(true), []);

  const openChat = useCallback(() => setOpen(true), []);

  const closeChat = useCallback(() => {
    setOpen(false);
    window.requestAnimationFrame(() => launcherRef.current?.focus());
  }, []);

  useLayoutEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, sending, open, offerHuman]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeChat();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, closeChat]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (rawText: string, history?: Msg[]) => {
      const text = rawText.trim().slice(0, MAX_USER_CHARS);
      if (!text || sending) return;
      const base = history ?? messages;
      const userMsg: Msg = { id: uid(), role: "user", content: text, at: Date.now() };
      const thread = [...base, userMsg];
      setMessages(thread);
      setDraft("");
      setSending(true);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetch("/api/support/bot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId,
            messages: thread
              .filter((m) => !m.failed)
              .map((m) => ({ role: m.role, content: m.content })),
          }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          reply?: string;
          offerHuman?: boolean;
          contact?: ContactKind;
          turnId?: string;
          error?: string;
        };
        if (!res.ok || !data.reply) throw new Error(data.error || "No se pudo responder.");
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: "assistant", content: data.reply as string, at: Date.now(), turnId: data.turnId },
        ]);
        const userCount = thread.filter((m) => m.role === "user").length;
        if (data.offerHuman || userCount >= HUMAN_AFTER_USER_MESSAGES) setOfferHuman(true);
        setContact(
          data.contact === "software" || thread.some((m) => m.role === "user" && looksLikeSoftwareIssue(m.content))
            ? "software"
            : "asesor",
        );
      } catch (error) {
        if ((error as { name?: string }).name === "AbortError") return;
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: "assistant",
            failed: true,
            at: Date.now(),
            content: "No pude responder en este momento. Inténtalo de nuevo o habla con un asesor.",
          },
        ]);
        setOfferHuman(true);
      } finally {
        setSending(false);
      }
    },
    [messages, sending, conversationId],
  );

  const retryLast = useCallback(() => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    const trimmed = messages.filter((m, index) => !(m.failed && index === messages.length - 1));
    const withoutLastUser = trimmed.slice(0, trimmed.lastIndexOf(lastUser));
    void send(lastUser.content, withoutLastUser);
  }, [messages, send]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setOfferHuman(false);
    setContact("asesor");
    setConversationId(uid());
    setSending(false);
    setDraft("");
    inputRef.current?.focus();
  }, []);

  const rate = useCallback((msg: Msg, helpful: boolean) => {
    if (!msg.turnId) return;
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, helpful } : m)));
    if (!helpful) setOfferHuman(true);
    void fetch("/api/support/bot/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId: msg.turnId, helpful }),
    }).catch(() => undefined);
  }, []);

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const rateableId = lastAssistant?.turnId && !lastAssistant.failed ? lastAssistant.id : null;

  const lastUserText = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const contactData = contactInfo(contact);
  const whatsappUrl = buildWhatsAppUrl(
    contact,
    buildHumanPrefill({
      name: userName,
      lastUserText: lastUserText === ASK_ADVISOR_TEXT ? "" : lastUserText,
    }),
  );
  const lastIsFailed = messages[messages.length - 1]?.failed === true;

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  };

  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  };

  return (
    <>
      {/* Invitación */}
      {hydrated && !inviteClosed && !open && (
        <div
          role="status"
          className="support-bot-pop pointer-events-auto relative w-[min(19rem,calc(100vw-2rem))] rounded-2xl border border-[var(--ui-line)] bg-[var(--ui-surface)] p-4 pr-9 text-[var(--ui-text)] shadow-[var(--ui-shadow-pop)]"
        >
          <button
            type="button"
            onClick={dismissInvite}
            aria-label="Cerrar invitación"
            className="absolute right-2 top-2 grid size-6 place-items-center rounded-full text-[var(--ui-text-3)] transition hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]"
          >
            <IconClose className="size-3.5" />
          </button>
          <div className="flex items-start gap-3">
            <Avatar className="size-9" />
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-5">¿Necesitas soporte?</p>
              <p className="mt-0.5 text-[13px] leading-5 text-[var(--ui-text-2)]">
                Resuelvo en segundos dudas de saldo, píxeles y campañas.
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={openChat}
                  className="rounded-lg bg-[var(--ui-accent-btn)] px-3 py-1.5 text-[13px] font-semibold text-[var(--ui-on-accent)] transition hover:bg-[var(--ui-accent-btn-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)]"
                >
                  Sí, ayúdame
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Botón flotante */}
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={openChat}
          aria-label="Abrir soporte"
          className="pointer-events-auto relative grid size-14 place-items-center rounded-full bg-[var(--ui-accent-btn)] text-[var(--ui-on-accent)] shadow-[var(--ui-glow)] transition hover:scale-105 hover:bg-[var(--ui-accent-btn-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)] motion-reduce:transition-none motion-reduce:hover:scale-100"
        >
          <IconChat className="size-6" />
          {!hydrated || messages.length === 0 ? (
            <span className="absolute right-0.5 top-0.5 flex size-3.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-[var(--ui-ok-solid)] opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex size-3.5 rounded-full border-2 border-[var(--ui-surface)] bg-[var(--ui-ok-solid)]" />
            </span>
          ) : null}
        </button>
      )}

      {/* Ventana de chat */}
      {open && (
        <div
          role="dialog"
          aria-label="Soporte Ads Holistic"
          aria-modal="false"
          className={cn(
            "support-bot-pop pointer-events-auto fixed z-40 flex flex-col overflow-hidden border border-[var(--ui-line)] bg-[var(--ui-surface)] text-[var(--ui-text)] shadow-[var(--ui-shadow-dlg)]",
            "inset-x-0 bottom-0 h-[min(86dvh,41rem)] rounded-t-3xl",
            "sm:inset-x-auto sm:bottom-6 sm:right-6 sm:h-[min(40rem,calc(100dvh-3rem))] sm:w-[24.5rem] sm:rounded-3xl",
          )}
        >
          {/* Cabecera */}
          <header className="flex items-center gap-3 border-b border-[var(--ui-line)] bg-[var(--ui-rail)] px-4 py-3">
            <Avatar className="size-10" />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[15px] font-semibold leading-5">Soporte Ads Holistic</h2>
              <p className="flex items-center gap-1.5 text-xs text-[var(--ui-text-2)]">
                <span className="size-1.5 rounded-full bg-[var(--ui-ok-solid)]" aria-hidden="true" />
                Asistente con IA · responde al instante
              </p>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={reset}
                aria-label="Empezar una conversación nueva"
                title="Conversación nueva"
                className="grid size-8 place-items-center rounded-full text-[var(--ui-text-2)] transition hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]"
              >
                <IconRefresh className="size-4" />
              </button>
            )}
            <button
              type="button"
              onClick={closeChat}
              aria-label="Cerrar soporte"
              className="grid size-8 place-items-center rounded-full text-[var(--ui-text-2)] transition hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]"
            >
              <IconClose className="size-4" />
            </button>
          </header>

          {/* Mensajes */}
          <div
            className="flex-1 space-y-3 overflow-y-auto overscroll-contain bg-[var(--ui-bg)] px-4 py-4"
            role="log"
            aria-live="polite"
            aria-relevant="additions"
          >
            <Bubble role="assistant" content={WELCOME} />
            {messages.length === 0 && (
              <div className="flex flex-wrap gap-2 pl-10 pt-1">
                {QUICK.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    onClick={() => void send(q.text)}
                    className="rounded-full border border-[var(--ui-accent-line)] bg-[var(--ui-accent-soft)] px-3 py-1.5 text-[13px] font-medium text-[var(--ui-accent-text)] transition hover:border-[var(--ui-accent)] hover:bg-[var(--ui-surface)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)]"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id}>
                <Bubble role={m.role} content={m.content} at={m.at} failed={m.failed} />
                {m.id === rateableId && !sending && (
                  <div className="mt-1.5 flex items-center gap-2 pl-10 text-xs text-[var(--ui-text-3)]">
                    {m.helpful === undefined ? (
                      <>
                        <span>¿Te ayudó?</span>
                        <button
                          type="button"
                          onClick={() => rate(m, true)}
                          className="rounded-full border border-[var(--ui-line-strong)] bg-[var(--ui-surface)] px-2.5 py-0.5 font-medium text-[var(--ui-text-2)] transition hover:border-[var(--ui-ok-solid)] hover:bg-[var(--ui-ok-bg)] hover:text-[var(--ui-ok-fg)]"
                        >
                          Sí
                        </button>
                        <button
                          type="button"
                          onClick={() => rate(m, false)}
                          className="rounded-full border border-[var(--ui-line-strong)] bg-[var(--ui-surface)] px-2.5 py-0.5 font-medium text-[var(--ui-text-2)] transition hover:border-[var(--ui-danger-solid)] hover:bg-[var(--ui-danger-bg)] hover:text-[var(--ui-danger-fg)]"
                        >
                          No
                        </button>
                      </>
                    ) : (
                      <span>{m.helpful ? "¡Gracias! Me alegra haberte ayudado." : "Gracias. Un asesor puede ayudarte mejor."}</span>
                    )}
                  </div>
                )}
              </div>
            ))}
            {lastIsFailed && !sending && (
              <div className="pl-10">
                <button
                  type="button"
                  onClick={retryLast}
                  className="rounded-lg border border-[var(--ui-line-strong)] bg-[var(--ui-surface)] px-3 py-1.5 text-[13px] font-medium text-[var(--ui-text)] transition hover:bg-[var(--ui-hover)]"
                >
                  Reintentar
                </button>
              </div>
            )}
            {sending && (
              <div className="flex items-end gap-2" aria-label="El asistente está escribiendo">
                <Avatar className="size-8" />
                <div className="flex items-center gap-1 rounded-2xl rounded-bl-md border border-[var(--ui-line)] bg-[var(--ui-surface)] px-4 py-3">
                  {[0, 150, 300].map((delay) => (
                    <span
                      key={delay}
                      className="size-1.5 animate-bounce rounded-full bg-[var(--ui-text-3)] motion-reduce:animate-none"
                      style={{ animationDelay: `${delay}ms` }}
                    />
                  ))}
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Asesor humano */}
          {offerHuman && (
            <div className="border-t border-[var(--ui-line)] bg-[var(--ui-surface)] px-4 pt-3">
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3 rounded-2xl border border-[var(--ui-ok-line)] bg-[var(--ui-ok-bg)] px-3.5 py-2.5 text-[var(--ui-ok-fg)] transition hover:border-[var(--ui-ok-solid)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)]"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--ui-ok-solid)] text-white">
                  <IconWhatsApp className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-5">{contactData.label}</span>
                  <span className="block text-xs opacity-80">WhatsApp · {contactData.display}</span>
                </span>
              </a>
            </div>
          )}

          {/* Botón Asesor (hasta que aparezca el contacto) */}
          {!offerHuman && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--ui-line)] bg-[var(--ui-surface)] px-4 pt-2.5">
              <span className="text-xs text-[var(--ui-text-3)]">¿Prefieres a una persona?</span>
              <button
                type="button"
                onClick={() => void send(ASK_ADVISOR_TEXT)}
                disabled={sending}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ui-line-strong)] bg-[var(--ui-field)] px-3 py-1 text-[13px] font-semibold text-[var(--ui-text)] transition hover:border-[var(--ui-accent)] hover:bg-[var(--ui-accent-soft)] hover:text-[var(--ui-accent-text)] disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)]"
              >
                <IconPerson className="size-3.5" />
                Asesor
              </button>
            </div>
          )}

          {/* Escribir */}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
            className="bg-[var(--ui-surface)] px-4 pb-4 pt-3"
          >
            <div className="flex items-end gap-2 rounded-2xl border border-[var(--ui-line-strong)] bg-[var(--ui-field)] py-1.5 pl-3.5 pr-1.5 transition focus-within:border-[var(--ui-accent)] focus-within:bg-[var(--ui-surface)]">
              <textarea
                ref={inputRef}
                value={draft}
                rows={1}
                maxLength={MAX_USER_CHARS}
                placeholder="Escribe tu consulta…"
                aria-label="Escribe tu consulta"
                onChange={(event) => {
                  setDraft(event.target.value);
                  autoGrow(event.target);
                }}
                onKeyDown={onKeyDown}
                className="max-h-28 min-h-[2.25rem] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-6 text-[var(--ui-text)] outline-none placeholder:text-[var(--ui-text-3)]"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                aria-label="Enviar mensaje"
                className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--ui-accent-btn)] text-[var(--ui-on-accent)] transition hover:bg-[var(--ui-accent-btn-hover)] disabled:cursor-not-allowed disabled:bg-[var(--ui-muted)] disabled:text-[var(--ui-text-3)]"
              >
                <IconSend className="size-4.5" />
              </button>
            </div>
            <p className="mt-2 text-center text-[11px] leading-4 text-[var(--ui-text-3)]">
              {draft.length > MAX_USER_CHARS - 100 ? `${draft.length}/${MAX_USER_CHARS} · ` : ""}
              Respuestas con IA. No compartas contraseñas ni códigos.
            </p>
          </form>
        </div>
      )}
    </>
  );
}

function Bubble({
  role,
  content,
  at,
  failed,
}: {
  role: "user" | "assistant";
  content: string;
  at?: number;
  failed?: boolean;
}) {
  const mine = role === "user";
  return (
    <div className={cn("flex items-end gap-2", mine && "justify-end")}>
      {!mine && <Avatar className="size-8" />}
      <div className={cn("max-w-[82%]", mine && "text-right")}>
        <div
          className={cn(
            "whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-left text-[14.5px] leading-[1.45]",
            mine
              ? "rounded-br-md bg-[var(--ui-accent-btn)] text-[var(--ui-on-accent)]"
              : "rounded-bl-md border border-[var(--ui-line)] bg-[var(--ui-surface)] text-[var(--ui-text)]",
            failed && "border-[var(--ui-danger-line)] bg-[var(--ui-danger-bg)] text-[var(--ui-danger-fg)]",
          )}
        >
          {content}
        </div>
        {at ? <span className="mt-1 block px-1 text-[11px] text-[var(--ui-text-3)]">{timeLabel(at)}</span> : null}
      </div>
    </div>
  );
}
