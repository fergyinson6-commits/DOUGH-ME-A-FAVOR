# Staff authentication setup

## Database setup

Review `migrations/003_staff_authentication.sql` and schedule it for the intended
database using the project's normal migration process. This migration has not
been run by this implementation.

## Initial administrator

After the migration is applied, set these variables in the backend process
environment (do not put them in source control or pass the password as a
command-line argument):

- `DMF_BOOTSTRAP_ADMIN_USERNAME` — 3–64 letters, digits, dots, underscores, or hyphens.
- `DMF_BOOTSTRAP_ADMIN_PASSWORD` — 12–72 UTF-8 bytes.
- `DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME` — 1–100 characters.

Run `npm run bootstrap-admin` once from `backend/`, then remove the bootstrap
variables from the process environment. The command refuses to create another
admin if any admin account already exists. It stores a bcrypt hash, never the
password. Keep the environment values in a trusted secret manager or protected
operator shell; do not log them.

Use the authenticated `POST /api/admin/staff` endpoint to create cashier and
kitchen accounts afterward. Admin account creation and role/active-state
changes require an authenticated admin session and a valid CSRF token.

## Runtime configuration

- Set `CORS_ORIGINS` to a comma-separated list of exact frontend origins.
- The backend binds to loopback by default. For LAN access, place a trusted
  reverse proxy in front of it and terminate TLS at that proxy. Keep the Node
  backend on loopback where possible; otherwise restrict its port so only the
  proxy can connect. Set `TRUSTED_PROXY` to the exact proxy IP address(es)
  (comma-separated), `REQUIRE_HTTPS=true`, and configure the proxy to overwrite
  `X-Forwarded-Proto` with the actual client connection scheme. The backend
  trusts forwarded protocol information only from those IPs and rejects staff
  access unless it sees HTTPS. Do not expose the service directly to the
  internet.
- Production requires `CORS_ORIGINS` and `TRUSTED_PROXY`; production also
  requires HTTPS for staff endpoints and enables the `Secure` session cookie
  flag. Local development can continue to use HTTP without `REQUIRE_HTTPS`.
- In development, localhost origins are accepted for local testing.
- The cashier browser must use the backend host in `window.DMF_API_BASE_URL`
  (or the default `http://localhost:3000` when both run on the same machine).
- Serve browser clients from the same site as the API when using the default
  `SameSite=Lax` cookie. Cross-site deployments require HTTPS and a separately
  reviewed cookie/CORS/CSRF configuration.

Staff sessions are opaque random tokens in HTTP-only cookies. Only a SHA-256
hash of each session token is stored in PostgreSQL. Sessions expire after eight
hours; logout and account deactivation revoke sessions. CSRF tokens are bound to the
session token and sent in the `X-CSRF-Token` header for authenticated writes.
