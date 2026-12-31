"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "@/hooks/useIsClient";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { Note, PropList, ToneBadge } from "@/components/ui/PanelKit";
import { apiClient, ApiClientError } from "@/lib/api/api-client.client";
import { useAppFormatter } from "@/lib/i18n/use-app-formatter";
import { movableBalanceUsd, type AdAccountLiveMetricsClient } from "@/features/ad-accounts/hooks/useAdAccountLiveMetrics";
import {
  isCashTransferBmBucket,
  parseBmBucketFromLabel,
} from "@/lib/hecom/bm-bucket.shared";
import { TIKTOK_MIN_TOPUP_CENTS } from "@/lib/payments/tiktok-min-topup";
import type { PaymentAccountAllocation } from "@/types/payment";
import {
  PaymentAmountInput,
  PaymentDialogBody,
  PaymentDialogFooter,
  PaymentDialogFrame,
  PaymentDialogHeader,
  PaymentFieldHint,
  PaymentFieldLabel,
} from "./PaymentDialog";

interface TransferBalanceModalProps {
  sourceAccount: PaymentAccountAllocation | null;
  allAccounts: PaymentAccountAllocation[];
  open: boolean;
  onClose: () => void;
  agencyBmFunding?: boolean;
  allowForceLedger?: boolean;
  /** Copy para cliente final (no gerente). */
  clientSelfService?: boolean;
  /** Refresca saldo TikTok en vivo (sin F5). */
  onFundingChanged?: () => void | Promise<void>;
  liveMetricsByAdvertiser?: Record<string, AdAccountLiveMetricsClient>;
  /**
   * El servidor solo deja mover lo asignado en Holistic (sin super admin).
   * El saldo TikTok en vivo puede ser mayor porque TikTok descuenta el gasto
   * con retraso: ese extra no es transferible.
   */
  capToHolistic?: boolean;
}

interface TransferResponse {
  ok: boolean;
  amountUsd: number;
  requestedAmountUsd: number;
  fromAccountName: string;
  toAccountName: string;
  reclaimPath: string;
}

function friendlyTransferError(raw: string, fallback: string): string {
  const text = raw.trim();
  // Los errores de TikTok ya traducidos + la nota de "saldo no modificado"
  // pasan de 280; lo técnico se filtra por "| bc=".
  if (text.length <= 420 && !/\| bc=/.test(text)) return text;
  if (/cartera holistic/i.test(text)) return text;
  return fallback;
}

export function TransferBalanceModal({
  sourceAccount,
  open,
  ...props
}: TransferBalanceModalProps) {
  const mounted = useIsClient();
  if (!open || !sourceAccount || !mounted) return null;
  // El cuerpo solo existe mientras está abierto: monto y destino se fijan al abrir y el
  // polling del saldo en vivo ya no pisa lo escrito ni borra el mensaje de éxito.
  return (
    <TransferBalanceModalBody
      key={sourceAccount.id}
      sourceAccount={sourceAccount}
      {...props}
    />
  );
}

