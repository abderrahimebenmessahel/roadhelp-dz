import { describe, expect, it } from "vitest";
import {
  ALGERIA_WILAYAS,
  DEFAULT_LAUNCH_REGION,
  describeRegion,
  regionBoundingBox,
  regionBoundingBoxWithProvenance,
  regionWilayas,
  simulationArea,
  wilayaCodeFromIso,
  type LaunchRegion,
} from "./region.js";

describe("ALGERIA_WILAYAS", () => {
  it("lists all 58 wilayas, because the schema and the region list are country-wide", () => {
    expect(Object.keys(ALGERIA_WILAYAS)).toHaveLength(58);
  });

  it("keys every wilaya by its official two-digit code", () => {
    for (const [code, wilaya] of Object.entries(ALGERIA_WILAYAS)) {
      expect(code).toMatch(/^\d{2}$/);
      expect(wilaya.code).toBe(code);
      expect(wilaya.nameAr.length).toBeGreaterThan(1);
      expect(wilaya.nameFr.length).toBeGreaterThan(1);
    }
  });
});

describe("DEFAULT_LAUNCH_REGION", () => {
  it("is the owner's pilot region, as configuration rather than a hard-coded seed", () => {
    expect(DEFAULT_LAUNCH_REGION.id).toBe("setif-bba-a1");
    expect(DEFAULT_LAUNCH_REGION.wilayas).toEqual(["19", "34"]);
    expect(DEFAULT_LAUNCH_REGION.marginKm).toBeGreaterThan(0);
  });

  it("names the A1 corridor, which is what the region is for", () => {
    expect(DEFAULT_LAUNCH_REGION.corridors.map((c) => c.id)).toContain("a1");
  });
});

describe("regionWilayas", () => {
  it("expands the region to full wilaya records", () => {
    const wilayas = regionWilayas(DEFAULT_LAUNCH_REGION);
    expect(wilayas.map((w) => w.code)).toEqual(["19", "34"]);
    expect(wilayas[0]?.nameFr).toBe("Sétif");
    expect(wilayas[1]?.nameFr).toBe("Bordj Bou Arreridj");
  });

  it("fails loudly on a region that references a wilaya that does not exist", () => {
    expect(() => regionWilayas({ ...DEFAULT_LAUNCH_REGION, wilayas: ["99"] })).toThrow(/99/);
  });
});

