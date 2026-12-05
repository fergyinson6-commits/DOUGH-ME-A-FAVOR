
-- Migration 005: Daily display order numbers using Philippine time.
-- Preserve the existing internal order_number.

ALTER TABLE public.orders
  ADD COLUMN display_order_date DATE,
  ADD COLUMN display_order_number INTEGER;

CREATE TABLE public.daily_order_counters (
  order_date DATE PRIMARY KEY,
  last_number INTEGER NOT NULL CHECK (last_number >= 0)
);

-- Backfill existing orders using Asia/Manila calendar dates.
WITH ranked_orders AS (
  SELECT
    id,
    (created_at AT TIME ZONE 'UTC'
      AT TIME ZONE 'Asia/Manila')::date AS order_date,
    ROW_NUMBER() OVER (
      PARTITION BY (
        created_at AT TIME ZONE 'UTC'
        AT TIME ZONE 'Asia/Manila'
      )::date
      ORDER BY created_at ASC, id ASC
    )::integer AS display_number
  FROM public.orders
)
UPDATE public.orders AS o
SET
  display_order_date = r.order_date,
  display_order_number = r.display_number
FROM ranked_orders AS r
WHERE o.id = r.id;

-- Initialize each day's counter from its highest assigned number.
INSERT INTO public.daily_order_counters (order_date, last_number)
SELECT display_order_date, MAX(display_order_number)
FROM public.orders
GROUP BY display_order_date;

-- Require a valid display number for every order.
ALTER TABLE public.orders
  ALTER COLUMN display_order_date SET NOT NULL,
  ALTER COLUMN display_order_number SET NOT NULL;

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
