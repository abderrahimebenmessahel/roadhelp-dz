/**
 * Realtime wiring.
 *
 * The gateway is provided here with the two things it needs — the room authorization context backed
 * by the shared pool, and the position throttle that the HTTP ingest path shares — and it is
 * registered in `app.module.ts` so a socket.io endpoint actually exists. Without this module the
 * gateway was a class nothing constructed, which is the "reads as done but is inert" failure the
 * review found (found by review, Phase 2).
 */

import { Module } from "@nestjs/common";
import pg from "pg";
import { PG_POOL } from "../app.tokens.js";
import { AuthModule } from "../auth/auth.module.js";
import { AUTH_STORE } from "../auth/auth.tokens.js";
import type { AuthStore } from "../auth/auth.store.js";
import { TokenService } from "../auth/token.service.js";
import { RealtimeGateway } from "./realtime.gateway.js";
import { PositionIngest } from "./position.ingest.js";
import { JwtSocketAuthenticator, SocketAuthorizationContext } from "./socket-auth.js";

@Module({
  // AuthModule is imported for the two services the handshake verifier needs — TokenService (the
  // same JWT verification the REST guard performs) and AUTH_STORE (the account lookup that decides
  // whether a token's subject may still act). Without the import Nest cannot resolve them, and the
  // gateway boots with no verifier: an unauthenticated socket would then be indistinguishable from a
  // verified one, which is the exact failure this module exists to prevent.
  imports: [AuthModule],
  providers: [
    PositionIngest,
    {
      provide: SocketAuthorizationContext,
      inject: [PG_POOL],
      useFactory: (pool: pg.Pool): SocketAuthorizationContext =>
        new SocketAuthorizationContext(pool),
    },
    {
      provide: JwtSocketAuthenticator,
      inject: [TokenService, AUTH_STORE],
      useFactory: (tokens: TokenService, store: AuthStore): JwtSocketAuthenticator =>
        new JwtSocketAuthenticator(tokens, store),
    },
    {
      provide: RealtimeGateway,
      inject: [SocketAuthorizationContext, JwtSocketAuthenticator, PositionIngest],
      useFactory: (
        authz: SocketAuthorizationContext,
        authenticator: JwtSocketAuthenticator,
        positions: PositionIngest,
      ): RealtimeGateway => new RealtimeGateway(authz, authenticator, positions),
    },
  ],
  // Exported so the request routes can broadcast status changes and positions through it.
  exports: [RealtimeGateway, PositionIngest],
})
export class RealtimeModule {}
