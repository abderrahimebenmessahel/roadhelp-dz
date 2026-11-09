import { describe, expect, it } from "vitest";
import {
  ALGERIA_WILAYAS,
  DEFAULT_LAUNCH_REGION,
  describeRegion,
  regionBoundingBox,
  regionWilayas,
  simulationArea,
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

  it("rounds to six decimals so the box is reproducible in a script invocation", () => {
    const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
    for (const value of [box.minLat, box.minLng, box.maxLat, box.maxLng]) {
      expect(value).toBe(Math.round(value * 1e6) / 1e6);
    }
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
