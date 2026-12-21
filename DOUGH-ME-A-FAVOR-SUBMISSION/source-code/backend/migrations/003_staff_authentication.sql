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

CREATE UNIQUE INDEX staff_users_username_lower_key
    ON public.staff_users (lower(username));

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
