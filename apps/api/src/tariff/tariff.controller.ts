import { Controller, Get, Logger, Query, ValidationPipe } from "@nestjs/common";
import { Transform } from "class-transformer";
import { IsIn, IsInt, Max, Min } from "class-validator";
import { DomainError, type PriceResult, type VehicleClass } from "@roadhelp/shared";
import { TariffService } from "./tariff.service.js";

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

  constructor(private readonly tariffs: TariffService) {}

  @Get("quote")
  async quote(
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: TariffQuoteDto,
  ): Promise<PriceResult> {
    // Note what is NOT in the query: the local hour. It used to be, and the code review found the
    // consequence — a client that omits it at 02:00 is quoted 20% below the tariff's price, and that
    // number is frozen into the immutable snapshot at confirmation (ADR-0010). The hour is now
    // derived server-side from the injected clock, so a price-determining input cannot be supplied.
    const quote = await this.tariffs.compute({
      distanceMeters: Number(query.distanceMeters),
      vehicleClass: query.vehicleClass,
    });

    this.logger.debug(
      `quoted ${String(query.distanceMeters)} m ${query.vehicleClass} -> ` +
        `${String(quote.total.amountMinor)} ${quote.total.currency}`,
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
