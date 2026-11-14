import { Controller, Get, Inject, Logger, Query } from "@nestjs/common";
import { type PriceResult } from "@roadhelp/shared";
import { Public } from "../auth/auth.guard.js";
import { parseTariffQuoteQuery } from "./tariff.schemas.js";
import { TARIFF_SERVICE } from "./tokens.js";
import type { TariffService } from "./tariff.service.js";

/**
 * The tariff quote endpoint.
 *
 * The price is computed from the inputs only. A quote is never a commitment: the authoritative price
 * is frozen into an immutable snapshot when the customer confirms (docs/API-DESIGN.md §3, Phase 3).
 *
 * The response is the flat `PriceResult` from `packages/shared`, which is what `openapi.yaml` documents
 * and what `packages/api-client` consumes — so a client reads `total.amountMinor` directly.
 *
 * The boundary is `parseTariffQuoteQuery` (`.strict()`), which is what REJECTS a query parameter the
 * schema does not name — so a client cannot smuggle a `price` or a `localHour` into a quote
 * (docs/SECURITY.md §3-T, ADR-0010). The earlier `TariffQuoteDto` and the `rejectTamperedPrice`
 * helper both lived here; neither was reachable from any route, and a boundary that validates is
 * worth more than a second contract that only the tests read (AGENTS.md §2.2).
 */
@Controller("tariffs")
export class TariffController {
  private readonly logger = new Logger(TariffController.name);

  /**
   * The token is explicit for the same reason as every other constructor here: the dev server runs
   * through esbuild, which emits no `design:paramtypes`, so a class-typed parameter would arrive as
   * `undefined` and the route would fail with "Cannot read properties of undefined".
   */
  constructor(@Inject(TARIFF_SERVICE) private readonly tariffs: TariffService) {}

  /**
   * `@Public()` on purpose: a quote is what a driver reads BEFORE they have an account — it is the
   * first thing the product shows them, and the smoke suite has asserted it is reachable without a
   * token since Phase 1 (docs/API-DESIGN.md §3). The price it returns is never authoritative: the
   * committed price is the server-side snapshot at confirmation.
   */
  @Public()
  @Get("quote")
  async quote(@Query() query: unknown): Promise<PriceResult> {
    // Parsed here, not by a parameter-level ValidationPipe: a pipe on `@Query()` does not reject
    // unknown fields on a GET query, so `localHour` and `price` would have been accepted and ignored.
    // A price-determining input being *ignored* is not the same as being rejected — a client that
    // sends `price` must be told the request was malformed, not silently repriced (ADR-0010).
    const parsed = parseTariffQuoteQuery(query);

    const quote = await this.tariffs.compute({
      distanceMeters: parsed.distanceMeters,
      vehicleClass: parsed.vehicleClass,
    });

    this.logger.debug(
      `quoted ${String(parsed.distanceMeters)} m ${parsed.vehicleClass} -> ` +
        `${String(quote.result.total.amountMinor)} ${quote.result.total.currency}`,
    );
    return quote.result;
  }
}
