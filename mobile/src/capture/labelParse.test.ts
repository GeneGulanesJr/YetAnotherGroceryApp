import { parseLabel } from "./labelParse";

const lines = (texts: string[]) => texts.map((text) => ({ text }));

const PANEL = [
  "Nutrition Facts",
  "Serving Size 1 cup (228g)",
  "Calories 250",
  "Total Fat 12g",
  "Saturated Fat 3g",
  "Trans Fat 0g",
  "Sodium 890mg",
  "Total Carbohydrate 31g",
  "Dietary Fiber 0g",
  "Total Sugars 5g",
  "Protein 5g",
];

describe("reading a nutrition label", () => {
  it("reads nutrients, serving size and their line numbers", () => {
    const reading = parseLabel(lines(PANEL));
    expect(reading).not.toBeNull();
    expect(reading?.servingSize).toBe("1 cup (228g)");
    expect(reading?.nutrients).toEqual({
      calories: 250,
      totalFatG: 12,
      saturatedFatG: 3,
      transFatG: 0,
      sodiumMg: 890,
      totalSugarG: 5,
      fiberG: 0,
      proteinG: 5,
    });
    expect(reading?.nutrientLines.sodiumMg).toBe(6);
  });

  it("reads an OCR-mangled number and a value printed on the next line", () => {
    const reading = parseLabel(lines(["Sodium 47Omg", "Total Fat", "12g"]));
    expect(reading?.nutrients.sodiumMg).toBe(470);
    expect(reading?.nutrients.totalFatG).toBe(12);
  });

  it("reads added sugars printed before the words", () => {
    const reading = parseLabel(lines(["Total Sugars 12g", "Includes 8g Added Sugars"]));
    expect(reading?.nutrients.totalSugarG).toBe(12);
    expect(reading?.nutrients.addedSugarG).toBe(8);
  });

  it("splits the ingredient list and stops at the next section", () => {
    const reading = parseLabel(
      lines([
        "INGREDIENTS: Pork, water, salt, sodium nitrite,",
        "sugar, sodium ascorbate.",
        "Allergen: may contain soy",
      ]),
    );
    expect(reading?.ingredients).toEqual([
      "Pork",
      "water",
      "salt",
      "sodium nitrite",
      "sugar",
      "sodium ascorbate",
    ]);
    expect(reading?.ingredientLines).toEqual([0, 1]);
  });

  it("returns null when the photo has no label text", () => {
    expect(parseLabel(lines(["ACME", "Best before 12/2027", "500 g"]))).toBeNull();
    expect(parseLabel([])).toBeNull();
  });
});
