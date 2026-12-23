// Numbers as people write them in Arabic and accounting files: Arabic digits, thousands separators.
import { describe, expect, it } from "vitest";
import { aggregateDataset, convertColumnType, filterDataset, makeDataset } from "../src/main/data/dataset";
import { datasetFromCsv } from "../src/main/data/ingest";

const csv = (s: string) => datasetFromCsv("t", new TextEncoder().encode(s));
const column = (...values: (string | number | null)[]) => makeDataset("t", "test", ["v"], values.map((v) => [v]));
const values = (...v: (string | number | null)[]) => column(...v).rows.map((r) => r.v);

describe("numbers in Arabic digits", () => {
  it("sums a column of an Arabic CSV", () => {
    const d = csv("المدينة,المبلغ\nالرياض,١٢٣\nجدة,٧٧٫٥\n");
    expect(aggregateDataset(d, [], [{ column: "المبلغ", fn: "sum", as: "total" }]).rows).toEqual([{ total: 200.5 }]);
  });
  it("reads Persian digits, Arabic separators, a minus sign and direction marks", () => {
    expect(values("۱۲۳", "١٬٢٣٤٫٥٠", "\u200f-٥", "\u2212٧")).toEqual([123, 1234.5, -5, -7]);
  });
  it("keeps ids with leading zeros and very long ids exactly as written", () => {
    expect(values("٠٥٠١٢٣٤٥٦٧", "٠٥٠٧٦٥٤٣٢١")).toEqual(["٠٥٠١٢٣٤٥٦٧", "٠٥٠٧٦٥٤٣٢١"]);
    expect(values("١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧٨٩")).toEqual(["١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧٨٩"]);
  });
  it("does not take a first row of Arabic numbers for a header", () => {
    expect(csv("١٠,٢٠\n٣٠,٤٠\n").rows).toHaveLength(2);
  });
  it("finds a number by a value typed in Arabic digits", () => {
    expect(filterDataset(column(5, 123), "v", "eq", "١٢٣").rows).toEqual([{ v: 123 }]);
  });
});

describe("thousands separators", () => {
  it("reads 1,234.50 as a number, also next to plain numbers", () => {
    const d = csv('item,amount\na,"1,234.50"\nb,"-1,000,000"\nc,950\n');
    expect(d.rows.map((r) => r.amount)).toEqual([1234.5, -1000000, 950]);
    expect(d.warnings).toEqual([]);
  });
  it("says so when a comma could also be a decimal comma", () => {
    const d = column("1,234", "2,500");
    expect(d.rows.map((r) => r.v)).toEqual([1234, 2500]);
    expect(d.warnings.join()).toMatch(/thousands separators: v/);
  });
  it("keeps such a column as text in a semicolon file, where a decimal comma is usual", () => {
    const d = csv("ware;gewicht\na;1,234\nb;2,500\n");
    expect(d.rows.map((r) => r.gewicht)).toEqual(["1,234", "2,500"]);
    expect(d.warnings.join()).toMatch(/kept as text.*gewicht/i);
    expect(csv('a;b\nx;1,234.50\ny;1,000\n').rows.map((r) => r.b)).toEqual([1234.5, 1000]);
  });
  it("leaves decimal commas, lists and wrong grouping as text", () => {
    for (const v of ["1,5", "0,234", "1,23,456", "1234,567", "1.234,50", "1,234,", "1,2,3"]) expect(values(v)).toEqual([v]);
  });
  it("converts text on request, and counts what is not a number", () => {
    const d = convertColumnType(column("1,234.50", "n/a", "٥"), "v", "number");
    expect(d.rows.map((r) => r.v)).toEqual([1234.5, null, 5]);
    expect(d.warnings.join()).toMatch(/1 values in v/);
  });
});
