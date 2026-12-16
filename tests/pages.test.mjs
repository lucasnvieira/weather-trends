// Tests for the wiring between app/app.js and the two pages (app/index.html and app/pt/index.html).
// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { LAST_YEAR, loadApp, parseTags, read, syntheticWeather } from "./fake-dom.mjs";

const PAGES = ["app/index.html", "app/pt/index.html"];
const tags = Object.fromEntries(PAGES.map((p) => [p, parseTags(read(p))]));
const app = read("app/app.js");
const MAIN_SERIES = JSON.parse(app.match(/const MAIN_SERIES = (\[[^\]]*\]);/)[1]);

test("every id that app.js looks up exists on both pages", () => {
  const ids = [...app.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(ids.length >= 10);
  for (const p of PAGES) {
    const have = new Set(tags[p].map((t) => t.attrs.id).filter(Boolean));
    for (const id of ids) assert.ok(have.has(id), `${id} missing in ${p}`);
  }
});

test("both pages have the same ids in the same order (lang.js keeps the reading position by id)", () => {
  const [en, pt] = PAGES.map((p) => tags[p].map((t) => t.attrs.id).filter(Boolean));
  assert.deepEqual(pt, en);
  assert.equal(new Set(en).size, en.length, "duplicate id");
});

test("the 'show in the chart' buttons are valid and the same on both pages", () => {
  const slider = tags["app/index.html"].find((t) => t.attrs.id === "window");
  const [min, max] = [+slider.attrs.min, +slider.attrs.max];
  const lists = PAGES.map((p) => tags[p].filter((t) => "data-show" in t.attrs).map((t) => JSON.parse(t.attrs["data-show"])));
  assert.ok(lists[0].length >= 8);
  assert.deepEqual(lists[1], lists[0]);
  for (const s of lists[0]) {
    assert.ok(["change", "temp"].includes(s.mode), s.mode);
    assert.ok(Number.isInteger(s.window) && s.window >= min && s.window <= max, `window ${s.window}`);
    assert.ok(s.series.length >= 1 && s.series.every((n) => MAIN_SERIES.includes(n)), s.series.join());
    assert.ok(s.year >= 1854 && s.year <= LAST_YEAR, `year ${s.year}`);
  }
});

test("both pages load data.js, then app.js, then lang.js", () => {
  for (const p of PAGES) {
    const scripts = tags[p].filter((t) => t.tagName === "SCRIPT" && t.attrs.src).map((t) => t.attrs.src);
    assert.deepEqual(scripts, ["data.js", "app.js", "lang.js"].map((s) => (p.includes("/pt/") ? "../" + s : s)), p);
  }
});

test("the theme button switches the theme and the language link does not", () => {
  for (const page of PAGES) {
    const a = loadApp({ page, weather: syntheticWeather() });
    const button = a.elements.find((e) => e.tagName === "BUTTON" && e.classList.contains("tema"));
    const link = a.elements.find((e) => e.tagName === "A" && e.classList.contains("idioma"));
    const root = a.document.documentElement;
    link.dispatch("click");
    assert.equal(root.dataset.theme, undefined, `the language link changed the theme in ${page}`);
    button.dispatch("click");
    assert.equal(root.dataset.theme, "dark", page);
    assert.equal(a.storage.theme, "dark");
    button.dispatch("click");
    assert.equal(root.dataset.theme, "light", page);
  }
});
