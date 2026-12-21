LOCK TABLE public.orders IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.daily_order_counters IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.orders
  ALTER COLUMN display_order_date DROP NOT NULL,
  ALTER COLUMN display_order_number DROP NOT NULL,
  ALTER COLUMN created_at
    SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');

UPDATE public.orders
SET display_order_date = NULL,
    display_order_number = NULL;

DELETE FROM public.daily_order_counters;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_display_number_pair_check
    CHECK ((display_order_date IS NULL) = (display_order_number IS NULL));
