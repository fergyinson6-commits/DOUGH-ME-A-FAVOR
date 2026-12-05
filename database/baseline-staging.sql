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
BEGIN
    SELECT format(
        'version %s is already recorded with filename %s, expected %s',
        expected.version,
        actual.filename,
        expected.filename
    )
    INTO conflict_detail
    FROM (
        VALUES
            ('1'::TEXT, '001_shared_order_fields.sql'::TEXT),
            ('2'::TEXT, '002_order_idempotency_keys.sql'::TEXT),
            ('3'::TEXT, '003_staff_authentication.sql'::TEXT)
    ) AS expected(version, filename)
    JOIN public.schema_migrations AS actual
        ON actual.version = expected.version
    WHERE actual.filename IS DISTINCT FROM expected.filename
    LIMIT 1;

    IF conflict_detail IS NOT NULL THEN
        RAISE EXCEPTION 'Baseline adoption aborted: %', conflict_detail;
    END IF;
END
$$;

INSERT INTO public.schema_migrations (version, filename)
SELECT expected.version, expected.filename
FROM (
    VALUES
        ('1'::TEXT, '001_shared_order_fields.sql'::TEXT),
        ('2'::TEXT, '002_order_idempotency_keys.sql'::TEXT),
        ('3'::TEXT, '003_staff_authentication.sql'::TEXT)
) AS expected(version, filename)
WHERE NOT EXISTS (
    SELECT 1
    FROM public.schema_migrations AS existing
    WHERE existing.version = expected.version
);

COMMIT;
