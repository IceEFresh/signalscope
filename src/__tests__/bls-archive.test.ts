import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blsArchiveRows, blsMonthGaps, BLS_INDEX_URL } from "@/lib/harvester/bls-archive";
import { parseMacroCalendar } from "@/lib/harvester/macro-calendar";

const html = readFileSync(join(__dirname, "fixtures/macro/bls-empsit-index-sample.html"), "utf8");

describe("23b BLS archived-release dates", () => {
  it("reads the release date from the file name, one row per date (PDF preferred), in the window, other kinds and bad dates ignored", () => {
    const rows = blsArchiveRows(html, "empsit", "2016-11-01", "2021-10-31");
    expect(rows).toEqual([
      { event: "NFP", date: "2016-11-04", time: "08:30", source: "https://www.bls.gov/news.release/archives/empsit_11042016.pdf" },
      { event: "NFP", date: "2016-12-02", time: "08:30", source: "https://www.bls.gov/news.release/archives/empsit_12022016.htm" },
      { event: "NFP", date: "2017-01-06", time: "08:30", source: "https://www.bls.gov/news.release/archives/empsit_01062017.pdf" },
      { event: "NFP", date: "2021-10-08", time: "08:30", source: "https://www.bls.gov/news.release/archives/empsit_10082021.pdf" },
    ]);
    expect(blsArchiveRows(html, "cpi", "2021-11-01", "2021-11-30").map((r) => r.date)).toEqual(["2021-11-10"]);
  });

  it("rows pass the calendar's own validation (official source, 08:30 is out-of-hours)", () => {
    const rows = blsArchiveRows(html, "empsit", "2016-11-01", "2021-10-31");
    const parsed = parseMacroCalendar({ events: rows });
    expect(parsed).toHaveLength(rows.length);
    expect(parsed.every((e) => e.outOfHours)).toBe(true);
  });

  it("month gaps: months with no release and months with more than one", () => {
    const rows = blsArchiveRows(html, "empsit", "2016-11-01", "2017-02-28");
    expect(blsMonthGaps(rows, "2016-11-01", "2017-02-28")).toEqual({ missing: ["2017-02"], multiple: [] });
    expect(blsMonthGaps([...rows, { ...rows[0], date: "2016-11-18" }], "2016-11-01", "2016-11-30").multiple).toEqual(["2016-11"]);
    expect(BLS_INDEX_URL("cpi")).toBe("https://www.bls.gov/bls/news-release/cpi.htm");
  });
});
