import { Controller, Get, Logger, Query, ValidationPipe } from "@nestjs/common";
import { IsIn, IsInt, IsOptional, Max, Min } from "class-validator";
import {
  computePrice,
  DomainError,
  type Money,
  type PriceResult,
  type VehicleClass,
} from "@roadhelp/shared";
import { TariffService } from "./tariff.service.js";

/**
 * The query contract for a quote.
 *
 * `class-validator` is what makes the whitelist real: a field that is not declared here is *rejected*
 * (docs/SECURITY.md §3, Tampering / mass assignment), not stripped. A client that cannot smuggle a
 * `price` into the request cannot change the price it is quoted (ADR-0010).
 */

/** The query contract for a quote. Exported so the contract can be tested on its own. */
export class TariffQuoteDto {
  /** Routing distance in metres (OSRM). Straight-line distance is only the degraded fallback. */
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  distanceMeters!: number;

  @IsIn(["MOTORBIKE", "CITADINE", "BERLINE", "SUV_4X4", "UTILITAIRE", "POIDS_LOURD"])
  vehicleClass!: VehicleClass;

  /** Local Algerian hour (0-23) for the night surcharge window; null neutralises the surcharge. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  localHour?: number | null;
}

/** A client-supplied price is a protocol error, not a request. */
interface TamperedPriceBody {
  price?: number;
}

interface QuoteResponse {
  readonly result: PriceResult;
  readonly total: Money;
}

/**
 * The tariff quote endpoint.
 *
 * The price is computed from the inputs only. A quote is never a commitment: the authoritative price
 * is frozen into an immutable snapshot when the customer confirms (docs/API-DESIGN.md §3, Phase 3).
 */
@Controller("tariffs")
export class TariffController {
  private readonly logger = new Logger(TariffController.name);

  constructor(private readonly tariffs: TariffService) {}

  @Get("quote")
  quote(
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: TariffQuoteDto,
  ): QuoteResponse {
    const quote = this.tariffs.compute({
      distanceMeters: Number(query.distanceMeters),
      vehicleClass: query.vehicleClass,
      localHour: query.localHour ?? null,
    });

    this.logger.debug(
      `quoted ${String(query.distanceMeters)} m ${query.vehicleClass} -> ` +
        `${String(quote.total.amountMinor)} ${quote.total.currency}`,
    );
    return quote;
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

export { computePrice };
