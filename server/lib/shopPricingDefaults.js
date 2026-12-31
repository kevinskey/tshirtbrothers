// Server-only starting values. All money is in dollars. Blank vendor costs require review.
// Illustrative starting costs use $75 per new screen and $6 per foot
// with an 8.9% purchasing allowance. Actual saved settings live in Postgres.
const screenEstimate = Math.round(75 * 1.089 * 100 + 1e-7) / 100;
const filmEstimate = Math.round(6 * 1.089 * 1000) / 1000;
export const DEFAULT_PRICING = {
  "rules": {
    "labor": 24,
    "card": 3,
    "fixed": 0.3,
    "nextDay": 20,
    "sameDay": 30,
    "digitize": 25,
    "digitizeCost": 12,
    "includedStitches": 8000,
    "stitchIncrement": 1.5,
    "spm": 650,
    "machine": 12,
    "screenSetup": 25,
    "screenPrint": 0.75,
    "screenInk": 0.2,
    "screenMinutes": 0.4,
    "smallLogo": 3,
    "pressOnly": 3,
    "complexVinyl": 16,
    "extraColor": 2,
    "glitter": 5,
    "artMin": 20,
    "artMax": 50,
    "giftName": 3,
    "allOver": 50,
    "capBack": 4,
    "capBackCost": 2,
    "capFee": 1.5,
    "capFeeCost": 0.75,
    "lettering": 10,
    "letteringCost": 5,
    "mono0": 30,
    "mono0Cost": 15,
    "monoExtra0": 12,
    "monoExtra0Cost": 6,
    "mono1": 40,
    "mono1Cost": 20,
    "monoExtra1": 14,
    "monoExtra1Cost": 7,
    "mono2": 50,
    "mono2Cost": 25,
    "monoExtra2": 18,
    "monoExtra2Cost": 9,
    "mono3": 60,
    "mono3Cost": 30,
    "monoExtra3": 22,
    "monoExtra3Cost": 11,
    "mono4": 70,
    "mono4Cost": 35,
    "monoExtra4": 24,
    "monoExtra4Cost": 12
  },
  "backRates": [
    6,
    5,
    4,
    4,
    3.5,
    3.5
  ],
  "services": {
    "dtf": {
      "name": "Full-color DTF tee",
      "rates": [
        25,
        18,
        15,
        13,
        11.5,
        10.5
      ],
      "blank": 3,
      "material": 1.6,
      "minutes": 2.5,
      "setupMinutes": 10,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "screen": {
      "name": "Screen-printed tee",
      "rates": [
        null,
        null,
        null,
        12.5,
        10,
        8.5
      ],
      "blank": 3,
      "material": 0.55,
      "minutes": 1.4,
      "setupMinutes": 25,
      "setupCost": screenEstimate,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "polo": {
      "name": "Embroidered polo",
      "rates": [
        35,
        32,
        29,
        27,
        26,
        25
      ],
      "blank": 8.5,
      "material": 0.7,
      "minutes": 3,
      "setupMinutes": 10,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "cap": {
      "name": "Embroidered cap",
      "rates": [
        28,
        26,
        24,
        22,
        21,
        20
      ],
      "blank": 5.25,
      "material": 0.85,
      "minutes": 4,
      "setupMinutes": 10,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "stitch": {
      "name": "Embroidery only",
      "rates": [
        15,
        13,
        12,
        11,
        10.5,
        10
      ],
      "blank": 0,
      "material": 0.7,
      "minutes": 3,
      "setupMinutes": 10,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "small": {
      "name": "HTV • small logo",
      "rates": [
        6,
        5.5,
        5,
        4.5,
        4.25,
        4
      ],
      "blank": 0,
      "material": 0.65,
      "minutes": 3,
      "setupMinutes": 5,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "large": {
      "name": "HTV • large graphic",
      "rates": [
        10,
        9,
        8,
        7.5,
        7.25,
        7.25
      ],
      "blank": 0,
      "material": 2.3,
      "minutes": 4,
      "setupMinutes": 5,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 14
    },
    "name": {
      "name": "HTV • name",
      "rates": [
        5,
        4.5,
        4,
        4,
        4,
        4
      ],
      "blank": 0,
      "material": 0.55,
      "minutes": 2.5,
      "setupMinutes": 5,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "number": {
      "name": "HTV • number",
      "rates": [
        6,
        5.5,
        5,
        5,
        5,
        5
      ],
      "blank": 0,
      "material": 1.1,
      "minutes": 2.5,
      "setupMinutes": 5,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "pair": {
      "name": "HTV • name + number",
      "rates": [
        11,
        10,
        9,
        9,
        9,
        9
      ],
      "blank": 0,
      "material": 1.65,
      "minutes": 5,
      "setupMinutes": 6,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 14
    },
    "poly": {
      "name": "Sublimated polyester tee",
      "rates": [
        30,
        25,
        22,
        20,
        18,
        17
      ],
      "blank": 5.5,
      "material": 1.15,
      "minutes": 3,
      "setupMinutes": 12,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "mug": {
      "name": "Sublimated 11 oz mug",
      "rates": [
        20,
        14,
        12,
        11.5,
        10.5,
        10
      ],
      "blank": 2.75,
      "material": 1.1,
      "minutes": 3.5,
      "setupMinutes": 8,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "tumbler": {
      "name": "Sublimated 20 oz tumbler",
      "rates": [
        30,
        26,
        22,
        21,
        20,
        20
      ],
      "blank": 7.16,
      "material": 1.25,
      "minutes": 5,
      "setupMinutes": 10,
      "setupCost": 0,
      "handling": 2,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "x4": {
      "name": "DTF only • 4 × 4 in",
      "rates": [
        1.25,
        1.25,
        1.25,
        1.25,
        1.25,
        1.25
      ],
      "blank": 0,
      "material": 0.22,
      "minutes": 0.45,
      "setupMinutes": 4,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "x10": {
      "name": "DTF only • 10 × 10 in",
      "rates": [
        4,
        4,
        4,
        4,
        4,
        4
      ],
      "blank": 0,
      "material": 1.2,
      "minutes": 1,
      "setupMinutes": 4,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "x11": {
      "name": "DTF only • 11 × 14 in",
      "rates": [
        5,
        5,
        5,
        5,
        5,
        5
      ],
      "blank": 0,
      "material": 1.8,
      "minutes": 1,
      "setupMinutes": 4,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 10
    },
    "g12": {
      "name": "12 in DTF roll • per foot",
      "rates": [
        6.99,
        7.57,
        9.91
      ],
      "blank": 0,
      "material": 1.8,
      "minutes": 1,
      "setupMinutes": 5,
      "setupCost": 0,
      "handling": 1,
      "target": 40,
      "waste": 4,
      "minimum": 0
    },
    "g22": {
      "name": "22 in DTF roll • per foot",
      "rates": [
        11.99,
        12.99,
        17
      ],
      "blank": 0,
      "material": null,
      "minutes": 0,
      "setupMinutes": 0,
      "setupCost": 0,
      "handling": 9,
      "target": 30,
      "waste": 0,
      "minimum": 25,
      "supplierCosts": [
        filmEstimate,
        null,
        null
      ]
    },
    "g34": {
      "name": "34 in DTF roll • per foot",
      "rates": [
        17.99,
        18.99,
        23
      ],
      "blank": 0,
      "material": null,
      "minutes": 0,
      "setupMinutes": 0,
      "setupCost": 0,
      "handling": 9,
      "target": 30,
      "waste": 0,
      "minimum": 25,
      "supplierCosts": [
        null,
        null,
        null
      ]
    }
  }
};
