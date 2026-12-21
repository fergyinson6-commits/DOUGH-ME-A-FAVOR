const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { rateLimit } = require("express-rate-limit");

const SESSION_COOKIE = "dmf_staff_session";
const SESSION_DURATION_HOURS = 8;
const STAFF_ROLES = new Set(["ADMIN", "CASHIER", "KITCHEN"]);
const MANAGED_STAFF_ROLES = new Set(["CASHIER", "KITCHEN"]);
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BCRYPT_ROUNDS = 12;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function makeCsrfToken(sessionToken) {
  return crypto
    .createHmac("sha256", sessionToken)
    .update("dmf-staff-csrf-v1")
    .digest("base64url");
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length
    && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function getSessionToken(req) {
  const cookieHeader = req.get("Cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    const token = part.slice(separator + 1).trim();
    return SESSION_TOKEN_PATTERN.test(token) ? token : null;
  }
  return null;
}

function cookieOptions(secure) {
  return [
    `${SESSION_COOKIE}=`,
    "Path=/api",
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

function setSessionCookie(res, token, secure) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/api",
    `Max-Age=${SESSION_DURATION_HOURS * 60 * 60}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function isValidOrigin(origin, allowedOrigins, allowLocalDevelopmentOrigins) {
  if (typeof origin !== "string" || origin === "null") return false;
  if (allowedOrigins.has(origin)) return true;
  if (!allowLocalDevelopmentOrigins) return false;
  try {
    const parsed = new URL(origin);
    return ["http:", "https:"].includes(parsed.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
      && parsed.origin === origin;
  } catch {
    return false;
  }
}

function getStaffFromRow(row) {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
  };
}

function createAuth({ pool, env = process.env }) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required for authentication.");
  }
  const secureCookies = env.NODE_ENV === "production" || env.REQUIRE_HTTPS === "true";
  const requireHttps = secureCookies;
  const allowedOrigins = new Set(
    (env.CORS_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  const allowLocalDevelopmentOrigins = env.NODE_ENV !== "production"
    && !env.CORS_ORIGINS;
  const dummyPasswordHash = bcrypt.hash(
    crypto.randomBytes(32).toString("hex"),
    BCRYPT_ROUNDS,
  );

  function requireTrustedOrigin(req, res, next) {
    if (!isValidOrigin(
      req.get("Origin"),
      allowedOrigins,
      allowLocalDevelopmentOrigins,
    )) {
      return res.status(403).json({
        status: "error",
        message: "Request origin is not allowed.",
      });
    }
    return next();
  }

  function requireSecureTransport(req, res, next) {
    if (requireHttps && !req.secure) {
      return res.status(403).json({
        status: "error",
        message: "HTTPS is required for staff access.",
      });
    }
    return next();
  }

  async function loadSession(req, res, next) {
    res.setHeader("Cache-Control", "no-store");
    if (requireHttps && !req.secure) {
      return res.status(403).json({
        status: "error",
        message: "HTTPS is required for staff access.",
      });
    }
    const token = getSessionToken(req);
    if (!token) {
      return res.status(401).json({ status: "error", message: "Authentication required." });
    }
    try {
      const result = await pool.query(
        `SELECT u.id, u.username, u.display_name, u.role,
                s.token_hash, s.expires_at
         FROM public.staff_sessions AS s
         JOIN public.staff_users AS u ON u.id = s.staff_user_id
         WHERE s.token_hash = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > CURRENT_TIMESTAMP
           AND u.is_active = TRUE`,
        [hashToken(token)],
      );
      if (result.rows.length !== 1 || !STAFF_ROLES.has(result.rows[0].role)) {
        res.setHeader("Set-Cookie", cookieOptions(secureCookies));
        if (result.rows.length === 1) {
          await pool.query(
            `UPDATE public.staff_sessions
             SET revoked_at = CURRENT_TIMESTAMP
             WHERE token_hash = $1 AND revoked_at IS NULL`,
            [hashToken(token)],
          );
        }
        return res.status(401).json({ status: "error", message: "Session expired or revoked." });
      }
      req.staff = getStaffFromRow(result.rows[0]);
      req.sessionToken = token;
      return next();
    } catch (error) {
      console.error("Staff session lookup failed:", error.message);
      return res.status(500).json({ status: "error", message: "Unable to verify staff session." });
    }
  }

  function requireRoles(...roles) {
    return [
      loadSession,
      (req, res, next) => {
        if (!roles.includes(req.staff.role)) {
          return res.status(403).json({ status: "error", message: "Insufficient permissions." });
        }
        return next();
      },
    ];
  }

  function requireCsrf(req, res, next) {
    const expected = makeCsrfToken(req.sessionToken);
    if (!constantTimeEqual(req.get("X-CSRF-Token"), expected)) {
      return res.status(403).json({ status: "error", message: "CSRF token is missing or invalid." });
    }
    return next();
  }

  const loginLimiter = rateLimit({
    windowMs: 10 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { status: "error", message: "Too many login attempts. Please try again later." },
  });

  return {
    loginLimiter,
    loadSession,
    requireRoles,
    requireCsrf,
    requireTrustedOrigin,
    requireSecureTransport,
    registerRoutes(app) {
      app.post(
        "/api/auth/login",
        requireSecureTransport,
        (req, res, next) => {
          res.setHeader("Cache-Control", "no-store");
          return next();
        },
        requireTrustedOrigin,
        loginLimiter,
        async (req, res) => {
          const { username, password } = req.body || {};
          const normalizedUsername = typeof username === "string"
            ? username.trim().toLowerCase()
            : "";
          if (
            !USERNAME_PATTERN.test(normalizedUsername)
            || typeof password !== "string"
            || Buffer.byteLength(password, "utf8") === 0
            || Buffer.byteLength(password, "utf8") > 72
          ) {
            return res.status(400).json({
              status: "error",
              message: "Enter a valid username and password.",
            });
          }

          try {
            const result = await pool.query(
              `SELECT id, username, display_name, role, password_hash
               FROM public.staff_users
               WHERE lower(username) = $1
                 AND is_active = TRUE
                 AND role IN ('ADMIN', 'CASHIER', 'KITCHEN')`,
              [normalizedUsername],
            );
            const user = result.rows[0];
            const hash = user?.password_hash || await dummyPasswordHash;
            const passwordMatches = await bcrypt.compare(password, hash);
            if (!user || !passwordMatches) {
              return res.status(401).json({
                status: "error",
                message: "Invalid username or password.",
              });
            }

            const sessionToken = crypto.randomBytes(32).toString("base64url");
            const session = await pool.query(
              `INSERT INTO public.staff_sessions (token_hash, staff_user_id, expires_at)
               VALUES ($1, $2, CURRENT_TIMESTAMP + ($3 * INTERVAL '1 hour'))
               RETURNING expires_at`,
              [hashToken(sessionToken), user.id, SESSION_DURATION_HOURS],
            );
            setSessionCookie(res, sessionToken, secureCookies);
            return res.json({
              status: "success",
              staff: getStaffFromRow(user),
              csrfToken: makeCsrfToken(sessionToken),
              expiresAt: session.rows[0].expires_at,
            });
          } catch (error) {
            console.error("Staff login failed:", error);
            return res.status(500).json({
              status: "error",
              message: "Unable to sign in. Please try again.",
            });
          }
        },
      );

      app.get("/api/auth/me", loadSession, (req, res) => {
        res.json({
          status: "success",
          staff: req.staff,
          csrfToken: makeCsrfToken(req.sessionToken),
        });
      });

      app.post(
        "/api/auth/logout",
        loadSession,
        requireCsrf,
        async (req, res) => {
          try {
            await pool.query(
              `UPDATE public.staff_sessions
               SET revoked_at = CURRENT_TIMESTAMP
               WHERE token_hash = $1 AND revoked_at IS NULL`,
              [hashToken(req.sessionToken)],
            );
            res.setHeader("Set-Cookie", cookieOptions(secureCookies));
            return res.json({ status: "success" });
          } catch (error) {
            console.error("Staff logout failed:", error.message);
            return res.status(500).json({
              status: "error",
              message: "Unable to sign out. Please try again.",
            });
          }
        },
      );

      app.get("/api/admin/staff", ...requireRoles("ADMIN"), async (req, res) => {
        try {
          const result = await pool.query(
            `SELECT id, username, display_name, role, is_active, created_at
             FROM public.staff_users
             ORDER BY id ASC`,
          );
          return res.json({ status: "success", staff: result.rows });
        } catch (error) {
          console.error("Staff directory lookup failed:", error.message);
          return res.status(500).json({
            status: "error",
            message: "Unable to retrieve staff accounts.",
          });
        }
      });

      app.post(
        "/api/admin/staff",
        requireTrustedOrigin,
        ...requireRoles("ADMIN"),
        requireCsrf,
        async (req, res) => {
          const { username, password, display_name: displayName, role } = req.body || {};
          const normalizedUsername = typeof username === "string"
            ? username.trim().toLowerCase()
            : "";
          const normalizedName = typeof displayName === "string" ? displayName.trim() : "";
          if (
            !USERNAME_PATTERN.test(normalizedUsername)
            || typeof password !== "string"
            || Buffer.byteLength(password, "utf8") < 12
            || Buffer.byteLength(password, "utf8") > 72
            || normalizedName.length < 1
            || normalizedName.length > 100
            || !MANAGED_STAFF_ROLES.has(role)
          ) {
            return res.status(400).json({
              status: "error",
              message: "Provide a valid username, a 12–72 byte password, display name, and staff role.",
            });
          }
          try {
            const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
            const result = await pool.query(
              `INSERT INTO public.staff_users (username, display_name, password_hash, role)
               VALUES ($1, $2, $3, $4)
               RETURNING id, username, display_name, role, is_active, created_at`,
              [normalizedUsername, normalizedName, passwordHash, role],
            );
            return res.status(201).json({ status: "success", staff: result.rows[0] });
          } catch (error) {
            if (error.code === "23505") {
              return res.status(409).json({
                status: "error",
                message: "A staff account with that username already exists.",
              });
            }
            console.error("Staff account creation failed:", error.message);
            return res.status(500).json({
              status: "error",
              message: "Unable to create staff account.",
            });
          }
        },
      );

      app.patch(
        "/api/admin/staff/:staffId",
        requireTrustedOrigin,
        ...requireRoles("ADMIN"),
        requireCsrf,
        async (req, res) => {
          const staffId = Number(req.params.staffId);
          const { role, is_active: isActive, display_name: displayName } = req.body || {};
          if (!Number.isSafeInteger(staffId) || staffId <= 0) {
            return res.status(400).json({ status: "error", message: "Invalid staff account ID." });
          }
          if (
            (role !== undefined && !MANAGED_STAFF_ROLES.has(role))
            || (isActive !== undefined && typeof isActive !== "boolean")
            || (displayName !== undefined
              && (typeof displayName !== "string" || !displayName.trim() || displayName.trim().length > 100))
            || (role === undefined && isActive === undefined && displayName === undefined)
          ) {
            return res.status(400).json({ status: "error", message: "No valid staff account changes were provided." });
          }

          let client;
          let transactionStarted = false;
          try {
            client = await pool.connect();
            await client.query("BEGIN");
            transactionStarted = true;
            await client.query(
              `SELECT id FROM public.staff_users
               WHERE role = 'ADMIN' AND is_active = TRUE
               FOR UPDATE`,
            );
            const targetResult = await client.query(
              `SELECT id, role, is_active, display_name
               FROM public.staff_users
               WHERE id = $1
               FOR UPDATE`,
              [staffId],
            );
            const target = targetResult.rows[0];
            if (!target) {
              await client.query("ROLLBACK");
              transactionStarted = false;
              return res.status(404).json({ status: "error", message: "Staff account not found." });
            }
            const nextRole = role === undefined ? target.role : role;
            const nextActive = isActive === undefined ? target.is_active : isActive;
            if (
              req.staff.id === staffId
              && (nextRole !== target.role || (target.is_active && !nextActive))
            ) {
              await client.query("ROLLBACK");
              transactionStarted = false;
              return res.status(409).json({
                status: "error",
                message: "You cannot change your own role or deactivate your own account.",
              });
            }
            if (target.role === "ADMIN" && target.is_active && (nextRole !== "ADMIN" || !nextActive)) {
              const adminsResult = await client.query(
                `SELECT COUNT(*)::INTEGER AS count
                 FROM public.staff_users
                 WHERE role = 'ADMIN' AND is_active = TRUE`,
              );
              if (adminsResult.rows[0].count <= 1) {
                await client.query("ROLLBACK");
                transactionStarted = false;
                return res.status(409).json({
                  status: "error",
                  message: "The last active admin account cannot be demoted or deactivated.",
                });
              }
            }
            const updated = await client.query(
              `UPDATE public.staff_users
               SET role = $2, is_active = $3, display_name = $4, updated_at = CURRENT_TIMESTAMP
               WHERE id = $1
               RETURNING id, username, display_name, role, is_active, created_at`,
              [
                staffId,
                nextRole,
                nextActive,
                displayName === undefined ? target.display_name : displayName.trim(),
              ],
            );
            if (target.is_active && !nextActive) {
              await client.query(
                `UPDATE public.staff_sessions
                 SET revoked_at = CURRENT_TIMESTAMP
                 WHERE staff_user_id = $1 AND revoked_at IS NULL`,
                [staffId],
              );
            }
            await client.query("COMMIT");
            transactionStarted = false;
            return res.json({ status: "success", staff: updated.rows[0] });
          } catch (error) {
            if (transactionStarted && client) {
              try {
                await client.query("ROLLBACK");
              } catch (rollbackError) {
                console.error("Staff update rollback failed:", rollbackError.message);
              }
            }
            console.error("Staff account update failed:", error.message);
            return res.status(500).json({
              status: "error",
              message: "Unable to update staff account.",
            });
          } finally {
            if (client) client.release();
          }
        },
      );
    },
  };
}

module.exports = {
  createAuth,
  isValidOrigin,
  hashToken,
  makeCsrfToken,
};
