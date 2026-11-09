/**
 * Launch region configuration.
 *
 * The owner chose Sétif and Bordj Bou Arreridj wilayas plus the A1 segment between them, with a
 * safety margin (`docs/ASSUMPTIONS.md` A26). That choice must NOT be hard-coded in seed data, the
 * simulator, the map bounding box or the demo — the schema, the APIs and the architecture stay
 * country-wide, and only the *data* is bounded.
 *
 * So this module is the one place a region is defined, and everything else reads it:
 *   - `scripts/maps/*` uses `bbox()` to build the extract and the OSRM graph;
 *   - the simulator uses `simulationArea()`;
 *   - the seed script uses `wilayas()`.
 *
 * A region is plain data, so a pilot in another part of Algeria is a configuration change and the
 * deployment fails loudly if the configured region is missing from `ALGERIA_WILAYAS`.
 */

/** One of Algeria's 58 wilayas. The list is country-wide by design. */
export interface Wilaya {
  /** Official wilaya code, used as the stable identifier (not a display name). */
  readonly code: string;
  readonly nameAr: string;
  readonly nameFr: string;
  /** Approximate centre, for search seeding and demo data only — never for dispatch. */
  readonly center: { readonly lat: number; readonly lng: number };
}

/**
 * The 58 wilayas, with approximate centres.
 *
 * The centres are deliberately approximate: they are for search radius defaults, demo data and the
 * directory, and any consumer that needs real geometry must read it from the database.
 */
