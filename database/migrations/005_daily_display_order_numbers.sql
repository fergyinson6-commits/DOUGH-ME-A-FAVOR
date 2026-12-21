
-- Migration 005: Daily display order numbers using Philippine time.
-- Preserve the existing internal order_number.

ALTER TABLE public.orders
  ADD COLUMN display_order_date DATE,
  ADD COLUMN display_order_number INTEGER;

CREATE TABLE public.daily_order_counters (
  order_date DATE PRIMARY KEY,
  last_number INTEGER NOT NULL CHECK (last_number >= 0)
);

ALTER TABLE public.orders
  ADD CONSTRAINT orders_display_number_positive
    CHECK (display_order_number > 0),
  ADD CONSTRAINT orders_display_number_per_day_unique
    UNIQUE (display_order_date, display_order_number);

-- Automatically assign the next display number to every new order.
CREATE OR REPLACE FUNCTION public.assign_daily_display_order_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  local_order_date DATE;
  allocated_number INTEGER;
BEGIN
  IF NEW.created_at IS NULL THEN
    NEW.created_at := CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
  END IF;

  local_order_date :=
    (NEW.created_at AT TIME ZONE 'UTC'
      AT TIME ZONE 'Asia/Manila')::DATE;

  INSERT INTO public.daily_order_counters AS counter
    (order_date, last_number)
  VALUES (local_order_date, 1)
  ON CONFLICT (order_date)
  DO UPDATE SET last_number = counter.last_number + 1
  RETURNING last_number INTO allocated_number;

  NEW.display_order_date := local_order_date;
  NEW.display_order_number := allocated_number;

  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_assign_daily_display_number
BEFORE INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.assign_daily_display_order_number();