function TransferBalanceModalBody({
  sourceAccount,
  allAccounts,
  onClose,
  agencyBmFunding = false,
  allowForceLedger = false,
  clientSelfService = false,
  onFundingChanged,
  liveMetricsByAdvertiser,
  capToHolistic = false,
}: Omit<TransferBalanceModalProps, "open" | "sourceAccount"> & {
  sourceAccount: PaymentAccountAllocation;
}) {
  const router = useRouter();
  const t = useTranslations("payments");
  const tCommon = useTranslations("common");
  const { formatMoney } = useAppFormatter();

  const destinationOptions = useMemo(
    () =>
      allAccounts.filter(
        (a) =>
          a.id !== sourceAccount.id &&
          a.status !== "disabled" &&
          Number(a.balance) >= 0,
      ),
    [allAccounts, sourceAccount.id],
  );

  // Máximo transferible: se recalcula en cada render (validación siempre al día).
  const sourceLiveUsd = movableBalanceUsd(
    liveMetricsByAdvertiser?.[sourceAccount.externalAccountId?.trim() ?? ""],
  );
  const holisticUsd = Number(sourceAccount.balance) || 0;
  const hasLive = sourceLiveUsd != null && Number.isFinite(sourceLiveUsd);
  const liveUsd = hasLive ? Number(sourceLiveUsd) : holisticUsd;
  const maxAmount = Math.max(
    0,
    capToHolistic ? Math.min(holisticUsd, liveUsd) : liveUsd,
  );
  const showLiveGap = hasLive && Math.abs(liveUsd - holisticUsd) > 0.5;

  // Valores iniciales: solo al abrir (misma fórmula que el efecto anterior).
  const [toAccountId, setToAccountId] = useState(() => destinationOptions[0]?.id ?? "");
  const [amount, setAmount] = useState(() => (maxAmount > 0 ? String(maxAmount) : ""));
  const [forceLedgerOnly, setForceLedgerOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const parsed = Number.parseFloat(amount);
  const destAccount = destinationOptions.find((a) => a.id === toAccountId);
  // Destino BM 200/300 (cash): TikTok rechaza menos del mínimo.
  const tiktokMinUsd = TIKTOK_MIN_TOPUP_CENTS / 100;
  const hasTikTokMin = isCashTransferBmBucket(
    parseBmBucketFromLabel(destAccount?.bmLabel),
  );
  const belowMin =
    hasTikTokMin &&
    maxAmount > 0 &&
    (maxAmount < tiktokMinUsd || (parsed > 0 && parsed < tiktokMinUsd));
  const isValid =
    !belowMin &&
    Boolean(toAccountId) &&
    Number.isFinite(parsed) &&
    parsed > 0 &&
    parsed <= maxAmount + 1e-9;

  function resetAndClose() {
    setAmount("");
    setToAccountId("");
    setError(null);
    setSuccess(null);
    setLoading(false);
    setForceLedgerOnly(false);
    onClose();
  }

  async function handleSubmit() {
    if (destinationOptions.length === 0) {
      setError(t("transferModal.noTarget"));
      return;
    }
    if (!isValid) {
      setError(
        maxAmount <= 0
          ? t("transferModal.errNoTransferable")
          : capToHolistic && showLiveGap && liveUsd > maxAmount
            ? t("transferModal.errAmountOverHolistic", {
                max: formatMoney(maxAmount),
              })
            : t("transferModal.errAmountRange", {
                max: formatMoney(maxAmount),
              }),
      );
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiClient<TransferResponse>("/api/payments/transfer", {
        method: "POST",
        body: JSON.stringify({
          fromAdAccountId: sourceAccount!.id,
          toAdAccountId: toAccountId,
          amount: parsed,
          agencyBmFunding,
          forceLedgerOnly: allowForceLedger ? forceLedgerOnly : false,
        }),
      });
      const partial =
        res.requestedAmountUsd > res.amountUsd + 1e-9
          ? t("transferModal.partialNote", {
              allowed: formatMoney(res.amountUsd),
              requested: formatMoney(res.requestedAmountUsd),
            })
          : "";
      setSuccess(
        t("transferModal.success", {
          amount: formatMoney(res.amountUsd),
          from: res.fromAccountName,
          to: res.toAccountName,
          partial,
        }),
      );
      router.refresh();
      await onFundingChanged?.();
    } catch (err) {
      setError(
        friendlyTransferError(
          err instanceof ApiClientError
            ? err.message
            : t("transferModal.errGeneric"),
          t("transferModal.errFriendly"),
        ),
      );
    } finally {
      setLoading(false);
    }
  }

  const closeLabel = t("transferModal.closeAria");

  return createPortal(
    <PaymentDialogFrame
      onDismiss={resetAndClose}
      dismissLabel={closeLabel}
      labelledBy="transfer-balance-title"
    >
      <PaymentDialogHeader
        titleId="transfer-balance-title"
        title={
          clientSelfService
            ? t("transferModal.titleLong")
            : t("transferModal.title")
        }
        description={
          clientSelfService
            ? t("transferModal.bodyClient")
            : t("transferModal.bodyStaff")
        }
        onClose={resetAndClose}
        closeLabel={closeLabel}
      />

      <PaymentDialogBody className="space-y-4">
        <div>
          <PropList
            items={[
              {
                label: t("transferModal.from"),
                value: (
                  <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                    <span className="break-words">{sourceAccount.name}</span>
                    {sourceAccount.bmLabel ? (
                      <ToneBadge tone="info">{sourceAccount.bmLabel}</ToneBadge>
                    ) : null}
                  </span>
                ),
              },
              {
                label: t("transferModal.transferable"),
                value: <span className="num">{formatMoney(maxAmount)}</span>,
              },
            ]}
          />
          {showLiveGap ? (
            <p className="num mt-2 text-xs text-ink-3">
              {capToHolistic
                ? t("transferModal.tiktokLiveGap", {
                    amount: formatMoney(liveUsd),
                  })
                : t("transferModal.holisticAssigned", {
                    amount: formatMoney(holisticUsd),
                  })}
            </p>
          ) : null}
          <p className="mt-2 text-xs text-warn-fg">
            {t("transferModal.statusPrefix", {
              status:
                sourceAccount.status === "disabled"
                  ? t("transferModal.statusSuspendedTransfer")
                  : sourceAccount.status,
            })}
          </p>
        </div>

        <div>
          <PaymentFieldLabel htmlFor="transfer-dest">
            {t("transferModal.to")}
          </PaymentFieldLabel>
          {destinationOptions.length === 0 ? (
            <Note tone="warn">{t("transferModal.noTarget")}</Note>
          ) : (
            <Select
              id="transfer-dest"
              value={toAccountId}
              onChange={(e) => setToAccountId(e.target.value)}
            >
              {destinationOptions.map((account) => {
                const destLive = movableBalanceUsd(
                  liveMetricsByAdvertiser?.[
                    account.externalAccountId?.trim() ?? ""
                  ],
                );
                return (
                  <option key={account.id} value={account.id}>
                    {account.name}
                    {account.bmLabel ? ` · ${account.bmLabel}` : ""}
                    {" · "}
                    {formatMoney(
                      destLive != null ? destLive : account.balance,
                    )}
                  </option>
                );
              })}
            </Select>
          )}
          {destAccount ? (
            <PaymentFieldHint className="break-all font-mono">
              adv {destAccount.externalAccountId?.trim() || "—"}
            </PaymentFieldHint>
          ) : null}
        </div>

        <div>
          <PaymentFieldLabel htmlFor="transfer-amount">
            {t("transferModal.amountLabel")}
          </PaymentFieldLabel>
          <PaymentAmountInput
            id="transfer-amount"
            type="number"
            suffix="USD"
            min={hasTikTokMin ? tiktokMinUsd : 0.01}
            max={maxAmount}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={error ? true : undefined}
            autoFocus
          />
          <PaymentFieldHint>
            {capToHolistic
              ? t("transferModal.maxHolistic", {
                  amount: formatMoney(maxAmount),
                })
              : clientSelfService
              ? t("transferModal.maxLiveBalance", {
                  amount: formatMoney(maxAmount),
                })
              : t("transferModal.maxLiveCupo", {
                  amount: formatMoney(maxAmount),
                })}
          </PaymentFieldHint>
        </div>

        {allowForceLedger ? (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-box border border-line bg-field px-3 py-2.5 text-[13px] leading-snug text-ink-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-[var(--ui-accent-btn)]"
              checked={forceLedgerOnly}
              onChange={(e) => setForceLedgerOnly(e.target.checked)}
            />
            <span>
              Solo ledger (staff): si TikTok falla en origen, igual mover en
              Holistic. Usar con cuidado.
            </span>
          </label>
        ) : null}

        {belowMin ? (
          <div role="status">
            <Note tone="warn">
              {t("transferModal.belowMin", {
                amount: formatMoney(tiktokMinUsd),
              })}
            </Note>
          </div>
        ) : null}

        {error ? (
          <div role="alert">
            <Note tone="warn">{error}</Note>
          </div>
        ) : null}
        {success ? (
          <div role="status">
            <Note tone="ok" icon="check-circle">
              {success}
            </Note>
          </div>
        ) : null}
      </PaymentDialogBody>

      <PaymentDialogFooter>
        <Button variant="outline" onClick={resetAndClose} disabled={loading}>
          {tCommon("close")}
        </Button>
        <Button
          onClick={handleSubmit}
          disabled={loading || !isValid || destinationOptions.length === 0}
        >
          {loading
            ? t("transferModal.transferring")
            : t("transferModal.cta")}
        </Button>
      </PaymentDialogFooter>
    </PaymentDialogFrame>,
    document.body,
  );
}