export const ALGERIA_WILAYAS: Readonly<Record<string, Wilaya>> = {
  "01": { code: "01", nameAr: "أدرار", nameFr: "Adrar", center: { lat: 27.87, lng: -0.29 } },
  "02": { code: "02", nameAr: "الشلف", nameFr: "Chlef", center: { lat: 36.17, lng: 1.33 } },
  "03": { code: "03", nameAr: "الأغواط", nameFr: "Laghouat", center: { lat: 33.8, lng: 2.86 } },
  "04": {
    code: "04",
    nameAr: "أم البواقي",
    nameFr: "Oum El Bouaghi",
    center: { lat: 35.87, lng: 7.11 },
  },
  "05": { code: "05", nameAr: "باتنة", nameFr: "Batna", center: { lat: 35.55, lng: 6.17 } },
  "06": { code: "06", nameAr: "بجاية", nameFr: "Béjaïa", center: { lat: 36.75, lng: 5.08 } },
  "07": { code: "07", nameAr: "بسكرة", nameFr: "Biskra", center: { lat: 34.85, lng: 5.73 } },
  "08": { code: "08", nameAr: "بشار", nameFr: "Béchar", center: { lat: 31.62, lng: -2.22 } },
  "09": { code: "09", nameAr: "البليدة", nameFr: "Blida", center: { lat: 36.47, lng: 2.83 } },
  "10": { code: "10", nameAr: "البويرة", nameFr: "Bouira", center: { lat: 36.37, lng: 3.9 } },
  "11": { code: "11", nameAr: "تمنراست", nameFr: "Tamanrasset", center: { lat: 22.79, lng: 5.53 } },
  "12": { code: "12", nameAr: "تبسة", nameFr: "Tébessa", center: { lat: 35.4, lng: 8.12 } },
  "13": { code: "13", nameAr: "تلمسان", nameFr: "Tlemcen", center: { lat: 34.88, lng: -1.32 } },
  "14": { code: "14", nameAr: "تيارت", nameFr: "Tiaret", center: { lat: 35.37, lng: 1.32 } },
  "15": { code: "15", nameAr: "تيزي وزو", nameFr: "Tizi Ouzou", center: { lat: 36.71, lng: 4.05 } },
  "16": { code: "16", nameAr: "الجزائر", nameFr: "Alger", center: { lat: 36.75, lng: 3.06 } },
  "17": { code: "17", nameAr: "الجلفة", nameFr: "Djelfa", center: { lat: 34.67, lng: 3.26 } },
  "18": { code: "18", nameAr: "جيجل", nameFr: "Jijel", center: { lat: 36.82, lng: 5.77 } },
  "19": { code: "19", nameAr: "سطيف", nameFr: "Sétif", center: { lat: 36.19, lng: 5.41 } },
  "20": { code: "20", nameAr: "سعيدة", nameFr: "Saïda", center: { lat: 34.83, lng: 0.15 } },
  "21": { code: "21", nameAr: "سكيكدة", nameFr: "Skikda", center: { lat: 36.88, lng: 6.91 } },
  "22": {
    code: "22",
    nameAr: "سيدي بلعباس",
    nameFr: "Sidi Bel Abbès",
    center: { lat: 35.19, lng: -0.63 },
  },
  "23": { code: "23", nameAr: "عنابة", nameFr: "Annaba", center: { lat: 36.9, lng: 7.77 } },
  "24": { code: "24", nameAr: "قالمة", nameFr: "Guelma", center: { lat: 36.46, lng: 7.43 } },
  "25": { code: "25", nameAr: "قسنطينة", nameFr: "Constantine", center: { lat: 36.36, lng: 6.61 } },
  "26": { code: "26", nameAr: "المدية", nameFr: "Médéa", center: { lat: 36.26, lng: 2.75 } },
  "27": { code: "27", nameAr: "مستغانم", nameFr: "Mostaganem", center: { lat: 35.93, lng: 0.09 } },
  "28": { code: "28", nameAr: "المسيلة", nameFr: "M'Sila", center: { lat: 35.7, lng: 4.54 } },
  "29": { code: "29", nameAr: "معسكر", nameFr: "Mascara", center: { lat: 35.4, lng: 0.14 } },
  "30": { code: "30", nameAr: "ورقلة", nameFr: "Ouargla", center: { lat: 31.95, lng: 5.33 } },
  "31": { code: "31", nameAr: "وهران", nameFr: "Oran", center: { lat: 35.7, lng: -0.63 } },
  "32": { code: "32", nameAr: "البيض", nameFr: "El Bayadh", center: { lat: 33.68, lng: 1.02 } },
  "33": { code: "33", nameAr: "إليزي", nameFr: "Illizi", center: { lat: 26.48, lng: 8.47 } },
  "34": {
    code: "34",
    nameAr: "برج بوعريريج",
    nameFr: "Bordj Bou Arreridj",
    center: { lat: 36.07, lng: 4.76 },
  },
  "35": { code: "35", nameAr: "بومرداس", nameFr: "Boumerdès", center: { lat: 36.76, lng: 3.48 } },
  "36": { code: "36", nameAr: "الطارف", nameFr: "El Tarf", center: { lat: 36.77, lng: 8.31 } },
  "37": { code: "37", nameAr: "تندوف", nameFr: "Tindouf", center: { lat: 27.67, lng: -8.15 } },
  "38": { code: "38", nameAr: "تيسمسيلت", nameFr: "Tissemsilt", center: { lat: 35.61, lng: 1.81 } },
  "39": { code: "39", nameAr: "الوادي", nameFr: "El Oued", center: { lat: 33.37, lng: 6.86 } },
  "40": { code: "40", nameAr: "خنشلة", nameFr: "Khenchela", center: { lat: 35.44, lng: 7.14 } },
  "41": {
    code: "41",
    nameAr: "سوق أهراس",
    nameFr: "Souk Ahras",
    center: { lat: 36.29, lng: 7.95 },
  },
  "42": { code: "42", nameAr: "تيبازة", nameFr: "Tipaza", center: { lat: 36.59, lng: 2.45 } },
  "43": { code: "43", nameAr: "ميلة", nameFr: "Mila", center: { lat: 36.45, lng: 6.26 } },
  "44": {
    code: "44",
    nameAr: "عين الدفلى",
    nameFr: "Aïn Defla",
    center: { lat: 36.26, lng: 1.97 },
  },
  "45": { code: "45", nameAr: "النعامة", nameFr: "Naâma", center: { lat: 33.27, lng: -0.31 } },
  "46": {
    code: "46",
    nameAr: "عين تموشنت",
    nameFr: "Aïn Témouchent",
    center: { lat: 35.3, lng: -1.14 },
  },
  "47": { code: "47", nameAr: "غرداية", nameFr: "Ghardaïa", center: { lat: 32.49, lng: 3.67 } },
  "48": { code: "48", nameAr: "غليزان", nameFr: "Relizane", center: { lat: 35.74, lng: 0.56 } },
  "49": { code: "49", nameAr: "تيميمون", nameFr: "Timimoun", center: { lat: 29.26, lng: 0.24 } },
  "50": {
    code: "50",
    nameAr: "برج باجي مختار",
    nameFr: "Bordj Badji Mokhtar",
    center: { lat: 21.33, lng: 0.95 },
  },
  "51": {
    code: "51",
    nameAr: "أولاد جلال",
    nameFr: "Ouled Djellal",
    center: { lat: 34.42, lng: 5.06 },
  },
  "52": {
    code: "52",
    nameAr: "بني عباس",
    nameFr: "Béni Abbès",
    center: { lat: 30.13, lng: -2.17 },
  },
  "53": { code: "53", nameAr: "عين صالح", nameFr: "In Salah", center: { lat: 27.19, lng: 2.48 } },
  "54": { code: "54", nameAr: "عين قزام", nameFr: "In Guezzam", center: { lat: 19.57, lng: 5.77 } },
  "55": { code: "55", nameAr: "تقرت", nameFr: "Touggourt", center: { lat: 33.1, lng: 6.06 } },
  "56": { code: "56", nameAr: "جانت", nameFr: "Djanet", center: { lat: 24.55, lng: 9.48 } },
  "57": { code: "57", nameAr: "المغير", nameFr: "El M'Ghair", center: { lat: 33.95, lng: 5.92 } },
  "58": { code: "58", nameAr: "المنيعة", nameFr: "El Menia", center: { lat: 30.58, lng: 2.88 } },
};

