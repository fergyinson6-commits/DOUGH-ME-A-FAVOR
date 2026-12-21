-- Migration 008: Audit staff collection of paid, ready orders.

DO $$
BEGIN
    IF to_regclass('public.orders') IS NULL THEN
        RAISE EXCEPTION
            'Order collection migration requires public.orders.';
    END IF;

    IF to_regclass('public.staff_users') IS NULL THEN
        RAISE EXCEPTION
            'Order collection migration requires public.staff_users.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.orders
        WHERE UPPER(BTRIM(order_status)) = 'COLLECTED'
    ) THEN
        RAISE EXCEPTION
            'Resolve existing COLLECTED orders before applying migration 008; collection audit cannot be inferred.';
    END IF;
END
$$;

ALTER TABLE public.orders
    ADD COLUMN collected_at TIMESTAMPTZ,
    ADD COLUMN collected_by_staff_user_id INTEGER,
    ADD CONSTRAINT orders_collected_by_staff_user_id_fkey
        FOREIGN KEY (collected_by_staff_user_id)
        REFERENCES public.staff_users (id)
        ON DELETE RESTRICT,
    ADD CONSTRAINT orders_collection_audit_check
        CHECK (
            (
                UPPER(BTRIM(order_status)) = 'COLLECTED'
                AND collected_at IS NOT NULL
                AND collected_by_staff_user_id IS NOT NULL
            )
            OR (
                UPPER(BTRIM(order_status)) <> 'COLLECTED'
                AND collected_at IS NULL
                AND collected_by_staff_user_id IS NULL
            )
        );
