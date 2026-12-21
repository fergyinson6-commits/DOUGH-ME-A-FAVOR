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

Run the bootstrap only as a one-off backend container in the Kong Compose
network. It refuses to run unless the configured target is `dmf-postgres:5432`
and `dmf_kiosk`, the connection pool has that same target, and PostgreSQL
confirms the connected database, TCP port, and a valid server IP address.
The host-local `.env` and staging `.env.test` targets are intentionally rejected.
Remove the bootstrap variables from the process environment after the one-time
run. The command refuses to create another admin if any admin account already
exists. It stores a bcrypt hash, never the password. Keep the environment values
in a trusted secret manager or protected operator shell; do not log them.

Apply migration `010_allow_kitchen_staff_role.sql` after the existing
migrations to allow all three supported roles. Use the authenticated
`POST /api/admin/staff` endpoint to create CASHIER and KITCHEN accounts.
Only ADMIN may view or manage staff accounts; account creation and
role/active-state changes require the existing admin session and a valid CSRF
token. ADMIN accounts cannot be created or assigned through Staff Management.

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

ADMIN and CASHIER staff sign in through the shared `POST /api/auth/login`
endpoint. Cashier and administrative writes use the returned in-memory CSRF
token. The Kitchen View itself has no staff login; its public order feed remains
read-only.

Kitchen status writes retain authenticated KITCHEN-role and CSRF protection by
default. The optional Kong Compose deployment can instead explicitly enable
`KDS_KONG_WRITES_ENABLED=true` with `KDS_KONG_PROXY_IP` set to the exact Kong
address also listed in `TRUSTED_PROXY`. That narrow mode is production-only and
requires the request to arrive from that peer over trusted HTTPS with a
configured Origin; the endpoint still requires the JSON content type and
`X-KDS-Action` header and enforces adjacent paid-order transitions. The Compose
stack publishes only Kong on host loopback and keeps the backend on an internal
network. This is a local deployment boundary, not Kitchen staff authentication
or a LAN/public security model. The separate KDS staging launcher continues to
use its development-only loopback guard.

Staff sessions are opaque random tokens in HTTP-only cookies. Only a SHA-256
hash of each session token is stored in PostgreSQL. Sessions expire after eight
hours; logout and account deactivation revoke sessions. CSRF tokens are bound to the
session token and sent in the `X-CSRF-Token` header for authenticated writes.
