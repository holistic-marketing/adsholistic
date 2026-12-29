-- Bot de soporte (gerencia): registro de cada acción y movimiento de saldo entre
-- clientes distintos. Acceso solo desde el servidor con service_role.
--
-- 1) ops_bot_actions: toda acción se prepara, se confirma y se ejecuta una sola
--    vez. El cambio de estado es atómico (UPDATE ... WHERE status = 'prepared').
-- 2) ledger_transfer_between_wallets: saca saldo de la cartera de un cliente y lo
--    pone en la de otro en una sola transacción. No toca TikTok ni los depósitos
--    (deposit_confirmed), así que no cuenta como venta nueva.

BEGIN;

CREATE TABLE IF NOT EXISTS public.ops_bot_actions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN (
    'asignar', 'recargar', 'transferir', 'recuperar',
    'entre_clientes', 'renombrar', 'vincular', 'desvincular'
  )),
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN (
    'prepared', 'pending_approval', 'executing', 'succeeded',
    'partial', 'failed', 'rejected', 'cancelled'
  )),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email text NOT NULL,
  cliente_id text NOT NULL,
  cliente_name text NOT NULL,
  target_cliente_id text,
  target_cliente_name text,
  amount_cents bigint CHECK (amount_cents IS NULL OR amount_cents > 0),
  -- Datos ya validados por el servidor; el navegador nunca los reenvía.
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_reasons text[] NOT NULL DEFAULT '{}',
  result jsonb,
  error text,
  voucher_hash text,
  voucher_operation_code text,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_email text,
  decided_at timestamptz,
  expires_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ops_bot_actions_pkey PRIMARY KEY (id)
);

COMMENT ON TABLE public.ops_bot_actions IS
  'Acciones del bot de soporte: quién la pidió, quién la aprobó, qué se movió y cómo terminó.';

CREATE INDEX IF NOT EXISTS idx_ops_bot_actions_created
  ON public.ops_bot_actions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ops_bot_actions_pending
  ON public.ops_bot_actions (created_at) WHERE status = 'pending_approval';

-- El mismo comprobante no puede estar en dos recargas del bot a la vez.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ops_bot_actions_voucher_hash
  ON public.ops_bot_actions (voucher_hash)
  WHERE voucher_hash IS NOT NULL
    AND status IN ('pending_approval', 'executing', 'succeeded', 'partial');
CREATE UNIQUE INDEX IF NOT EXISTS uq_ops_bot_actions_voucher_operation
  ON public.ops_bot_actions (voucher_operation_code)
  WHERE voucher_operation_code IS NOT NULL
    AND status IN ('pending_approval', 'executing', 'succeeded', 'partial');

ALTER TABLE public.ops_bot_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_bot_actions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_bot_actions TO service_role;

CREATE OR REPLACE FUNCTION public.ledger_transfer_between_wallets(
  p_from_organization_id uuid,
  p_to_organization_id uuid,
  p_amount_cents bigint,
  p_idempotency_key text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_created_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from_wallet uuid;
  v_to_wallet uuid;
  v_from_currency text;
  v_to_currency text;
  v_available bigint;
  v_out uuid;
  v_in uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'idempotency_key is required';
  END IF;
  IF p_from_organization_id IS NULL OR p_to_organization_id IS NULL
     OR p_from_organization_id = p_to_organization_id THEN
    RAISE EXCEPTION 'Source and destination organizations must be different';
  END IF;

  SELECT id, upper(currency) INTO v_from_wallet, v_from_currency
  FROM public.wallets WHERE organization_id = p_from_organization_id
  ORDER BY created_at LIMIT 1;
  SELECT id, upper(currency) INTO v_to_wallet, v_to_currency
  FROM public.wallets WHERE organization_id = p_to_organization_id
  ORDER BY created_at LIMIT 1;

  IF v_from_wallet IS NULL OR v_to_wallet IS NULL THEN
    RAISE EXCEPTION 'Wallet not found';
  END IF;
  IF v_from_currency <> v_to_currency THEN
    RAISE EXCEPTION 'Wallet currencies do not match';
  END IF;

  -- Mismo orden siempre: dos movimientos cruzados no se traban entre sí.
  PERFORM 1 FROM public.wallets
  WHERE id IN (v_from_wallet, v_to_wallet) ORDER BY id FOR UPDATE;

  -- Reintento con la misma clave: devuelve lo ya asentado, no mueve de nuevo.
  SELECT id INTO v_out FROM public.ledger_journals
  WHERE organization_id = p_from_organization_id AND idempotency_key = p_idempotency_key;
  SELECT id INTO v_in FROM public.ledger_journals
  WHERE organization_id = p_to_organization_id AND idempotency_key = p_idempotency_key;
  IF v_out IS NOT NULL AND v_in IS NOT NULL THEN
    RETURN jsonb_build_object('out_journal_id', v_out, 'in_journal_id', v_in, 'replayed', true);
  ELSIF v_out IS NOT NULL OR v_in IS NOT NULL THEN
    RAISE EXCEPTION 'idempotency_key already used by another movement';
  END IF;

  PERFORM public.ensure_wallet_ledger_accounts(v_from_wallet);
  PERFORM public.ensure_wallet_ledger_accounts(v_to_wallet);

  v_available := COALESCE(public.get_ledger_account_balance_cents(
    public.get_ledger_account_id(v_from_wallet, NULL, 'wallet_available')), 0);
  IF v_available < p_amount_cents THEN
    RAISE EXCEPTION 'Insufficient wallet balance. available=%, requested=%', v_available, p_amount_cents;
  END IF;

  -- Las descripciones las ve cada cliente: nunca nombran al otro.
  v_out := public.ledger_post_two_sided(
    p_from_organization_id, v_from_wallet, 'client_transfer_out',
    public.get_ledger_account_id(v_from_wallet, NULL, 'external_funding'),
    public.get_ledger_account_id(v_from_wallet, NULL, 'wallet_available'),
    p_amount_cents, v_from_currency, NULL, NULL, NULL, NULL,
    p_idempotency_key, 'Saldo retirado por soporte',
    COALESCE(p_metadata, '{}'::jsonb), p_created_by
  );
  v_in := public.ledger_post_two_sided(
    p_to_organization_id, v_to_wallet, 'client_transfer_in',
    public.get_ledger_account_id(v_to_wallet, NULL, 'wallet_available'),
    public.get_ledger_account_id(v_to_wallet, NULL, 'external_funding'),
    p_amount_cents, v_to_currency, NULL, NULL, NULL, NULL,
    p_idempotency_key, 'Saldo agregado por soporte',
    COALESCE(p_metadata, '{}'::jsonb), p_created_by
  );

  PERFORM public.recalculate_legacy_balances(v_from_wallet);
  PERFORM public.recalculate_legacy_balances(v_to_wallet);

  RETURN jsonb_build_object('out_journal_id', v_out, 'in_journal_id', v_in, 'replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_transfer_between_wallets(uuid, uuid, bigint, text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_transfer_between_wallets(uuid, uuid, bigint, text, jsonb, uuid)
  TO service_role;

COMMIT;
