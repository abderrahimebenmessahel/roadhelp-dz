/**
 * Identity: users, OTP codes, and refresh tokens.
 *
 * The design (ADR-0007):
 *  - the phone number IS the identity, stored normalised to E.164 by `@roadhelp/shared`;
 *  - OTP codes are stored HASHED, never plaintext — a database leak must not yield usable codes;
 *  - refresh tokens are opaque, stored hashed, and rotate on every use, so a stolen token is only
 *    usable until the real client next refreshes.
 *
 * Every one of those choices is an information-disclosure control, which is why the columns are
 * hashes rather than values.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  // Enum: one list, referenced by CI so the TypeScript union and the database can never diverge.
  pgm.createType("user_role", ["CUSTOMER", "PROVIDER", "ADMIN", "PARTNER", "SUPER_ADMIN"]);
  pgm.createType("user_status", ["ACTIVE", "SUSPENDED", "DELETED"]);
  pgm.createType("otp_channel", ["SMS", "EMAIL"]);
  pgm.createType("otp_purpose", ["LOGIN", "SIGNUP", "VERIFY"]);

  pgm.createTable("users", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    phone_e164: { type: "text", notNull: true, unique: true },
    role: { type: "user_role", notNull: true, default: "CUSTOMER" },
    status: { type: "user_status", notNull: true, default: "ACTIVE" },
    display_name: { type: "text" },
    locale: { type: "text", notNull: true, default: "ar" },
    // Law 18-07: no account activity is permitted without a recorded consent (docs/SECURITY.md §4).
    consent_given_at: { type: "timestamptz" },
    consent_version: { type: "text" },
    deletion_requested_at: { type: "timestamptz" },
    deleted_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.sql(
    "COMMENT ON COLUMN users.phone_e164 IS 'E.164 normalised by @roadhelp/shared; the identity.'",
  );

  pgm.createIndex("users", ["phone_e164"], { unique: true });
  // A deleted user is never a candidate for anything; this is the index every lookup uses.
  pgm.createIndex("users", ["status", "role"], { where: "status = 'ACTIVE'" });

  pgm.createTable("auth_otps", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    phone_e164: { type: "text", notNull: true },
    // The code itself is never stored: this is a SHA-256 of it, plus a server-side salt held in env.
    code_hash: { type: "text", notNull: true },
    channel: { type: "otp_channel", notNull: true },
    purpose: { type: "otp_purpose", notNull: true, default: "LOGIN" },
    attempts: { type: "integer", notNull: true, default: 0 },
    expires_at: { type: "timestamptz", notNull: true },
    consumed_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("auth_otps", ["phone_e164", "created_at"]);
  pgm.createIndex("auth_otps", ["expires_at"], { where: "consumed_at IS NULL" });

  pgm.createTable("refresh_tokens", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    user_id: { type: "uuid", notNull: true, references: "users", onDelete: "CASCADE" },
    token_hash: { type: "text", notNull: true, unique: true },
    // A family groups every token a single login has produced. Revoking a family is how reuse
    // detection works (ADR-0007): a replayed token kills the whole login session.
    family_id: { type: "uuid", notNull: true },
    replaces_id: { type: "uuid", references: "refresh_tokens", onDelete: "SET NULL" },
    revoked_at: { type: "timestamptz" },
    expires_at: { type: "timestamptz", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("refresh_tokens", ["user_id", "family_id"]);
  pgm.createIndex("refresh_tokens", ["family_id"], { where: "revoked_at IS NULL" });
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.dropTable("refresh_tokens");
  pgm.dropTable("auth_otps");
  pgm.dropTable("users");
  pgm.dropType("otp_purpose");
  pgm.dropType("otp_channel");
  pgm.dropType("user_status");
  pgm.dropType("user_role");
};
