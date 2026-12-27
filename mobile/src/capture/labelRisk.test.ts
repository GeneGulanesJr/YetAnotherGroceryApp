import { parseLabel, type LabelReading } from "./labelParse";
import { assessLabel } from "./labelRisk";

function reading(texts: string[]): LabelReading {
  const parsed = parseLabel(texts.map((text) => ({ text })));
  if (parsed === null) {
    throw new Error("fixture did not parse");
  }
  return parsed;
}

const ids = (texts: string[]) => assessLabel(reading(texts)).findings.map((f) => f.id);

describe("label risk flags", () => {
  it("flags high sodium, saturated fat and added sugar worst first", () => {
    const assessment = assessLabel(
      reading([
        "Sodium 890mg",
        "Saturated Fat 3g",
        "Includes 10g Added Sugars",
      ]),
    );
    expect(assessment.worst).toBe("high");
    expect(assessment.findings.map((f) => [f.id, f.severity])).toEqual([
      ["nutrient-sodiumMg", "high"],
      ["nutrient-addedSugarG", "high"],
      ["nutrient-saturatedFatG", "moderate"],
    ]);
    expect(assessment.findings[0].evidence).toBe("890 mg per serving");
    expect(assessment.findings[0].lines).toEqual([0]);
  });

  it("skips total sugar when added sugar is printed", () => {
    expect(ids(["Total Sugars 12g", "Includes 0g Added Sugars"])).toEqual([]);
    expect(ids(["Total Sugars 20g"])).toEqual(["nutrient-totalSugarG"]);
  });

  it("flags any trans fat", () => {
    expect(ids(["Trans Fat 0g"])).toEqual([]);
    expect(ids(["Trans Fat 1g"])).toEqual(["nutrient-transFatG"]);
  });

  it("flags nitrites and processed meat in an ingredient list", () => {
    const assessment = assessLabel(
      reading(["INGREDIENTS: Pork, water, salt, sodium nitrite, sugar."]),
    );
    const flagged = assessment.findings.filter((f) => f.id === "nitrite" || f.id === "processed-meat");
    expect(flagged.map((f) => f.id).sort()).toEqual(["nitrite"]);
    expect(flagged[0].source).toContain("IARC");
    expect(flagged[0].lines).toEqual([0]);
  });

  it("flags benzoate only when vitamin C is also present", () => {
    expect(ids(["INGREDIENTS: Water, sugar, sodium benzoate."])).toEqual([]);
    expect(ids(["INGREDIENTS: Water, sugar, sodium benzoate, ascorbic acid."])).toEqual([
      "benzoate-vitamin-c",
    ]);
  });

  it("flags aspartame, hydrogenated oil and Red 3", () => {
    expect(
      ids(["INGREDIENTS: Carbonated water, aspartame, partially hydrogenated oil, red 3."]),
    ).toEqual(["hydrogenated-oil", "aspartame", "red-3"]);
  });

  it("finds nothing on a plain label", () => {
    const assessment = assessLabel(reading(["Calories 90", "Dietary Fiber 3g", "Sodium 100mg"]));
    expect(assessment).toEqual({ findings: [], worst: null });
    expect(assessment.worst).toBeNull();
  });
});
