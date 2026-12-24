"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import type { LandingCopy } from "../i18n/landing-copy";
import type { LandingLocale } from "../i18n/landing-locale";

// La ventana (con la lista de países) se descarga solo al abrir el chat.
const LandingChatPanel = dynamic(() => import("./LandingChatPanel.client"), { ssr: false });

/** Chat propio de la landing: capta al interesado y lo registra en el CRM de Hecom. */
export function LandingChat({ copy, locale }: { copy: LandingCopy["chat"]; locale: LandingLocale }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    toggleRef.current?.focus();
  }

  return (
    <div className="nsx-chat">
      {mounted ? (
        <LandingChatPanel copy={copy} locale={locale} open={open} onClose={close} />
      ) : null}
      <button
        ref={toggleRef}
        type="button"
        className="nsx-chat-toggle"
        aria-expanded={open}
        aria-controls="nsx-chat-panel"
        aria-label={open ? copy.close : copy.open}
        onClick={() => {
          setMounted(true);
          setOpen((value) => !value);
        }}
      >
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          {open ? (
            <path d="M6 9l6 6 6-6" />
          ) : (
            <path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.7A8.4 8.4 0 1 1 21 11.5z" />
          )}
        </svg>
      </button>
    </div>
  );
}
