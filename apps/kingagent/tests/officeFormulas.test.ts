// Editing a workbook must not leave formulas that point at something that is gone.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { editXlsx } from "../src/main/documents/editOffice";

/** B1 holds a formula that B2 shares; C1 has a plain one. */
const book = (extra: Record<string, Uint8Array> = {}) => zipSync({
  "[Content_Types].xml": strToU8('<Types><Override PartName="/xl/calcChain.xml" ContentType="x"/><Override PartName="/xl/workbook.xml" ContentType="y"/></Types>'),
  "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
  "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="calcChain.xml"/></Relationships>'),
  "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row r="1"><c r="B1"><f t="shared" ref="B1:B2" si="0">A1*2</f></c><c r="C1"><f>A1</f></c></row><row r="2"><c r="B2"><f t="shared" si="0"/></c></row></sheetData></worksheet>'),
  "xl/calcChain.xml": strToU8('<calcChain><c r="B1" i="1"/><c r="C1"/></calcChain>'),
  ...extra,
});

describe("editXlsx and formulas", () => {
  it("refuses to overwrite the source of a shared formula and names the cells that need it", () => {
    expect(() => editXlsx(book(), [{ cell: "B1", value: 5 }])).toThrow(/B2/);
  });

  it("allows it when every cell that shares the formula is written too, in any order", () => {
    const sheet = strFromU8(unzipSync(editXlsx(book(), [{ cell: "B1", value: 5 }, { cell: "B2", value: "=A2*3" }]))["xl/worksheets/sheet1.xml"]!);
    expect(sheet).not.toContain('t="shared"');
  });

  it("allows changing a cell that only uses the shared formula", () => {
    const sheet = strFromU8(unzipSync(editXlsx(book(), [{ cell: "B2", value: 7 }]))["xl/worksheets/sheet1.xml"]!);
    expect(sheet).toContain('ref="B1:B2" si="0">A1*2</f>');
  });

  it("drops the calculation chain, which lists cells that may no longer hold a formula", () => {
    const files = unzipSync(editXlsx(book(), [{ cell: "C1", value: 1 }]));
    expect(files["xl/calcChain.xml"]).toBeUndefined();
    expect(strFromU8(files["xl/_rels/workbook.xml.rels"]!)).not.toContain("calcChain");
    expect(strFromU8(files["[Content_Types].xml"]!)).not.toContain("calcChain");
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain("/xl/workbook.xml");
  });
});
