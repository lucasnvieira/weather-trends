// Minimal DOM for loading app/app.js in node:test, with no browser and no extra package.
// The elements come from the start tags of the real HTML page, in document order, so
// document.querySelector returns the same element a browser would for simple selectors.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const read = (rel) => readFileSync(ROOT + rel, "utf8");
// Last year on the x axis of the charts, as set in app.js.
export const LAST_YEAR = Number(read("app/app.js").match(/xMax: (\d{4})/)[1]);

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) if (k.startsWith("data-")) this.dataset[camel(k.slice(5))] = v;
    this.value = attrs.value ?? "";
    this.hidden = "hidden" in attrs;
    this._text = "";
    const classes = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
    this.classList = {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => ((force ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
    };
    this.lang = attrs.lang ?? "";
    this.clientWidth = 900;
    this.offsetHeight = 400;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { this.children.push(...cs); }
  prepend(...cs) { this.children.unshift(...cs); }
  replaceChildren(...cs) { this.children = [...cs]; }
  set textContent(t) { this._text = String(t); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent ?? "").join(""); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault() {}, ...event }); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 400, width: 900, height: 400 }; }
  scrollIntoView() {}
  createTHead() { const t = new FakeElement("thead"); t.insertRow = () => t.appendChild(new FakeElement("tr")); this.appendChild(t); return t; }
  createTBody() { const t = new FakeElement("tbody"); t.insertRow = () => t.appendChild(new FakeElement("tr")); this.appendChild(t); return t; }
  // All text below this element, for checks on what the page shows.
  get allText() { return this.textContent; }
}

// Start tags of an HTML page, in document order.
export function parseTags(htmlText) {
  const out = [];
  const tag = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  const attr = /([^\s=>]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const m of htmlText.matchAll(tag)) {
    const attrs = {};
    for (const a of m[2].matchAll(attr)) attrs[a[1]] = a[2] ?? a[3] ?? a[4] ?? "";
    out.push(new FakeElement(m[1], attrs));
  }
  return out;
}

// Simple selectors only: tag, .class, #id and [attr], combined; for "a b" only "b" is checked.
export function matches(el, selector) {
  const last = selector.trim().split(/\s+/).pop();
  const m = last.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[\w-]+\])*)$/);
  if (!m) throw new Error(`Selector not supported by the fake DOM: ${selector}`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const part of m[2].match(/[.#][\w-]+|\[[\w-]+\]/g) || []) {
    if (part[0] === "." && !el.classList.contains(part.slice(1))) return false;
    if (part[0] === "#" && el.attrs.id !== part.slice(1)) return false;
    if (part[0] === "[" && !(part.slice(1, -1) in el.attrs)) return false;
  }
  return true;
}

// Loads app/data.js-like data and app/app.js into a fresh context; returns { ctx, run, elements, document }.
export function loadApp({ page = "app/index.html", weather, storage = {} } = {}) {
  const elements = parseTags(read(page));
  const htmlEl = elements.find((e) => e.tagName === "HTML");
  const document = {
    documentElement: htmlEl,
    createElement: (t) => new FakeElement(t),
    createElementNS: (_, t) => new FakeElement(t),
    createTextNode: (t) => ({ textContent: String(t) }),
    getElementById: (id) => elements.find((e) => e.attrs.id === id) || null,
    querySelector: (s) => elements.find((e) => matches(e, s)) || null,
    querySelectorAll: (s) => elements.filter((e) => matches(e, s)),
  };
  const windowListeners = {};
  const ctx = {
    document,
    console,
    WEATHER: weather,
    innerWidth: 1200,
    innerHeight: 800,
    scrollY: 0,
    addEventListener: (type, fn) => (windowListeners[type] ||= []).push(fn),
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } },
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => fn(),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("app/app.js"), ctx, { filename: "app.js" });
  const run = (code) => vm.runInContext(code, ctx, { timeout: 2000 });
  return { ctx, run, elements, document, storage, windowListeners };
}

// Small synthetic dataset with the shape of window.WEATHER (no real data).
export function syntheticWeather() {
  const years = [];
  for (let y = 1850; y <= LAST_YEAR; y++) years.push(y);
  const series = (offset, end = LAST_YEAR) => {
    const ys = years.filter((y) => y <= end);
    return { country: null, cell: null, years: ys, temps: ys.map((y) => +(offset + (y >= 1901 ? (y - 1900) / 100 : 0)).toFixed(2)) };
  };
  return {
    series: {
      Global: series(8),
      Campinas: { ...series(20, 2020), country: "Brazil", cell: "23.31S-46.31W" },
      Guarulhos: { ...series(20, 2020), country: "Brazil", cell: "23.31S-46.31W" },
      Amsterdam: { ...series(9, 2020), country: "Netherlands", cell: "52.24N-5.26E" },
      Dublin: { ...series(8.5, 2020), country: "Ireland", cell: "53.84N-6.82W" },
    },
    brazil: [
      { city: "Campinas", state: "SP", latitude: -22.9, longitude: -47.06, cell: "23.31S-46.31W", min: 19.5, max: 21.4, avg: 20.2 },
      { city: "Guarulhos", state: "SP", latitude: -23.46, longitude: -46.53, cell: "23.31S-46.31W", min: 19.5, max: 21.4, avg: 20.2 },
    ],
    continents: [{ continent: "Asia", cities: 3 }, { continent: "Europe", cities: 2 }],
    cityCount: 5,
    cityNames: 4,
    countryCount: 4,
    duplicates: [{ city: "Springfield", country: "Canada" }, { city: "Springfield", country: "United States" }],
    brazilMap: { path: "M0,0L10,0L10,10Z", width: 446.4, height: 405, lon0: -74.5, lat1: 6, kx: 0.97030, scale: 10 },
  };
}
