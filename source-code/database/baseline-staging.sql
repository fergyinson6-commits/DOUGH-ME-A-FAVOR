BEGIN;

DO $$
BEGIN
    IF current_database() <> 'dmf_test' THEN
        RAISE EXCEPTION
            'Baseline adoption aborted: expected staging database dmf_test, connected to %',
            current_database();
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

LOCK TABLE public.schema_migrations IN EXCLUSIVE MODE;

DO $$
DECLARE
    conflict_detail TEXT;
    required_name TEXT;
BEGIN
    SELECT format(
        'version %s is already recorded with filename %s, expected %s',
        expected.version, actual.filename, expected.filename
    )
    INTO conflict_detail
    FROM (
        VALUES
            ('1'::TEXT, '001_shared_order_fields.sql'::TEXT),
            ('2'::TEXT, '002_order_idempotency_keys.sql'::TEXT),
            ('3'::TEXT, '003_staff_authentication.sql'::TEXT),
            ('4'::TEXT, '004_payment_recording.sql'::TEXT)
    ) AS expected(version, filename)
    JOIN public.schema_migrations AS actual
        ON actual.version = expected.version
    WHERE actual.filename IS DISTINCT FROM expected.filename
    LIMIT 1;

    IF conflict_detail IS NOT NULL THEN
        RAISE EXCEPTION 'Baseline adoption aborted: %', conflict_detail;
    END IF;

    -- Migrations 001–003 are already represented in schema.sql.
    IF to_regclass('public.orders') IS NULL
       OR to_regclass('public.order_items') IS NULL
       OR to_regclass('public.payments') IS NULL THEN
        RAISE EXCEPTION 'Baseline adoption aborted: required base tables are missing.';
    END IF;

    IF EXISTS (
        SELECT required.table_name, required.column_name
        FROM (
            VALUES
                ('orders', 'payment_method'),
                ('orders', 'subtotal'),
                ('order_items', 'product_name'),
                ('order_items', 'variation'),
                ('payments', 'amount_received'),
                ('payments', 'change_amount')
        ) AS required(table_name, column_name)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS c
            WHERE c.table_schema = 'public'
              AND c.table_name = required.table_name
              AND c.column_name = required.column_name
        )
    ) THEN
        RAISE EXCEPTION 'Baseline adoption aborted: migration 001 columns are incomplete.';
    END IF;

    IF to_regclass('public.order_idempotency_keys') IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = 'public.order_idempotency_keys'::regclass
              AND conname = 'order_idempotency_keys_pkey'
       )
       OR NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = 'public.order_idempotency_keys'::regclass
              AND conname = 'order_idempotency_keys_order_id_fkey'
       ) THEN
        RAISE EXCEPTION 'Baseline adoption aborted: migration 002 structure is incomplete.';
    END IF;

    IF to_regclass('public.staff_users') IS NULL
       OR to_regclass('public.staff_sessions') IS NULL
       OR to_regclass('public.staff_users_username_lower_key') IS NULL
       OR to_regclass('public.staff_sessions_staff_user_id_idx') IS NULL
       OR to_regclass('public.staff_sessions_expiration_idx') IS NULL THEN
        RAISE EXCEPTION 'Baseline adoption aborted: migration 003 structure is incomplete.';
    END IF;

    -- Migration 004 is included in schema.sql; verify every required column,
    -- constraint, and index before recording it as already applied.
    IF EXISTS (
        SELECT required.column_name
        FROM (
            VALUES
                ('recorded_by_staff_user_id'),
                ('idempotency_key'),
                ('request_hash')
        ) AS required(column_name)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS c
            WHERE c.table_schema = 'public'
              AND c.table_name = 'payments'
              AND c.column_name = required.column_name
        )
    ) THEN
        RAISE EXCEPTION 'Baseline adoption aborted: migration 004 payment columns are incomplete.';
    END IF;

    FOR required_name IN
        SELECT name FROM (VALUES
            ('payments_idempotency_fields_check'),
            ('payments_request_hash_check'),
            ('payments_paid_method_check'),
            ('payments_paid_cash_details_check'),
            ('payments_paid_gcash_details_check'),
            ('payments_paid_idempotency_check'),
            ('payments_paid_staff_attribution_check'),
            ('payments_recorded_by_staff_user_id_fkey')
        ) AS required(name)
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conrelid = 'public.payments'::regclass
              AND conname = required_name
        ) THEN
            RAISE EXCEPTION
                'Baseline adoption aborted: migration 004 constraint % is missing.',
                required_name;
        END IF;
    END LOOP;

    FOR required_name IN
        SELECT name FROM (VALUES
            ('payments_one_paid_per_order_idx'),
            ('payments_idempotency_key_key'),
            ('payments_gcash_reference_key'),
            ('payments_order_history_idx'),
            ('payments_recorded_by_staff_user_id_idx')
        ) AS required(name)
    LOOP
        IF to_regclass('public.' || required_name) IS NULL THEN
            RAISE EXCEPTION
                'Baseline adoption aborted: migration 004 index % is missing.',
                required_name;
        END IF;
    END LOOP;
END
$$;

INSERT INTO public.schema_migrations (version, filename)
SELECT expected.version, expected.filename
FROM (
    VALUES
        ('1'::TEXT, '001_shared_order_fields.sql'::TEXT),
        ('2'::TEXT, '002_order_idempotency_keys.sql'::TEXT),
        ('3'::TEXT, '003_staff_authentication.sql'::TEXT),
        ('4'::TEXT, '004_payment_recording.sql'::TEXT)
) AS expected(version, filename)
WHERE NOT EXISTS (
    SELECT 1
    FROM public.schema_migrations AS existing
    WHERE existing.version = expected.version
);

COMMIT;
