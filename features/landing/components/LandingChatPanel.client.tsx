"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { REGISTER_COUNTRIES } from "@/lib/auth/register-countries.shared";
import {
  LANDING_CHAT_LIMITS,
  parseLandingChat,
  type LandingChatField,
} from "../chat/landing-chat.shared";
import type { LandingCopy } from "../i18n/landing-copy";
import type { LandingLocale } from "../i18n/landing-locale";

const DEFAULT_COUNTRY: Record<LandingLocale, string> = { es: "PE", en: "US", pt: "BR", zh: "CN" };
const FIELDS: LandingChatField[] = ["name", "phone", "email", "message"];

type Status = "idle" | "sending" | "sent";

export default function LandingChatPanel({
  copy,
  locale,
  open,
  onClose,
}: {
  copy: LandingCopy["chat"];
  locale: LandingLocale;
  open: boolean;
  onClose: () => void;
}) {
  const [values, setValues] = useState({ name: "", phone: "", email: "", message: "", website: "" });
  const [country, setCountry] = useState(DEFAULT_COUNTRY[locale]);
  const [invalid, setInvalid] = useState<LandingChatField | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const formRef = useRef<HTMLFormElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  // Una clave por mensaje: si la red falla y se reintenta, no se registra dos veces.
  const leadKey = useRef<string | null>(null);

  useEffect(() => {
    if (open) formRef.current?.querySelector<HTMLElement>("[name=name]")?.focus();
  }, [open]);

  useEffect(() => {
    if (status === "sent") doneRef.current?.focus();
  }, [status]);

  function update(field: keyof typeof values, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    if (invalid === field) setInvalid(null);
  }

  function reject(field: LandingChatField) {
    setInvalid(field);
    formRef.current?.querySelector<HTMLElement>(`[name=${field}]`)?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (status === "sending") return;
    setFailure(null);
    leadKey.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const payload = { ...values, country, leadKey: leadKey.current };
    const parsed = parseLandingChat(payload);
    if (!parsed.ok && parsed.field) return reject(parsed.field);

    setStatus("sending");
    try {
      const response = await fetch("/api/public/landing-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        leadKey.current = null;
        setStatus("sent");
        return;
      }
      const data = (await response.json().catch(() => null)) as { field?: LandingChatField } | null;
      setStatus("idle");
      if (response.status === 400 && data?.field && FIELDS.includes(data.field)) return reject(data.field);
      setFailure(response.status === 429 ? copy.errors.tooMany : copy.errors.failed);
    } catch {
      setStatus("idle");
      setFailure(copy.errors.failed);
    }
  }

  const fieldProps = (field: LandingChatField) => ({
    id: `nsx-chat-${field}`,
    name: field,
    value: values[field],
    maxLength: LANDING_CHAT_LIMITS[field],
    "aria-invalid": invalid === field,
    "aria-describedby": invalid === field ? `nsx-chat-${field}-error` : undefined,
  });
  const fieldError = (field: LandingChatField) =>
    invalid === field ? (
      <span id={`nsx-chat-${field}-error`} className="nsx-chat-error" role="alert">
        {copy.errors[field]}
      </span>
    ) : null;

  return (
    <section
      id="nsx-chat-panel"
      className="nsx-chat-panel"
      role="dialog"
      aria-labelledby="nsx-chat-title"
      hidden={!open}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <header className="nsx-chat-head">
        <h2 id="nsx-chat-title">{copy.title}</h2>
        <p>{copy.subtitle}</p>
      </header>

      {status === "sent" ? (
        <div className="nsx-chat-body">
          <p ref={doneRef} tabIndex={-1} className="nsx-chat-bubble">
            {copy.done}
          </p>
          <button
            type="button"
            className="nsx-chat-again"
            onClick={() => {
              update("message", "");
              setStatus("idle");
            }}
          >
            {copy.again}
          </button>
        </div>
      ) : (
        <form ref={formRef} className="nsx-chat-body" onSubmit={submit} noValidate>
          <p className="nsx-chat-bubble">{copy.greeting}</p>

          <div className="nsx-chat-field">
            <label htmlFor="nsx-chat-name">{copy.name}</label>
            <input {...fieldProps("name")} autoComplete="name" onChange={(e) => update("name", e.target.value)} />
            {fieldError("name")}
          </div>

          <div className="nsx-chat-field">
            <label htmlFor="nsx-chat-phone">{copy.phone}</label>
            <div className="nsx-chat-phone">
              <select aria-label={copy.country} value={country} onChange={(e) => setCountry(e.target.value)}>
                {REGISTER_COUNTRIES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {`${item.name[locale]} +${item.dial}`}
                  </option>
                ))}
              </select>
              <input {...fieldProps("phone")} type="tel" inputMode="tel" autoComplete="tel-national" onChange={(e) => update("phone", e.target.value)} />
            </div>
            {fieldError("phone")}
          </div>

          <div className="nsx-chat-field">
            <label htmlFor="nsx-chat-email">{copy.email}</label>
            <input {...fieldProps("email")} type="email" autoComplete="email" onChange={(e) => update("email", e.target.value)} />
            {fieldError("email")}
          </div>

          <div className="nsx-chat-field">
            <label htmlFor="nsx-chat-message">{copy.message}</label>
            <textarea {...fieldProps("message")} rows={3} onChange={(e) => update("message", e.target.value)} />
            {fieldError("message")}
          </div>

          {/* Campo trampa para robots: fuera de la vista y del teclado. */}
          <div className="nsx-chat-trap" aria-hidden="true">
            <input name="website" tabIndex={-1} autoComplete="off" value={values.website} onChange={(e) => update("website", e.target.value)} />
          </div>

          {failure ? (
            <p className="nsx-chat-error" role="alert">
              {failure}
            </p>
          ) : null}
          <button type="submit" className="nsx-chat-send" disabled={status === "sending"}>
            {status === "sending" ? copy.sending : copy.send}
          </button>
          <p className="nsx-chat-note">{copy.consent}</p>
        </form>
      )}
    </section>
  );
}
