// Foot length (mm) -> shoe size conversions.
//
// Cycling shoes (Shimano, Sidi, Fizik, Specialized, Bontrager, Giro, ...) are
// specified in EU sizing, so EU is treated as the primary output. The EU value
// follows the standard "last length" relationship: shoe last = foot length plus
// a functional allowance (~15 mm), scaled by the Paris-point system (1.5 EU
// units per centimetre). UK/US values are derived from the EU size.

export type ShoeSizes = {
  footLengthMm: number;
  footLengthCm: number;
  eu: number;
  ukMen: number;
  usMen: number;
  usWomen: number;
};

/** Round to the nearest half size, the granularity real shoes are sold in. */
function roundHalf(n: number): number {
  return Math.round(n * 2) / 2;
}

export function computeSizes(footLengthMm: number): ShoeSizes {
  const cm = footLengthMm / 10;

  // EU = 1.5 × (foot length in cm + 1.5 cm allowance).
  const eu = roundHalf(1.5 * (cm + 1.5));

  const usMen = roundHalf(eu - 33);
  const usWomen = roundHalf(eu - 31.5);
  const ukMen = roundHalf(usMen - 0.5);

  return {
    footLengthMm: Math.round(footLengthMm * 10) / 10,
    footLengthCm: Math.round(cm * 10) / 10,
    eu,
    ukMen,
    usMen,
    usWomen,
  };
}

export type Reference = {
  key: string;
  label: string;
  short: string;
  /** Physical side lengths in mm. */
  sideA: number;
  sideB: number;
};

// Reference objects the user can place in frame. Bank/ID cards follow ISO/IEC
// 7810 ID-1 (85.60 × 53.98 mm) — the most precisely standardised object most
// people own. Paper sizes are ISO A4 and US Letter.
export const REFERENCES: Reference[] = [
  {
    key: "a4",
    label: "A4 paper — 210 × 297 mm",
    short: "A4 sheet",
    sideA: 210,
    sideB: 297,
  },
  {
    key: "letter",
    label: "US Letter — 216 × 279 mm",
    short: "Letter sheet",
    sideA: 215.9,
    sideB: 279.4,
  },
  {
    key: "card",
    label: "Bank / ID card — 85.6 × 54 mm",
    short: "Bank card",
    sideA: 53.98,
    sideB: 85.6,
  },
];
