/**
 * Risk flags for a label reading: a short, sourced list of ingredients and
 * nutrients of concern. Heuristics only — "no flags" means nothing on this
 * short list matched, never "safe". The screen shows the source with every
 * finding and says it is not medical advice.
 */

import type { LabelReading, Nutrients } from "./labelParse";

export type Severity = "high" | "moderate";

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  /** What on the label triggered it. */
  evidence: string;
  why: string;
  source: string;
  /** OCR line indexes on the photo to outline for this finding. */
  lines: number[];
}

export interface LabelAssessment {
  findings: Finding[];
  worst: Severity | null;
}

interface IngredientRule {
  id: string;
  pattern: RegExp;
  title: string;
  severity: Severity;
  why: string;
  source: string;
  /** Second pattern that must also appear (e.g. benzoate + vitamin C). */
  also?: RegExp;
}

const INGREDIENT_RULES: readonly IngredientRule[] = [
  {
    id: "nitrite",
    pattern: /\bnitrit?es?\b/i,
    title: "Nitrite preservative",
    severity: "high",
    why: "Nitrites cure processed meat, which IARC classifies as a cause of bowel cancer.",
    source: "IARC Group 1",
  },
  {
    id: "processed-meat",
    pattern:
      /\b(bacon|ham|sausage|salami|pepperoni|hot\s*dogs?|frankfurters?|corned\s*beef|luncheon\s*meat|longganisa|tocino|chorizo)\b/i,
    title: "Processed meat",
    severity: "high",
    why: "Processed meat is classified as a cause of bowel cancer.",
    source: "IARC Group 1",
  },
  {
    id: "hydrogenated-oil",
    pattern: /\b(partially\s+hydrogenated|hydrogenated\s+(?:vegetable\s+)?oil)\b/i,
    title: "Hydrogenated oil (trans fat)",
    severity: "high",
    why: "Partially hydrogenated oils carry trans fat and the WHO calls for removing them from food.",
    source: "WHO",
  },
  {
    id: "titanium-dioxide",
    pattern: /\b(titanium\s+dioxide|e\s?171)\b/i,
    title: "Titanium dioxide (E171)",
    severity: "moderate",
    why: "Banned as a food additive in the EU; rated possibly carcinogenic.",
    source: "IARC Group 2B",
  },
  {
    id: "potassium-bromate",
    pattern: /\b(potassium\s+bromate|e\s?924)\b/i,
    title: "Potassium bromate",
    severity: "moderate",
    why: "Banned in the EU and elsewhere; rated possibly carcinogenic.",
    source: "IARC Group 2B",
  },
  {
    id: "aspartame",
    pattern: /\b(aspartame|e\s?951)\b/i,
    title: "Aspartame",
    severity: "moderate",
    why: "Rated possibly carcinogenic; the acceptable daily intake still applies.",
    source: "IARC Group 2B",
  },
  {
    id: "bha",
    pattern: /\b(bha|butylated\s+hydroxyanisole|e\s?320)\b/i,
    title: "BHA (E320)",
    severity: "moderate",
    why: "Synthetic antioxidant rated possibly carcinogenic.",
    source: "IARC Group 2B",
  },
  {
    id: "red-3",
    pattern: /\b(red\s*(?:no\.?\s*)?3|erythrosine|e\s?127)\b/i,
    title: "Red 3 (E127)",
    severity: "moderate",
    why: "Rated possibly carcinogenic; the US FDA revoked its use in food in 2025.",
    source: "IARC Group 2B",
  },
  {
    id: "caramel-colour",
    pattern: /\b(caramel\s+colou?r|e\s?150[a-d]?)\b/i,
    title: "Caramel colour",
    severity: "moderate",
    why: "Some caramel colours carry 4-MEI, rated possibly carcinogenic.",
    source: "IARC Group 2B",
  },
  {
    id: "benzoate-vitamin-c",
    pattern: /\b(sodium\s+benzoate|e\s?211)\b/i,
    also: /\b(ascorbic\s+acid|vitamin\s+c|e\s?300)\b/i,
    title: "Benzoate + vitamin C",
    severity: "moderate",
    why: "Together in a drink they can form small amounts of benzene, a known carcinogen.",
    source: "IARC Group 1",
  },
];

