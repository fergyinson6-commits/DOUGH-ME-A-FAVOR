BEGIN;

ALTER TABLE public.staff_users
    DROP CONSTRAINT staff_users_role_check,
    ADD CONSTRAINT staff_users_role_check
        CHECK (role IN ('ADMIN', 'CASHIER', 'KITCHEN'));

COMMIT;
