DROP TRIGGER IF EXISTS record_service_invoice_payment_customer_total
  ON public.debt_payments;
DROP FUNCTION IF EXISTS public.record_service_invoice_payment_customer_total();

CREATE OR REPLACE FUNCTION public.record_service_invoice_charge_customer_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_balance numeric;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = NEW.order_id
    AND organization_id = NEW.organization_id
    AND customer_id = NEW.customer_id
    AND sales_channel = 'SERVICE';

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.customer_ledger
    WHERE customer_id = NEW.customer_id
      AND organization_id = NEW.organization_id
      AND reference_id = NEW.order_id
      AND transaction_type = 'DEBIT'
  ) THEN
    RETURN NEW;
  END IF;

  UPDATE public.customers
  SET balance = COALESCE(balance, 0) - NEW.total_debt,
      total_spent = COALESCE(total_spent, 0) + NEW.total_debt,
      last_visit = GREATEST(last_visit, v_order.created_at)
  WHERE id = NEW.customer_id
    AND organization_id = NEW.organization_id
  RETURNING balance INTO v_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service receivable customer does not belong to the same organization';
  END IF;

  INSERT INTO public.customer_ledger (
    customer_id, transaction_type, amount, balance_after, description,
    reference_id, organization_id
  ) VALUES (
    NEW.customer_id, 'DEBIT', NEW.total_debt, v_balance,
    'Service invoice charge ' || v_order.reference_id,
    NEW.order_id, NEW.organization_id
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_service_invoice_charge_customer_balance()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER record_service_invoice_charge_customer_balance
AFTER INSERT ON public.customer_debts
FOR EACH ROW
EXECUTE FUNCTION public.record_service_invoice_charge_customer_balance();

CREATE TEMP TABLE service_customer_ledger_backfill
ON COMMIT DROP
AS
WITH missing_charges AS (
  SELECT
    d.customer_id,
    d.organization_id,
    o.id AS reference_id,
    'DEBIT'::public.ledger_tx_type AS transaction_type,
    d.total_debt AS amount,
    'Service invoice charge ' || o.reference_id AS description,
    COALESCE(o.created_at, d.created_at) AS created_at
  FROM public.customer_debts d
  JOIN public.orders o
    ON o.id = d.order_id
   AND o.organization_id = d.organization_id
   AND o.customer_id = d.customer_id
   AND o.sales_channel = 'SERVICE'
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.customer_ledger l
    WHERE l.customer_id = d.customer_id
      AND l.organization_id = d.organization_id
      AND l.reference_id = o.id
      AND l.transaction_type = 'DEBIT'
  )
),
service_payment_rows AS (
  SELECT
    dp.id,
    dp.debt_id,
    d.customer_id,
    d.organization_id,
    d.order_id AS reference_id,
    dp.amount,
    dp.created_at,
    ROW_NUMBER() OVER (
      PARTITION BY dp.debt_id, dp.amount
      ORDER BY dp.created_at, dp.id
    ) AS payment_number
  FROM public.debt_payments dp
  JOIN public.customer_debts d ON d.id = dp.debt_id
  JOIN public.orders o
    ON o.id = d.order_id
   AND o.organization_id = d.organization_id
   AND o.sales_channel = 'SERVICE'
),
existing_payment_counts AS (
  SELECT
    d.id AS debt_id,
    l.amount,
    COUNT(*) AS ledger_count
  FROM public.customer_ledger l
  JOIN public.customer_debts d
    ON d.order_id = l.reference_id
   AND d.customer_id = l.customer_id
   AND d.organization_id = l.organization_id
  JOIN public.orders o
    ON o.id = d.order_id
   AND o.sales_channel = 'SERVICE'
  WHERE l.transaction_type = 'CREDIT'
    AND l.description = 'Debt payment ' || d.id
  GROUP BY d.id, l.amount
),
missing_payments AS (
  SELECT
    p.customer_id,
    p.organization_id,
    p.reference_id,
    'CREDIT'::public.ledger_tx_type AS transaction_type,
    p.amount,
    'Debt payment ' || p.debt_id AS description,
    p.created_at
  FROM service_payment_rows p
  LEFT JOIN existing_payment_counts e
    ON e.debt_id = p.debt_id
   AND e.amount = p.amount
  WHERE p.payment_number > COALESCE(e.ledger_count, 0)
)
SELECT * FROM missing_charges
UNION ALL
SELECT * FROM missing_payments;

WITH service_payment_totals AS (
  SELECT
    d.customer_id,
    d.organization_id,
    SUM(dp.amount) AS amount
  FROM public.debt_payments dp
  JOIN public.customer_debts d ON d.id = dp.debt_id
  JOIN public.orders o
    ON o.id = d.order_id
   AND o.organization_id = d.organization_id
   AND o.sales_channel = 'SERVICE'
  GROUP BY d.customer_id, d.organization_id
),
ledger_deltas AS (
  SELECT
    customer_id,
    organization_id,
    SUM(amount) FILTER (WHERE transaction_type = 'DEBIT') AS missing_charge_amount,
    SUM(amount) FILTER (WHERE transaction_type = 'CREDIT') AS missing_payment_amount,
    MAX(created_at) FILTER (WHERE transaction_type = 'DEBIT') AS latest_charge_at
  FROM service_customer_ledger_backfill
  GROUP BY customer_id, organization_id
),
affected_customers AS (
  SELECT customer_id, organization_id FROM ledger_deltas
  UNION
  SELECT customer_id, organization_id FROM service_payment_totals
)
UPDATE public.customers c
SET balance = COALESCE(c.balance, 0)
    - COALESCE(ld.missing_charge_amount, 0)
    + COALESCE(ld.missing_payment_amount, 0),
    total_spent = COALESCE(c.total_spent, 0)
    + COALESCE(ld.missing_charge_amount, 0)
    - COALESCE(spt.amount, 0),
    last_visit = CASE
      WHEN ld.latest_charge_at IS NULL THEN c.last_visit
      ELSE GREATEST(c.last_visit, ld.latest_charge_at)
    END
FROM affected_customers ac
LEFT JOIN ledger_deltas ld
  ON ld.customer_id = ac.customer_id
 AND ld.organization_id = ac.organization_id
LEFT JOIN service_payment_totals spt
  ON spt.customer_id = ac.customer_id
 AND spt.organization_id = ac.organization_id
WHERE c.id = ac.customer_id
  AND c.organization_id = ac.organization_id;

INSERT INTO public.customer_ledger (
  customer_id, transaction_type, amount, balance_after, description,
  reference_id, organization_id, created_at
)
SELECT
  customer_id, transaction_type, amount, 0, description,
  reference_id, organization_id, created_at
FROM service_customer_ledger_backfill;

WITH affected_customers AS (
  SELECT DISTINCT customer_id
  FROM service_customer_ledger_backfill
),
ledger_balances AS (
  SELECT
    l.id,
    c.balance - COALESCE(
      SUM(
        CASE
          WHEN later.transaction_type = 'CREDIT' THEN later.amount
          ELSE -later.amount
        END
      ),
      0
    ) AS balance_after
  FROM public.customer_ledger l
  JOIN affected_customers ac ON ac.customer_id = l.customer_id
  JOIN public.customers c ON c.id = l.customer_id
  LEFT JOIN public.customer_ledger later
    ON later.customer_id = l.customer_id
   AND (later.created_at, later.id) > (l.created_at, l.id)
  GROUP BY l.id, c.balance
)
UPDATE public.customer_ledger l
SET balance_after = lb.balance_after
FROM ledger_balances lb
WHERE l.id = lb.id;

NOTIFY pgrst, 'reload schema';
