/**
 * Mock stock levels for the "subject to stock" exchange rule.
 * orders.json has no stock data, so this is a small stand-in: sku -> variant -> units.
 */
export const INVENTORY: Record<string, Record<string, number>> = {
  "JKT-RN-M": { S: 4, M: 0, L: 6, Blue: 3, Black: 0 },
  "BT-TRL-10": { "9": 2, "10": 1, "11": 5 },
  "SK-WL-L": { M: 10, L: 10, XL: 0 },
  "FLC-CLR-S": { S: 1, M: 0 },
  "PKA-SUM-L": { M: 3, L: 0, XL: 2, Black: 0, Navy: 4 },
  "GLV-INS-L": { M: 5, L: 5 },
  "VST-FLC-M": { S: 2, M: 2, L: 0, Green: 0, Grey: 3 },
  "PK-DAY-25": { Orange: 4, Black: 0 },
  "TNT-2P-GRN": { Green: 2 },
  "TEE-TEC-L": { M: 8, L: 8, Navy: 5, Grey: 0 },
  "SRT-HIK-32": { "30": 3, "32": 3, "34": 2, Khaki: 4, Olive: 2 },
};
