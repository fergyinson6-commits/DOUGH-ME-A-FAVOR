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
