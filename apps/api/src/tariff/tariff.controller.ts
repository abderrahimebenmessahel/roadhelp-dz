import { Controller, Get, Inject, Logger, Query } from "@nestjs/common";
import { Transform } from "class-transformer";
import { IsIn, IsInt, Max, Min } from "class-validator";
import { DomainError, type PriceResult, type VehicleClass } from "@roadhelp/shared";
import { parseTariffQuoteQuery } from "./tariff.schemas.js";
import { TARIFF_SERVICE } from "./tokens.js";
import type { TariffService } from "./tariff.service.js";

/**
 * The query contract for a quote.
 *
 * `class-validator` is what makes the whitelist real: a field that is not declared here is *rejected*
 * (docs/SECURITY.md §3, Tampering / mass assignment), not stripped. A client that cannot smuggle a
 * `price` into the request cannot change the price it is quoted (ADR-0010).
 *
 * `@Transform` is not decoration: HTTP query parameters arrive as strings, so without it every valid
 * quote is rejected with "distanceMeters must be an integer number". Coercion happens at the boundary
 * and validation then checks the resulting number.
 */
export class TariffQuoteDto {
  /** Routing distance in metres (OSRM). Straight-line distance is only the degraded fallback. */
  @Transform(({ value }: { value: unknown }) => toNumber(value))
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  distanceMeters!: number;

  @IsIn(["MOTORBIKE", "CITADINE", "BERLINE", "SUV_4X4", "UTILITAIRE", "POIDS_LOURD"])
  vehicleClass!: VehicleClass;
}

/**
 * Parse a query value into a number, leaving anything unparseable as-is so `@IsInt` rejects it with
 * its own message rather than a coercion error. `Number("abc")` is NaN, which fails `isInt` cleanly.
 */
function toNumber(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
}

/** A client-supplied price is a protocol error, not a request. */
interface TamperedPriceBody {
  price?: number;
}

/**
 * The tariff quote endpoint.
 *
 * The price is computed from the inputs only. A quote is never a commitment: the authoritative price
 * is frozen into an immutable snapshot when the customer confirms (docs/API-DESIGN.md §3, Phase 3).
 *
 * The response is the flat `PriceResult` from `packages/shared`, which is what `openapi.yaml` documents
 * and what `packages/api-client` consumes — so a client reads `total.amountMinor` directly.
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

  /**
   * Rejects any request that carries a price, wherever it is.
   *
   * Exported as a helper rather than deleted so the test can prove the rule, and so Phase 3's confirm
   * endpoint applies exactly the same check.
   */
  static rejectTamperedPrice(body: unknown): void {
    if (typeof body === "object" && body !== null && "price" in body) {
      const dto = body as TamperedPriceBody;
      if (dto.price !== undefined) {
        throw new DomainError(
          "invalid_input",
          "A request must not carry a price; prices are computed server-side only (ADR-0010).",
        );
      }
    }
  }
}
