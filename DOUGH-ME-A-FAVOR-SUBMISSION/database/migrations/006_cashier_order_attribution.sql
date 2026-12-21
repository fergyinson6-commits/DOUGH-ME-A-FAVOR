-- Migration 006: Track the staff member who created a cashier-assisted order.
-- Kiosk-created orders will keep NULL in this column.

ALTER TABLE public.orders
  ADD COLUMN created_by_staff_user_id INTEGER;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_created_by_staff_user_id_fkey
  FOREIGN KEY (created_by_staff_user_id)
  REFERENCES public.staff_users(id)
  ON DELETE RESTRICT;

CREATE INDEX idx_orders_created_by_staff_user_id
  ON public.orders(created_by_staff_user_id);