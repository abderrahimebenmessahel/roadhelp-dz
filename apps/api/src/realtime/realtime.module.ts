/**
 * Realtime wiring.
 *
 * The gateway is a CLASS provider here, on purpose, and that is the whole reason this file looks
 * the way it does: Nest binds a gate's lifecycle (`afterInit`, `handleConnection`, the socket.io
 * server itself) only for providers it recognises as decorated with `@WebSocketGateway()`. This
 * module used to build the gateway with a `useFactory`, which produced a perfectly usable object
 * for injecting — the request routes broadcast through it to this day — while leaving Nest's
 * WebSocketsController nothing to attach. The symptom: `/socket.io/` was a 404 from Express, no
 * socket ever connected, and every driver's tracking screen said "no network" forever.
 *
 * Everything else here is what its handshake verifier needs: the room authorization context backed
 * by the shared pool, and the position throttle that the HTTP ingest path shares.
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
    RealtimeGateway,
  ],
  // Exported so the request routes can broadcast status changes and positions through it.
  exports: [RealtimeGateway, PositionIngest],
})
export class RealtimeModule {}
