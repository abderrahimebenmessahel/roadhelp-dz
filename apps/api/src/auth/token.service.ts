/**
 * Access-token minting and verification (ADR-0007).
 *
 * The access token is a short-lived JWT, signed with HS256 over the env-only secret. Everything
 * time-based about it comes from `jose`'s own clock, which is correct for a credential: the state
 * that must be testable (OTP expiry, refresh-token rotation timestamps) uses the injected `Clock`
 * in `auth.service.ts` and is stored, so a fake clock can drive it. A JWT's `exp` claim is checked
 * by the verifier, not by this application's logic, so it needs no injection point.
 *
 * Why HS256 and not RS256: the API is the only verifier (there is no separate resource server that
 * must verify without being able to sign), so a symmetric key with a `tokenVersion` counter is the
 * boring answer, and rotating it is one environment change (docs/SECURITY.md §3-E).
 */

import { Inject, Injectable } from "@nestjs/common";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { LOCALES } from "@roadhelp/shared";
import type { Locale, UserRole } from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import { UnauthenticatedError } from "./auth.errors.js";
import { parseUserRole } from "./auth.store.js";

/** The claims this application puts in — and requires back from — an access token. */
export interface AccessTokenClaims {
  /** The user id (`users.id`). */
  readonly sub: string;
  readonly role: UserRole;
  readonly locale: Locale;
  /** The deployment-wide token version the token was minted under. */
  readonly tv: number;
}

export interface SignedAccessToken {
  readonly token: string;
  /** Lifetime in seconds, straight from the environment. */
  readonly expiresIn: number;
}

@Injectable()
export class TokenService {
  private readonly key: Uint8Array;

  // The typed configuration is a global provider (app.module.ts exports it as "ENV"). Injecting the
  // token rather than parsing process.env here keeps one schema as the configuration surface.
  constructor(@Inject("ENV") private readonly env: Env) {
    // Encoded once at boot: the secret is env-only (ADR-0007, docs/SECURITY.md §3-E) and has no
    // default in the schema, so a deployment without one fails to start instead of signing weakly.
    this.key = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  }

  async signAccessToken(claims: {
    sub: string;
    role: UserRole;
    locale: Locale;
  }): Promise<SignedAccessToken> {
    const expiresIn = this.env.ACCESS_TOKEN_TTL_SECONDS;
    const issuedAt = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      role: claims.role,
      locale: claims.locale,
      // `tv` is what makes a leaked signing key survivable: bumping TOKEN_VERSION in the
      // environment invalidates every issued token at once (docs/SECURITY.md §3-E).
      tv: this.env.TOKEN_VERSION,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(this.env.JWT_ISSUER)
      .setAudience(this.env.JWT_AUDIENCE)
      .setSubject(claims.sub)
      .setIssuedAt(issuedAt)
      // jose v6 reads a numeric `exp` as SECONDS SINCE THE EPOCH, not as a TTL — passing the raw
      // TTL would mint a token that expired in 1970. Adding it to the issue time is what makes
      // the claim mean ACCESS_TOKEN_TTL_SECONDS.
      .setExpirationTime(issuedAt + expiresIn)
      .sign(this.key);
    return { token, expiresIn };
  }

  /**
   * Verify a bearer token and read its claims.
   *
   * Fails closed on every problem — bad signature, wrong issuer or audience, expiry, a token
   * version that no longer matches, or a missing/unrecognised claim — with the same generic message
   * (AGENTS.md §2.8). A verifier that distinguishes "expired" from "forged" hands an attacker the
   * signal they need.
   */
  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, this.key, {
        algorithms: ["HS256"],
        issuer: this.env.JWT_ISSUER,
        audience: this.env.JWT_AUDIENCE,
      });
      payload = verified.payload;
    } catch {
      throw new UnauthenticatedError("The access token is invalid or has expired.");
    }

    // A token version from an older deployment is rejected here: this is the emergency rotation
    // lever, and it has to work even for a perfectly signed token.
    const version = payload["tv"];
    if (typeof version !== "number" || version !== this.env.TOKEN_VERSION) {
      throw new UnauthenticatedError("The access token was issued by a previous deployment.");
    }

    const subject = payload["sub"];
    if (typeof subject !== "string" || subject.length === 0) {
      throw new UnauthenticatedError("The access token is missing its subject.");
    }
    // parseUserRole fails closed on a role this application does not know.
    const role = parseUserRole(readString(payload["role"]));
    return { sub: subject, role, locale: parseLocaleClaim(payload["locale"]), tv: version };
  }
}

function readString(value: unknown): string {
  if (typeof value === "string" && value.length > 0) return value;
  throw new UnauthenticatedError("The access token is missing required claims.");
}

function parseLocaleClaim(value: unknown): Locale {
  const raw = readString(value);
  // An unknown locale is a display concern, so Arabic (the primary language) is the safe default.
  return LOCALES.includes(raw as (typeof LOCALES)[number]) ? (raw as Locale) : "ar";
}