/** Nutrient thresholds per serving (WHO/FDA-style daily-value fractions). */
interface NutrientRule {
  key: keyof Nutrients;
  unit: string;
  moderate: number;
  high: number;
  /** Value must be above this even when it is below `moderate` (trans fat has no safe level). */
  anyAbove?: boolean;
  title: string;
  why: string;
  source: string;
}

const NUTRIENT_RULES: readonly NutrientRule[] = [
  {
    key: "transFatG",
    unit: "g",
    moderate: 0,
    high: 0,
    anyAbove: true,
    title: "Trans fat",
    why: "Trans fat raises heart disease risk and has no safe level.",
    source: "WHO",
  },
  {
    key: "sodiumMg",
    unit: "mg",
    moderate: 400,
    high: 600,
    title: "High sodium",
    why: "High salt intake is linked to high blood pressure and stomach cancer.",
    source: "WHO",
  },
  {
    key: "addedSugarG",
    unit: "g",
    moderate: 5,
    high: 10,
    title: "Added sugar",
    why: "High added sugar is linked to weight gain and tooth decay.",
    source: "WHO",
  },
  {
    key: "saturatedFatG",
    unit: "g",
    moderate: 3,
    high: 5,
    title: "Saturated fat",
    why: "High saturated fat raises LDL cholesterol and heart disease risk.",
    source: "WHO",
  },
  {
    key: "totalSugarG",
    unit: "g",
    moderate: 15,
    high: 25,
    title: "High sugar",
    why: "High total sugar per serving.",
    source: "WHO",
  },
];

const INGREDIENT_LINE = (reading: LabelReading): number[] => reading.ingredientLines;

function assessIngredients(reading: LabelReading): Finding[] {
  const findings: Finding[] = [];
  const list = reading.ingredients;
  const joined = list.join(", ");
  if (joined === "") {
    return findings;
  }
  for (const rule of INGREDIENT_RULES) {
    const match = rule.pattern.exec(joined);
    if (match === null) {
      continue;
    }
    if (rule.also !== undefined && !rule.also.test(joined)) {
      continue;
    }
    findings.push({
      id: rule.id,
      title: rule.title,
      severity: rule.severity,
      evidence: match[0].trim(),
      why: rule.why,
      source: rule.source,
      lines: INGREDIENT_LINE(reading).slice(0, 2),
    });
  }
  return findings;
}

function assessNutrients(reading: LabelReading): Finding[] {
  const findings: Finding[] = [];
  const { nutrients } = reading;
  for (const rule of NUTRIENT_RULES) {
    const value = nutrients[rule.key];
    if (value === undefined) {
      continue;
    }
    // "Total sugar" is only worth flagging when added sugar was not printed.
    if (rule.key === "totalSugarG" && nutrients.addedSugarG !== undefined) {
      continue;
    }
    const flagged = rule.anyAbove === true ? value > 0 : value >= rule.moderate;
    if (!flagged) {
      continue;
    }
    const severity: Severity = value >= rule.high ? "high" : "moderate";
    const line = reading.nutrientLines[rule.key];
    findings.push({
      id: `nutrient-${rule.key}`,
      title: rule.title,
      severity,
      evidence: `${value} ${rule.unit} per serving`,
      why: rule.why,
      source: rule.source,
      lines: line === undefined ? [] : [line],
    });
  }
  return findings;
}

/** Flags cancer-risk indicators on a parsed label, worst first. */
export function assessLabel(reading: LabelReading): LabelAssessment {
  const findings = [
    ...assessIngredients(reading),
    ...assessNutrients(reading),
  ].sort((a, b) => Number(a.severity === "moderate") - Number(b.severity === "moderate"));
  return {
    findings,
    worst: findings.length === 0 ? null : findings[0].severity,
  };
}
