DO $$
BEGIN
    IF to_regclass('public.payments') IS NULL THEN
        RAISE EXCEPTION
            'Payment recording migration requires public.payments.';
    END IF;

    IF to_regclass('public.staff_users') IS NULL THEN
        RAISE EXCEPTION
            'Payment recording migration requires public.staff_users.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'staff_users'
          AND column_name = 'id'
          AND data_type = 'integer'
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration requires public.staff_users.id as an integer.';
    END IF;

    IF EXISTS (
        SELECT required.column_name
        FROM (
            VALUES
                ('id'),
                ('order_id'),
                ('payment_method'),
                ('amount'),
                ('payment_status'),
                ('reference_number'),
                ('created_at'),
                ('amount_received'),
                ('change_amount')
        ) AS required(column_name)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS existing
            WHERE existing.table_schema = 'public'
              AND existing.table_name = 'payments'
              AND existing.column_name = required.column_name
        )
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration requires the existing payment columns.';
    END IF;
END
$$;

LOCK TABLE public.payments IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.payments
        WHERE UPPER(BTRIM(payment_status)) = 'PAID'
        GROUP BY order_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration requires at most one PAID payment per order.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payments
        WHERE UPPER(BTRIM(payment_status)) = 'PAID'
          AND UPPER(BTRIM(payment_method)) NOT IN ('CASH', 'GCASH')
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration found a PAID payment with an unsupported method.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payments
        WHERE UPPER(BTRIM(payment_status)) = 'PAID'
          AND UPPER(BTRIM(payment_method)) = 'CASH'
          AND (
              amount_received IS NULL
              OR amount_received < amount
              OR change_amount IS NULL
              OR change_amount IS DISTINCT FROM (amount_received - amount)
          )
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration found an invalid PAID CASH payment.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payments
        WHERE UPPER(BTRIM(payment_status)) = 'PAID'
          AND UPPER(BTRIM(payment_method)) = 'GCASH'
          AND (
              reference_number IS NULL
              OR BTRIM(reference_number) = ''
              OR amount_received IS NULL
              OR amount_received IS DISTINCT FROM amount
              OR change_amount IS NULL
              OR change_amount IS DISTINCT FROM 0::NUMERIC
          )
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration found an invalid PAID GCASH payment.';
    END IF;

    IF EXISTS (
        SELECT lower(BTRIM(reference_number))
        FROM public.payments
        WHERE UPPER(BTRIM(payment_status)) = 'PAID'
          AND UPPER(BTRIM(payment_method)) = 'GCASH'
          AND reference_number IS NOT NULL
          AND BTRIM(reference_number) <> ''
        GROUP BY lower(BTRIM(reference_number))
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Payment recording migration requires unique normalized GCASH references.';
    END IF;
END
$$;

ALTER TABLE public.payments
    ADD COLUMN recorded_by_staff_user_id INTEGER,
    ADD COLUMN idempotency_key UUID,
    ADD COLUMN request_hash VARCHAR(64),
    ADD CONSTRAINT payments_idempotency_fields_check
        CHECK ((idempotency_key IS NULL) = (request_hash IS NULL)),
    ADD CONSTRAINT payments_request_hash_check
        CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT payments_paid_method_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR UPPER(BTRIM(payment_method)) IN ('CASH', 'GCASH')
        ),
    ADD CONSTRAINT payments_paid_cash_details_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR UPPER(BTRIM(payment_method)) <> 'CASH'
            OR (
                amount_received IS NOT NULL
                AND amount_received >= amount
                AND change_amount IS NOT NULL
                AND change_amount = amount_received - amount
            )
        ),
    ADD CONSTRAINT payments_paid_gcash_details_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR UPPER(BTRIM(payment_method)) <> 'GCASH'
            OR (
                reference_number IS NOT NULL
                AND BTRIM(reference_number) <> ''
                AND amount_received IS NOT NULL
                AND amount_received = amount
                AND change_amount IS NOT NULL
                AND change_amount = 0
            )
        ),
    ADD CONSTRAINT payments_paid_idempotency_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR (idempotency_key IS NOT NULL AND request_hash IS NOT NULL)
        ) NOT VALID,
    ADD CONSTRAINT payments_paid_staff_attribution_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR recorded_by_staff_user_id IS NOT NULL
        ) NOT VALID;

ALTER TABLE public.payments
    ADD CONSTRAINT payments_recorded_by_staff_user_id_fkey
        FOREIGN KEY (recorded_by_staff_user_id)
        REFERENCES public.staff_users (id)
        ON DELETE RESTRICT;

CREATE UNIQUE INDEX payments_one_paid_per_order_idx
    ON public.payments (order_id)
    WHERE UPPER(BTRIM(payment_status)) = 'PAID';

CREATE UNIQUE INDEX payments_idempotency_key_key
    ON public.payments (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX payments_gcash_reference_key
    ON public.payments (lower(BTRIM(reference_number)))
    WHERE UPPER(BTRIM(payment_status)) = 'PAID'
      AND UPPER(BTRIM(payment_method)) = 'GCASH'
      AND reference_number IS NOT NULL
      AND BTRIM(reference_number) <> '';

CREATE INDEX payments_order_history_idx
    ON public.payments (order_id, created_at DESC, id DESC);

CREATE INDEX payments_recorded_by_staff_user_id_idx
    ON public.payments (recorded_by_staff_user_id)
    WHERE recorded_by_staff_user_id IS NOT NULL;