/** A geographic bounding box in WGS84 degrees. */
export interface BoundingBox {
  readonly minLat: number;
  readonly minLng: number;
  readonly maxLat: number;
  readonly maxLng: number;
}

/** How a pilot region is defined: a set of wilayas plus a margin around them. */
export interface LaunchRegion {
  readonly id: string;
  readonly nameAr: string;
  readonly nameFr: string;
  readonly wilayas: readonly string[];
  /** Extra kilometres of margin around the wilaya centres, so an edge case is not excluded. */
  readonly marginKm: number;
  /** Named corridor this region covers, for documentation and demo copy. */
  readonly corridors: readonly {
    readonly id: string;
    readonly nameAr: string;
    readonly nameFr: string;
  }[];
}

/**
 * The default launch region: the owner's choice.
 *
 * Only this constant is the pilot's data. Everything downstream reads it, so changing the region is
 * editing this object (or the deployment's `LAUNCH_REGION_*` variables) and nothing else.
 */
export const DEFAULT_LAUNCH_REGION: LaunchRegion = {
  id: "setif-bba-a1",
  nameAr: "سطيف وبرج بوعريريج والطريق السيار شرق-غرب",
  nameFr: "Sétif, Bordj Bou Arreridj et l'A1 est-ouest",
  wilayas: ["19", "34"],
  marginKm: 25,
  corridors: [
    { id: "a1", nameAr: "الطريق السيار شرق-غرب (A1)", nameFr: "Autoroute Est-Ouest (A1)" },
  ],
};

/** The wilayas a launch region covers, expanded to full `Wilaya` records. */
export function regionWilayas(region: LaunchRegion): readonly Wilaya[] {
  const found: Wilaya[] = [];
  for (const code of region.wilayas) {
    const wilaya = ALGERIA_WILAYAS[code];
    if (wilaya === undefined) {
      throw new RangeError(
        `Launch region "${region.id}" references wilaya "${code}", which is not in ALGERIA_WILAYAS`,
      );
    }
    found.push(wilaya);
  }
  return found;
}

const KM_PER_DEGREE_LAT = 111.32;

/**
 * The bounding box that contains the region plus its margin.
 *
 * Used by the map scripts (`pnpm maps:download` clips to this box) and by the simulator, so a
 * country-wide deployment only has to widen `marginKm` or add wilayas.
 */
export function regionBoundingBox(region: LaunchRegion): BoundingBox {
  const wilayas = regionWilayas(region);
  const latDelta = region.marginKm / KM_PER_DEGREE_LAT;

  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;

  for (const wilaya of wilayas) {
    minLat = Math.min(minLat, wilaya.center.lat - latDelta);
    maxLat = Math.max(maxLat, wilaya.center.lat + latDelta);
    // Longitude degrees shrink towards the poles; this approximation is safe for Algeria's latitudes.
    const lngDelta = latDelta / Math.max(0.2, Math.cos((wilaya.center.lat * Math.PI) / 180));
    minLng = Math.min(minLng, wilaya.center.lng - lngDelta);
    maxLng = Math.max(maxLng, wilaya.center.lng + lngDelta);
  }

  return {
    minLat: round6(minLat),
    minLng: round6(minLng),
    maxLat: round6(maxLat),
    maxLng: round6(maxLng),
  };
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** The simulator's random area for a launch region, in the shape `planSimulation` consumes. */
export function simulationArea(region: LaunchRegion): {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLng: number;
  readonly maxLng: number;
  readonly name: string;
} {
  const box = regionBoundingBox(region);
  return { ...box, name: `${region.nameFr} (${region.id})` };
}

/** A stable, human-readable summary, for seed output and demo copy. */
export function describeRegion(region: LaunchRegion): string {
  const wilayas = regionWilayas(region).map((w) => `${w.code} ${w.nameFr}`);
  return `${region.nameFr}: wilayas ${wilayas.join(", ")}, +${String(region.marginKm)} km margin`;
}
