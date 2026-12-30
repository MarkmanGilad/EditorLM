import assert from "node:assert/strict";
import test from "node:test";
import type { Anchor } from "../src/tagging/model.js";
import { locationOf, reference } from "../src/tagging/presentation.js";
import { setInterfaceLocale, getInterfaceLocale } from "../src/ui/interfaceLocale.js";

test("reading labels show logical Word locations in the interface language without changing evidence", t => {
  const before = getInterfaceLocale();
  t.after(() => setInterfaceLocale(before));
  function display(location: string) {
    const a = { text: "מלל", kind: "text", parts: [{ location, caveats: [] }] } as unknown as Anchor;
    const label = locationOf(a);
    assert.ok(reference(a, "sources/חומר.docx").endsWith(label));
    assert.equal(a.parts[0].location, location);
    return label;
  }
  setInterfaceLocale("he");
  assert.equal(display("paragraph[2]"), "פסקה 2");
  assert.equal(display("table[3]/row[1]/cell[7]/paragraph[2]"), "טבלה 3 · שורה 1 · תא 7 · פסקה 2");
  assert.equal(display("table[3]/foreign[2]"), "table[3]/foreign[2]");
  assert.equal(display("sheet[נתוני כיתה 3]"), "גיליון נתוני כיתה 3");
  assert.equal(display("sheet[table[3]]/row[12]"), "table[3] · שורה 12");
  setInterfaceLocale("en");
  assert.equal(display("paragraph[2]"), "Paragraph 2");
  assert.equal(display("paragraph[2]/visual[1]/textbox[1]/paragraph[1]"), "Paragraph 2 · Figure 1 · Text box 1 · Paragraph 1");
  assert.equal(display("page[7]"), "Page 7");
  assert.equal(display("slide[7]"), "Slide 7");
});
