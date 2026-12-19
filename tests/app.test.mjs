// Tests for the calculations in app/app.js: the numbers the page shows (tiles, table, captions).
// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadApp, syntheticWeather, read, LAST_YEAR } from "./fake-dom.mjs";

const en = loadApp({ weather: syntheticWeather() });
const pt = loadApp({ page: "app/pt/index.html", weather: syntheticWeather() });
const run = en.run;
const mapOf = (pairs) => `new Map(${JSON.stringify(pairs)})`;

test("baseline averages only the years of 1854–1900 that exist", () => {
  assert.equal(run(`baseline(${mapOf([[1853, 100], [1854, 1], [1900, 3], [1901, 100]])})`), 2);
});

test("periodMean skips missing years and gives NaN when there is none", () => {
  assert.equal(run(`periodMean(${mapOf([[1991, 1], [1993, 2], [2021, 9]])}, 1991, 2020)`), 1.5);
  assert.ok(Number.isNaN(run(`periodMean(${mapOf([[1950, 1]])}, 1991, 2020)`)));
});

test("movingAverage needs every year of the window and ignores years before start", () => {
  const map = mapOf([[1852, 100], [1853, 100], [1854, 1], [1855, 2], [1856, 3], [1858, 5], [1859, 6], [1860, 7]]);
  const out = run(`movingAverage(${map}, 3, 1854)`);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), [[1856, 2], [1860, 6]]);
});

test("movingAverage with a window of 1 returns the yearly values from start", () => {
  const out = run(`movingAverage(${mapOf([[1853, 9], [1855, 2], [1854, 1]])}, 1, 1854)`);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), [[1854, 1], [1855, 2]]);
});

test("niceTicks picks a round step and covers the range", () => {
  const { ticks, step } = run("niceTicks(0, 1, 5)");
  assert.equal(step, 0.2);
  assert.deepEqual([...ticks], [0, 0.2, 0.4, 0.6, 0.8, 1]);
  const neg = run("niceTicks(-0.37, 2.41, 6)");
  assert.equal(neg.step, 0.5);
  assert.deepEqual([...neg.ticks], [0, 0.5, 1, 1.5, 2]);
});

test("fmt uses a real minus sign, and a decimal comma in Portuguese", () => {
  assert.equal(run("fmt(-1.234, 2)"), "−1.23");
  assert.equal(run("fmtSigned(1.5, 2)"), "+1.50");
  assert.equal(run("fmtSigned(0, 2)"), "0.00");
  assert.equal(pt.run("fmt(-1.234, 2)"), "−1,23");
  assert.equal(pt.run("fmtSigned(1.5, 2)"), "+1,50");
});

test("seriesPoints in change mode subtracts the series' own 1854–1900 average", () => {
  // Synthetic Global: 8 °C up to 1900, then +0.01 °C a year.
  const pts = run(`seriesPoints("Global", "change", 1)`);
  const last = pts[pts.length - 1];
  assert.equal(last[0], LAST_YEAR);
  assert.ok(Math.abs(last[1] - (LAST_YEAR - 1900) / 100) < 1e-9);
  assert.equal(pts[0][0], 1854);
});

test("the page renders tiles, the decade table and the Brazil caption", () => {
  const tiles = en.document.getElementById("tiles").children.map((t) => t.textContent);
  assert.deepEqual(tiles, ["Campinas+1.05 °C", "Amsterdam+1.05 °C", "Dublin+1.06 °C", "Global (land)+1.05 °C"]);
  const table = en.document.getElementById("trend-table").children[0];
  assert.equal(table.children[2].children.length, 5); // 1970s to 2010s
  assert.match(en.document.getElementById("brazil-caption").textContent, /Same series as Guarulhos/);
  assert.match(pt.document.getElementById("tiles").children[0].textContent, /^Campinas\+1,05 °C$/);
});

test("the README findings match what the page computes from app/data.js", () => {
  const ctx = {};
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("app/data.js"), ctx);
  const real = loadApp({ weather: ctx.WEATHER });
  const readme = read("README.md");
  for (const [name, label] of [["Amsterdam", "Amsterdam"], ["Global", "Global \\(land\\)"], ["Campinas", "Campinas"], ["Dublin", "Dublin"]]) {
    const row = readme.match(new RegExp(`^\\| ${label} \\| ([\\d.]+) °C \\| ([\\d.]+) °C \\| \\+([\\d.]+) °C \\|$`, "m"));
    assert.ok(row, `README row for ${name}`);
    const [base, recent, change] = real.run(`(() => { const m = yearMap("${name}"); const b = baseline(m), r = periodMean(m, 1991, 2020); return [b, r, r - b].map((v) => v.toFixed(2)); })()`);
    assert.deepEqual([base, recent, change], [row[1], row[2], row[3]], name);
  }
  const [, year, hottest] = readme.match(/(\d{4}) was the hottest year in the record, ([\d.]+) °C above 1854–1900/);
  assert.equal(real.run(`(() => { const m = yearMap("Global"); return (m.get(${year}) - baseline(m)).toFixed(2); })()`), hottest);
});

test("niceTicks and lineChart handle a flat range instead of looping forever", () => {
  // A zero step used to keep the tick loop running; the timeout turns a hang into a failure.
  const { ticks, step } = vm.runInContext("niceTicks(5, 5, 6)", en.ctx, { timeout: 300 });
  assert.ok(step > 0);
  assert.ok(ticks.length >= 2 && ticks[0] <= 5 && ticks[ticks.length - 1] >= 5);
  const d = vm.runInContext(`(() => {
    const box = document.createElement("div");
    lineChart(box, { series: [{ name: "x", label: "x", cls: "c", endLabel: true, points: [[2000, 5], [2001, 5]] }],
      unit: "°C", zeroLine: false, xMin: 1854, xMax: 2020 });
    return box.children[0].children.find((c) => c.attrs.class === "serie c").attrs.d;
  })()`, en.ctx, { timeout: 300 });
  assert.ok(!d.includes("NaN"), d);
});
