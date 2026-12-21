"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { tiktokPrimary, tiktokQuiet } from "./TikTokConnectionUI.client";

type Props = { children: ReactNode; onCancel: () => void; onReset: () => void };
type State = { crashed: boolean; attempt: number };

/**
 * Si el asistente del QR se rompe en el navegador (pantalla en blanco), muestra un aviso
 * con «Reintentar» y deja el error guardado para poder revisarlo después.
 */
export class TikTokWizardBoundary extends Component<Props, State> {
  state: State = { crashed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void fetch("/api/integrations/tiktok/client-error", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: error.message,
        stack: error.stack,
        componentStack: info.componentStack,
        userAgent: navigator.userAgent,
      }),
    }).catch(() => undefined);
  }

  retry = () => {
    this.props.onReset();
    this.setState((s) => ({ crashed: false, attempt: s.attempt + 1 }));
  };

  render() {
    if (!this.state.crashed) return <div key={this.state.attempt}>{this.props.children}</div>;
    return (
      <div role="alert" className="mt-4 max-w-xl rounded-box border border-danger-line bg-danger-bg p-4">
        <h4 className="text-[15px] font-semibold text-danger-fg">Algo falló al vincular con QR</h4>
        <p className="mt-1 text-[13px] leading-5 text-danger-fg">
          No se guardó nada. Si ya aceptaste los permisos en TikTok, vuelve a intentarlo: genera un nuevo QR y se
          confirmará el perfil. Ya avisamos del error a soporte.
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          <button type="button" className={tiktokPrimary} onClick={this.retry}>
            Reintentar
          </button>
          <button
            type="button"
            className={tiktokQuiet}
            onClick={() => {
              this.props.onReset();
              this.props.onCancel();
            }}
          >
            Volver a perfiles
          </button>
        </div>
      </div>
    );
  }
}
