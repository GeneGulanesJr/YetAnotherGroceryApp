/**
 * Turns OCR lines from a nutrition facts / ingredients photo into a label
 * reading. Everything here is a candidate read from noisy OCR: the screen
 * shows what was read so the user can check it against the pack.
 */

import type { OcrLine } from "./priceParse";

export interface Nutrients {
  calories?: number;
  totalFatG?: number;
  saturatedFatG?: number;
  transFatG?: number;
  sodiumMg?: number;
  totalSugarG?: number;
  addedSugarG?: number;
  fiberG?: number;
  proteinG?: number;
}

export interface LabelReading {
  servingSize: string | null;
  nutrients: Nutrients;
  ingredients: string[];
  /** OCR line indexes the ingredient list came from. */
  ingredientLines: number[];
  /** OCR line index each nutrient value was read on, for photo highlights. */
  nutrientLines: Partial<Record<keyof Nutrients, number>>;
}

/** Maps a nutrient key to the OCR value and the line it was read on. */
type Located<T> = { value: T; line: number };

// Digit run with the usual OCR look-alikes (O/o, l/I/|) allowed inside.
const NUMBER = /([\dOolI|]+(?:[.,][\dOolI|]+)?)/;

/** Undoes common OCR digit confusions inside a numeric token. */
function toNumber(raw: string): number | null {
  const cleaned = raw
    .replace(/[Oo]/g, "0")
    .replace(/[lI|]/g, "1")
    .replace(",", ".");
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** Parses a numeric token only when it actually holds a digit ("below" must not read as 1). */
function parseToken(token: string | undefined): number | null {
  if (token === undefined || !/\d/.test(token)) {
    return null;
  }
  return toNumber(token);
}

function numberAfter(text: string, from: number): number | null {
  return parseToken(NUMBER.exec(text.slice(from, from + 16))?.[1]);
}

function numberBefore(text: string, to: number): number | null {
  const matches = [...text.slice(Math.max(0, to - 12), to).matchAll(/[\dOolI|]+(?:[.,][\dOolI|]+)?/g)];
  return parseToken(matches.filter((m) => /\d/.test(m[0])).at(-1)?.[0]);
}

interface NutrientSpec {
  key: keyof Nutrients;
  name: RegExp;
  exclude?: RegExp;
}

const SPECS: readonly NutrientSpec[] = [
  { key: "calories", name: /\bcalories\b/i },
  { key: "totalFatG", name: /\btotal\s*fat\b/i },
  { key: "saturatedFatG", name: /\bsat(?:urat\w*)?\.?\s*fat\b|\bsaturated\b/i },
  { key: "transFatG", name: /\btrans\s*fat\b/i },
  { key: "sodiumMg", name: /\bsodium\b/i },
  { key: "totalSugarG", name: /\btotal\s*sugars?\b|\bsugars?\b/i, exclude: /\badded\b/i },
  { key: "addedSugarG", name: /\badded\s*sugars?\b/i },
  { key: "fiberG", name: /\b(?:dietary\s*)?fib(?:er|re)\b/i },
  { key: "proteinG", name: /\bprotein\b/i },
];

/** Value is after the name ("Sodium 470mg") or before it ("0g Added Sugars"), or on the next line when a column split. */
function locate(lines: readonly OcrLine[], spec: NutrientSpec): Located<number> | null {
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    if (spec.exclude !== undefined && spec.exclude.test(text)) {
      continue;
    }
    const match = spec.name.exec(text);
    if (match === null) {
      continue;
    }
    const after = numberAfter(text, match.index + match[0].length);
    if (after !== null) {
      return { value: after, line: i };
    }
    const next = lines[i + 1];
    if (next !== undefined) {
      const nextLead = /^\s*[~-]?\s*([\dOolI|]+(?:[.,][\dOolI|]+)?)/.exec(next.text);
      if (nextLead !== null) {
        const value = parseToken(nextLead[1]);
        if (value !== null) {
          return { value, line: i };
        }
      }
    }
    const before = numberBefore(text, match.index);
    if (before !== null) {
      return { value: before, line: i };
    }
  }
  return null;
}

const SERVING_SIZE = /\bserving\s*size\b[:;\s]*(.*)/i;
const INGREDIENT_HEAD = /\b(?:ingredients?|lngredients?|1ngredients?)\b[:;\s]*/i;
const STOP_HEAD =
  /\b(allergen|contains|may\s*contain|nutrition|storage|distributed|manufactured|best\s*before|net\s*wt|product\s*of)\b/i;
const NUTRIENT_ROW = /\b(calories|total\s*fat|sodium|total\s*carbohydrate|protein)\b\s*[\dOolI|]/i;

function cleanIngredient(raw: string): string {
  return raw
    .replace(/^[\s•·*.-]+|[\s.,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Ingredient list from the "Ingredients:" heading to the next label section. */
function readIngredients(lines: readonly OcrLine[]): { items: string[]; usedLines: number[] } {
  const items: string[] = [];
  const usedLines: number[] = [];
  let started = false;
  let buffer = "";
  const flush = () => {
    for (const piece of buffer.split(/[,;•·]/)) {
      const cleaned = cleanIngredient(piece);
      if (cleaned.length >= 2 && /[a-z\p{L}]/iu.test(cleaned)) {
        items.push(cleaned);
      }
    }
    buffer = "";
  };
  lines.forEach((line, index) => {
    const text = line.text.trim();
    if (text === "") {
      return;
    }
    if (!started) {
      const head = INGREDIENT_HEAD.exec(text);
      if (head === null) {
        return;
      }
      started = true;
      usedLines.push(index);
      buffer = text.slice(head.index + head[0].length);
      return;
    }
    if (STOP_HEAD.test(text) || NUTRIENT_ROW.test(text)) {
      started = false;
      return;
    }
    usedLines.push(index);
    buffer = `${buffer} ${text}`;
  });
  flush();
  return { items, usedLines };
}

/**
 * Reads nutrients and ingredients off OCR lines. Returns null when the photo
 * yielded neither (wrong side of the pack, or too blurry to read).
 */
export function parseLabel(lines: readonly OcrLine[]): LabelReading | null {
  const nutrients: Nutrients = {};
  const nutrientLines: Partial<Record<keyof Nutrients, number>> = {};
  for (const spec of SPECS) {
    const found = locate(lines, spec);
    if (found !== null) {
      nutrients[spec.key] = found.value;
      nutrientLines[spec.key] = found.line;
    }
  }

  let servingSize: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = SERVING_SIZE.exec(lines[i].text);
    if (match !== null) {
      const onLine = cleanIngredient(match[1]);
      servingSize = onLine !== "" ? onLine : cleanIngredient(lines[i + 1]?.text ?? "") || null;
      break;
    }
  }

  const { items, usedLines } = readIngredients(lines);
  if (Object.keys(nutrients).length === 0 && items.length === 0) {
    return null;
  }
  return { servingSize, nutrients, ingredients: items, ingredientLines: usedLines, nutrientLines };
}