describe("regionBoundingBox", () => {
  it("contains both wilaya centres plus the margin", () => {
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    for (const code of DEFAULT_LAUNCH_REGION.wilayas) {
      const centre = ALGERIA_WILAYAS[code]?.center;
      expect(centre).toBeDefined();
      if (centre === undefined) continue;
      expect(box.minLat).toBeLessThan(centre.lat);
      expect(box.maxLat).toBeGreaterThan(centre.lat);
      expect(box.minLng).toBeLessThan(centre.lng);
      expect(box.maxLng).toBeGreaterThan(centre.lng);
    }
  });

  it("widens as the margin widens", () => {
    const small = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    const large = regionBoundingBox({ ...DEFAULT_LAUNCH_REGION, marginKm: 100 });
    expect(large.maxLat - large.minLat).toBeGreaterThan(small.maxLat - small.minLat);
  });

  it("applies the margin exactly once, not once per source", () => {
    // The defect this closes: the centre fallback subtracted its own margin and the return subtracted
    // it again, so a 25 km margin produced a 50 km box. Nothing asserted the margin until this test.
    const marginKm = 25;
    const centresOnly: LaunchRegion = omitAreas(DEFAULT_LAUNCH_REGION, marginKm);
    const box = regionBoundingBox(centresOnly);
    const spread = box.maxLat - box.minLat;
    // Two centres 0.12° apart, plus 2 × 0.2245° of margin — and not a degree more.
    expect(spread).toBeCloseTo(0.12 + (2 * marginKm) / 111.32, 3);
  });

  it("is built from the real wilaya boundaries, not from their centres", () => {
    // A30, closed: the box used to be two discs around two cities while calling itself both wilayas.
    // The regression is the corner of a real boundary — a point no centre-based box can contain.
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    const setif = DEFAULT_LAUNCH_REGION.areas?.find((area) => area.code === "DZ-19");
    const bba = DEFAULT_LAUNCH_REGION.areas?.find((area) => area.code === "DZ-34");
    expect(setif).toBeDefined();
    expect(bba).toBeDefined();
    if (setif === undefined || bba === undefined) return;

    // Sétif's eastern edge is 6.03°E; the centre-based box stopped at 5.69°E, which excluded most of
    // the wilaya it claimed to cover.
    expect(box.maxLng).toBeGreaterThan(setif.maxLng);
    expect(box.minLng).toBeLessThan(bba.minLng);
    expect(box.minLat).toBeLessThan(setif.minLat);
    expect(box.maxLat).toBeGreaterThan(bba.maxLat);
    expect(box.maxLng - box.minLng).toBeGreaterThan(2.0);
  });

  it("reports its provenance, so a caller can tell real geometry from an approximation", () => {
    const withGeometry = regionBoundingBoxWithProvenance(DEFAULT_LAUNCH_REGION);
    expect(withGeometry.derived).toBe(true);
    expect(withGeometry.areas).toEqual(["DZ-19", "DZ-34"]);

    // A region whose geometry has not been derived falls back to the centres — and SAYS so.
    const withoutGeometry = regionBoundingBoxWithProvenance(omitAreas(DEFAULT_LAUNCH_REGION));
    expect(withoutGeometry.derived).toBe(false);
    expect(withoutGeometry.areas).toEqual(["19", "34"]);
    // The fallback is smaller: that difference is the bug that was fixed.
    const derivedWidth = withGeometry.box.maxLng - withGeometry.box.minLng;
    const fallbackWidth = withoutGeometry.box.maxLng - withoutGeometry.box.minLng;
    expect(fallbackWidth).toBeLessThan(derivedWidth);
  });

  it("ignores an area whose code is not a wilaya this region covers", () => {
    // A configuration that mixes in another wilaya's geometry must not widen this region's box.
    const region: LaunchRegion = {
      ...DEFAULT_LAUNCH_REGION,
      areas: [
        ...(DEFAULT_LAUNCH_REGION.areas ?? []),
        {
          code: "DZ-16",
          minLng: 2.5,
          minLat: 36.5,
          maxLng: 3.5,
          maxLat: 36.9,
          source: "Alger, which is not in this launch region",
        },
      ],
    };
    expect(regionBoundingBox(region).minLng).toBe(regionBoundingBox(DEFAULT_LAUNCH_REGION).minLng);
    expect(regionBoundingBoxWithProvenance(region).areas).toEqual(["DZ-19", "DZ-34"]);
  });

  it("includes the corridor's derived extent when it reaches past the wilayas", () => {
    // The A1 segment runs a little north of Sétif's boundary; without the corridor's box the region
    // would stop at the wilaya edge and a breakdown on that stretch would be outside it.
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    const corridor = DEFAULT_LAUNCH_REGION.corridors[0]?.bounds;
    expect(corridor).toBeDefined();
    if (corridor === undefined) return;
    expect(box.maxLat).toBeGreaterThan(corridor.maxLat);
    expect(box.maxLng).toBeGreaterThan(corridor.maxLng);
  });

  it("falls back to the centres when no carried area has geometry for this region", () => {
    const region: LaunchRegion = {
      ...DEFAULT_LAUNCH_REGION,
      areas: [{ code: "DZ-16", minLng: 0, minLat: 0, maxLng: 1, maxLat: 1, source: "unrelated" }],
    };
    const box = regionBoundingBox(region);
    expect(box.minLat).toBeLessThan(36.19);
    expect(box.maxLat).toBeGreaterThan(36.19);
    expect(box.minLng).toBeGreaterThan(1);
    expect(regionBoundingBoxWithProvenance(region).derived).toBe(false);
  });

  it("tolerates a corridor whose geometry has not been derived", () => {
    // The A1's extent is derivation output; a region configured before that derivation ran carries
    // the corridor as documentation only, and the box must come from the wilayas alone.
    const region: LaunchRegion = {
      ...DEFAULT_LAUNCH_REGION,
      corridors: DEFAULT_LAUNCH_REGION.corridors.map((corridor) => ({
        id: corridor.id,
        nameAr: corridor.nameAr,
        nameFr: corridor.nameFr,
      })),
    };
    const withCorridor = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    const withoutCorridor = regionBoundingBox(region);
    expect(withoutCorridor.maxLat).toBeLessThan(withCorridor.maxLat);
    // And the wilayas' own extent is still there.
    expect(withoutCorridor.minLng).toBeLessThan(4.7);
  });

  it("rounds to six decimals so the box is reproducible in a script invocation", () => {
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    for (const value of [box.minLat, box.minLng, box.maxLat, box.maxLng]) {
      expect(value).toBe(Math.round(value * 1e6) / 1e6);
    }
  });
});

/**
 * A copy of the region with its derived geometry removed.
 *
 * `areas` is optional and `exactOptionalPropertyTypes` forbids assigning `undefined` to an optional
 * property, so the way to express "no geometry" is to omit the key — which is exactly what this
 * helper does, and what a deployment configuring a region before the derivation ran looks like.
 */
function omitAreas(region: LaunchRegion, marginKm = region.marginKm): LaunchRegion {
  const { areas: _areas, ...withoutAreas } = region;
  return { ...withoutAreas, marginKm };
}

describe("wilayaCodeFromIso", () => {
  it("converts an ISO3166-2 code to the wilaya code", () => {
    expect(wilayaCodeFromIso("DZ-19")).toBe("19");
    expect(wilayaCodeFromIso("DZ-34")).toBe("34");
  });

  it("passes through a code it does not recognise, so a caller can tell", () => {
    // An unrecognised code must not be silently coerced into one: the region's own validation is what
    // names a bad wilaya, and this helper only converts.
    expect(wilayaCodeFromIso("19")).toBe("19");
    expect(wilayaCodeFromIso("DZ-99")).toBe("99");
    expect(wilayaCodeFromIso("")).toBe("");
  });
});

describe("simulationArea", () => {
  it("exposes the shape planSimulation consumes, rounded and named", () => {
    const area = simulationArea(DEFAULT_LAUNCH_REGION);
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    expect(area).toEqual({ ...box, name: expect.stringContaining("setif-bba-a1") });
  });
});

describe("describeRegion", () => {
  it("summarises the region for a human, including the margin", () => {
    const text = describeRegion(DEFAULT_LAUNCH_REGION);
    expect(text).toContain("Sétif");
    expect(text).toContain("Bordj Bou Arreridj");
    expect(text).toContain("+25 km");
  });
});
