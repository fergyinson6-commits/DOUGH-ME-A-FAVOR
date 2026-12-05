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
