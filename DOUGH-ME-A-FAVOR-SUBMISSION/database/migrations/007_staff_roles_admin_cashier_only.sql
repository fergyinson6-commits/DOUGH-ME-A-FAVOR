-- Migration 007: Restrict staff roles to ADMIN and CASHIER.
-- Do not remove or alter existing staff accounts as part of this migration.

DO $$
BEGIN
    IF to_regclass('public.staff_users') IS NULL THEN
        RAISE EXCEPTION
            'Staff role migration requires public.staff_users.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.staff_users
        WHERE role NOT IN ('ADMIN', 'CASHIER')
    ) THEN
        RAISE EXCEPTION
            'Resolve unsupported staff roles before applying migration 007.';
    END IF;
END;
$$;

ALTER TABLE public.staff_users
    DROP CONSTRAINT staff_users_role_check,
    ADD CONSTRAINT staff_users_role_check
        CHECK (role IN ('ADMIN', 'CASHIER'));
