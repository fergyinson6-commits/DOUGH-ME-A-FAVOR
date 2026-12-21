CREATE TABLE public.products (
    id INTEGER GENERATED ALWAYS AS IDENTITY,
    name CHARACTER VARYING(150) NOT NULL,
    category CHARACTER VARYING(50) NOT NULL,
    price NUMERIC(10, 2) NOT NULL,
    image_url TEXT,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT products_pkey PRIMARY KEY (id),
    CONSTRAINT products_price_check CHECK (price >= 0)
);

CREATE TABLE public.orders (
    id INTEGER GENERATED ALWAYS AS IDENTITY,
    order_number CHARACTER VARYING(30) NOT NULL,
    order_type CHARACTER VARYING(20) NOT NULL,
    order_status CHARACTER VARYING(30) NOT NULL DEFAULT 'PENDING',
    payment_status CHARACTER VARYING(30) NOT NULL DEFAULT 'PENDING',
    total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    payment_method TEXT,
    subtotal NUMERIC(12, 2),
    CONSTRAINT orders_pkey PRIMARY KEY (id),
    CONSTRAINT orders_order_number_key UNIQUE (order_number)
);

CREATE TABLE public.order_idempotency_keys (
    idempotency_key UUID NOT NULL,
    request_hash CHARACTER(64) NOT NULL,
    order_id INTEGER NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT order_idempotency_keys_pkey PRIMARY KEY (idempotency_key),
    CONSTRAINT order_idempotency_keys_request_hash_check
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT order_idempotency_keys_order_id_key UNIQUE (order_id),
    CONSTRAINT order_idempotency_keys_order_id_fkey
        FOREIGN KEY (order_id) REFERENCES public.orders (id)
);

CREATE TABLE public.order_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY,
    order_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price NUMERIC(10, 2) NOT NULL,
    subtotal NUMERIC(10, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
    product_name TEXT,
    variation TEXT,
    CONSTRAINT order_items_pkey PRIMARY KEY (id),
    CONSTRAINT order_items_order_id_fkey
        FOREIGN KEY (order_id) REFERENCES public.orders (id),
    CONSTRAINT order_items_product_id_fkey
        FOREIGN KEY (product_id) REFERENCES public.products (id),
    CONSTRAINT order_items_quantity_check CHECK (quantity > 0),
    CONSTRAINT order_items_unit_price_check CHECK (unit_price >= 0)
);

CREATE TABLE public.payments (
    id INTEGER GENERATED ALWAYS AS IDENTITY,
    order_id INTEGER NOT NULL,
    payment_method CHARACTER VARYING(30) NOT NULL,
    amount NUMERIC(10, 2) NOT NULL,
    payment_status CHARACTER VARYING(20) NOT NULL DEFAULT 'PENDING',
    reference_number CHARACTER VARYING(100),
    paid_at TIMESTAMP WITHOUT TIME ZONE,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    amount_received NUMERIC(12, 2),
    change_amount NUMERIC(12, 2),
    recorded_by_staff_user_id INTEGER,
    idempotency_key UUID,
    request_hash VARCHAR(64),
    CONSTRAINT payments_pkey PRIMARY KEY (id),
    CONSTRAINT payments_order_id_fkey
        FOREIGN KEY (order_id) REFERENCES public.orders (id),
    CONSTRAINT payments_amount_check CHECK (amount > 0),
    CONSTRAINT payments_idempotency_fields_check
        CHECK ((idempotency_key IS NULL) = (request_hash IS NULL)),
    CONSTRAINT payments_request_hash_check
        CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT payments_paid_method_check
        CHECK (
            UPPER(BTRIM(payment_status)) <> 'PAID'
            OR UPPER(BTRIM(payment_method)) IN ('CASH', 'GCASH')
        ),
    CONSTRAINT payments_paid_cash_details_check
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
    CONSTRAINT payments_paid_gcash_details_check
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
        )
);

CREATE TABLE public.staff_users (
    id INTEGER GENERATED ALWAYS AS IDENTITY,
    username CHARACTER VARYING(64) NOT NULL,
    display_name CHARACTER VARYING(100) NOT NULL,
    password_hash TEXT NOT NULL,
    role CHARACTER VARYING(20) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT staff_users_pkey PRIMARY KEY (id),
    CONSTRAINT staff_users_username_check
        CHECK (username ~ '^[A-Za-z0-9._-]{3,64}$'),
    CONSTRAINT staff_users_display_name_check
        CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
    CONSTRAINT staff_users_password_hash_check
        CHECK (password_hash LIKE '$2%'),
    CONSTRAINT staff_users_role_check
        CHECK (role IN ('ADMIN', 'CASHIER', 'KITCHEN'))
);

ALTER TABLE public.payments
    ADD CONSTRAINT payments_recorded_by_staff_user_id_fkey
        FOREIGN KEY (recorded_by_staff_user_id)
        REFERENCES public.staff_users (id)
        ON DELETE RESTRICT,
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

CREATE UNIQUE INDEX staff_users_username_lower_key
    ON public.staff_users (lower(username));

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

CREATE TABLE public.staff_sessions (
    token_hash CHARACTER(64) NOT NULL,
    staff_user_id INTEGER NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT staff_sessions_pkey PRIMARY KEY (token_hash),
    CONSTRAINT staff_sessions_token_hash_check
        CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT staff_sessions_staff_user_id_fkey
        FOREIGN KEY (staff_user_id) REFERENCES public.staff_users (id)
        ON DELETE CASCADE,
    CONSTRAINT staff_sessions_expiration_check
        CHECK (expires_at > created_at)
);

CREATE INDEX staff_sessions_staff_user_id_idx
    ON public.staff_sessions (staff_user_id);

CREATE INDEX staff_sessions_expiration_idx
    ON public.staff_sessions (expires_at)
    WHERE revoked_at IS NULL;

-- Future-only ERPNext POS Invoice export queue (migration 012).
-- Migration 012: Future-only ERPNext POS Invoice export queue.
-- Queue rows are created only for payments recorded after this migration is applied.
-- No historical payments or orders are backfilled.

CREATE TABLE public.erpnext_pos_invoice_exports (
    id BIGSERIAL PRIMARY KEY,
    payment_id INTEGER NOT NULL,
    order_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    available_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    locked_at TIMESTAMPTZ,
    erpnext_pos_invoice TEXT,
    last_error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    CONSTRAINT erpnext_pos_invoice_exports_payment_id_fkey
        FOREIGN KEY (payment_id) REFERENCES public.payments(id) ON DELETE RESTRICT,
    CONSTRAINT erpnext_pos_invoice_exports_order_id_fkey
        FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
    CONSTRAINT erpnext_pos_invoice_exports_payment_id_unique UNIQUE (payment_id),
    CONSTRAINT erpnext_pos_invoice_exports_status_check
        CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED')),
    CONSTRAINT erpnext_pos_invoice_exports_attempt_count_check
        CHECK (attempt_count >= 0),
    CONSTRAINT erpnext_pos_invoice_exports_success_check
        CHECK (
            (status = 'SUCCEEDED' AND erpnext_pos_invoice IS NOT NULL AND completed_at IS NOT NULL)
            OR status <> 'SUCCEEDED'
        )
);

CREATE INDEX idx_erpnext_pos_invoice_exports_pending
    ON public.erpnext_pos_invoice_exports (available_at, id)
    WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX idx_erpnext_pos_invoice_exports_order_id
    ON public.erpnext_pos_invoice_exports (order_id);
