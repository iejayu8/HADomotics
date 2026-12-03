"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const FLOW_JS = path.join(__dirname, "..", "hadomotics", "static", "energia", "js", "flow.js");

function createDom() {
  const byId = new Map();

  function matches(node, sel) {
    if (!sel) return false;
    if (sel === "svg") return node.tagName === "svg";
    if (sel.startsWith("#")) return node.id === sel.slice(1);
    if (sel.startsWith(".")) return node.classList.contains(sel.slice(1));
    return node.tagName === sel;
  }

  function walk(node, acc) {
    acc.push(node);
    for (const c of node.children) walk(c, acc);
    return acc;
  }

  class Node {
    constructor(name) {
      this.tagName = name;
      this.nodeName = name;
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.style = {};
      this._classes = new Set();
      this._text = "";
      this._id = "";
      const self = this;
      this.classList = {
        add(...xs) { xs.forEach((x) => self._classes.add(x)); },
        remove(...xs) { xs.forEach((x) => self._classes.delete(x)); },
        toggle(x, on) {
          if (on === undefined) {
            if (self._classes.has(x)) self._classes.delete(x); else self._classes.add(x);
          } else if (on) self._classes.add(x); else self._classes.delete(x);
        },
        contains(x) { return self._classes.has(x); },
      };
    }
    get id() { return this._id; }
    set id(v) {
      this._id = String(v || "");
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(" "); }
    set className(v) { this._classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = v == null ? "" : String(v); }
    set innerHTML(v) {
      this.children = [];
      this._text = "";
    }
    get innerHTML() { return this._text; }
    setAttribute(k, v) {
      const val = v == null ? "" : String(v);
      this.attrs[k] = val;
      if (k === "id") this.id = val;
      if (k === "class") this.className = val;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      if (c.id) byId.set(c.id, c);
      return c;
    }
    querySelector(sel) {
      const all = this.querySelectorAll(sel);
      return all[0] || null;
    }
    querySelectorAll(sel) {
      const parts = String(sel).trim().split(/\s+/);
      let pool = walk(this, []);
      for (const part of parts) {
        pool = pool.flatMap((n) => walk(n, []).filter((x) => x !== n || parts.length === 1)).filter((n) => matches(n, part));
        // Simpler: filter descendants (including self for first, descendants after)
      }
      // Re-do more carefully
      return this._queryAll(sel);
    }
    _queryAll(sel) {
      const tokens = String(sel).trim().split(/\s+/);
      let nodes = walk(this, []);
      const out = [];
      for (const n of walk(this, [])) {
        if (this._matchPath(n, tokens)) out.push(n);
      }
      return out;
    }
    _matchPath(node, tokens) {
      if (tokens.length === 1) return matches(node, tokens[0]);
      // descendant combinator: last token on node, previous on an ancestor
      if (!matches(node, tokens[tokens.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (cur && !matches(cur, tokens[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    closest(sel) {
      let n = this;
      while (n) {
        if (matches(n, sel)) return n;
        n = n.parentNode;
      }
      return null;
    }
    get ownerSVGElement() {
      let n = this;
      while (n) {
        if (n.tagName === "svg") return n;
        n = n.parentNode;
      }
      return null;
    }
  }

  const container = new Node("div");
  container.id = "flowHost";
  const document = {
    getElementById(id) { return byId.get(id) || null; },
    createElement(name) { return new Node(name); },
    createElementNS(_ns, name) { return new Node(name); },
    querySelector(sel) { return container.querySelector(sel); },
    querySelectorAll(sel) { return container.querySelectorAll(sel); },
  };
  return { Node, container, document, byId };
}

function loadFlow() {
  const { container, document } = createDom();
  const sandbox = {
    console, document, window: {},
  };
  sandbox.window = sandbox;
  sandbox.window.document = document;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(FLOW_JS, "utf8"), sandbox);
  return { FlowView: sandbox.window.FlowView, container, document, sandbox };
}

function sample(over = {}) {
  return Object.assign({
    solar_w: 2400,
    pv: [
      { power_w: 900 },
      { power_w: 800 },
      { power_w: 700 },
    ],
    solar_daily_kwh: 12.4,
    battery_w: 812,
    battery_soc: 59,
    battery_soc_min: 25,
    battery_soc_max: null,
    battery_eta_seconds: 0.34 * 8200 / 812 * 3600,
    battery_remaining_wh: 0.59 * 8200,
    inverter_w: 1012,
    grid_w: 20,
    grid_connected: true,
    grid_daily_import_kwh: 6.9,
    grid_daily_export_kwh: 6,
    house_w: 1012,
    load_daily_kwh: 15.9,
    aux_w: 0,
    aux_vehicle_connected: false,
    aux_daily_kwh: 0,
    directions: {
      solar_to_inverter: true,
      battery: "discharge",
      grid: "import",
      inverter_to_house: true,
      inverter_to_aux: false,
    },
    colours: {
      solar: "#e0af29",
      battery_charge: "#2d8721",
      battery_discharge: "#9b2c2c",
      grid: "#5c5757",
      grid_export: "#11af0e",
      grid_off: "#000000",
      house: "#b7b3b3",
      aux: "#00b54b",
    },
  }, over);
}

test("fmtEta and power formatters", () => {
  const { FlowView } = loadFlow();
  assert.equal(FlowView.fmtEta(null), null);
  assert.equal(FlowView.fmtEta(0), "0 min");
  assert.equal(FlowView.fmtEta(30), "< 1 min");
  assert.equal(FlowView.fmtEta(120), "2 min");
  assert.equal(FlowView.fmtEta(3660), "1 h 1 min");
  assert.equal(FlowView.fmtW(2400), "2.40 kW");
  assert.equal(FlowView.fmtKwh(12.4), "12.4 kWh");
});

test("flow has one production block, no V/A or inverter extras, battery fill and discharge eta", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  FlowView.render(sample());
  assert.ok(document.getElementById("node-solar-block"));
  assert.equal(document.getElementById("node-pv1") != null, true);
  assert.equal(document.getElementById("node-pv2") != null, true);
  assert.equal(document.getElementById("node-pv3") != null, true);
  assert.equal(document.getElementById("flow-pv1-vi"), null);
  assert.equal(document.getElementById("flow-inv-state"), null);
  assert.equal(document.getElementById("flow-inv-elec"), null);
  assert.equal(document.getElementById("flow-autarky"), null);
  assert.equal(document.getElementById("flow-bat-soc"), null);
  assert.equal(document.getElementById("flow-bat-state"), null);
  assert.equal(document.getElementById("flow-bat-daily"), null);
  assert.equal(document.getElementById("flow-grid-dir"), null);
  assert.equal(document.getElementById("flow-grid-link"), null);
  const fill = document.getElementById("batFillRect");
  assert.ok(Number(fill.getAttribute("height")) > 0);
  assert.match(document.getElementById("flow-bat-left").textContent, /kWh/);
  assert.match(document.getElementById("flow-bat-eta").textContent, /hasta 25 %/);
  assert.equal(document.getElementById("node-aux").getAttribute("visibility"), "hidden");
  assert.ok(container.querySelector(".flow").classList.contains("bat-discharge"));
  assert.equal(container.querySelector(".flow").classList.contains("car-visible"), false);
});

test("charge eta is always shown, defaulting the target to 100 % when max SoC is missing", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  FlowView.render(sample({
    battery_w: -800,
    battery_soc_max: null,
    battery_eta_seconds: 3600,
    directions: { solar_to_inverter: true, battery: "charge", grid: "idle", inverter_to_house: true, inverter_to_aux: false },
  }));
  assert.match(document.getElementById("flow-bat-eta").textContent, /hasta 100 %/);
  assert.ok(container.querySelector(".flow").classList.contains("bat-charge"));
  FlowView.render(sample({
    battery_w: -800,
    battery_soc_max: 90,
    battery_eta_seconds: 1800,
    directions: { solar_to_inverter: true, battery: "charge", grid: "idle", inverter_to_house: true, inverter_to_aux: false },
  }));
  assert.match(document.getElementById("flow-bat-eta").textContent, /hasta 90 %/);
});

test("grid is crossed out when absent and the car appears only when the charger reports a vehicle", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  FlowView.render(sample({ grid_connected: false, directions: { solar_to_inverter: false, battery: "discharge", grid: "idle", inverter_to_house: true, inverter_to_aux: false } }));
  assert.equal(document.getElementById("grid-absent").getAttribute("visibility"), "visible");
  assert.ok(container.querySelector(".flow").classList.contains("grid-absent"));

  FlowView.render(sample({ aux_vehicle_connected: true, aux_w: 3100, aux_daily_kwh: 1.7, directions: { solar_to_inverter: true, battery: "idle", grid: "idle", inverter_to_house: true, inverter_to_aux: true } }));
  assert.equal(document.getElementById("node-aux").getAttribute("visibility"), "visible");
  assert.ok(container.querySelector(".flow").classList.contains("car-visible"));
  assert.match(document.getElementById("flow-aux-w").textContent, /kW|W/);
  assert.match(document.getElementById("flow-aux-daily").textContent, /Hoy/);
});


function plateBox(document, id) {
  const n = document.getElementById(id);
  return {
    x: Number(n.getAttribute("x")),
    y: Number(n.getAttribute("y")),
    w: Number(n.getAttribute("width")),
    h: Number(n.getAttribute("height")),
  };
}

function pathPoints(d) {
  const nums = [];
  const re = /([MLHVC])\s*(-?[\d.]+(?:\s*,?\s*-?[\d.]+)*)/g;
  let m, x = 0, y = 0;
  const pts = [];
  while ((m = re.exec(String(d || "")))) {
    const cmd = m[1];
    const vals = m[2].trim().split(/[\s,]+/).map(Number);
    if (cmd === "M" || cmd === "L") { x = vals[0]; y = vals[1]; }
    else if (cmd === "H") { x = vals[0]; }
    else if (cmd === "V") { y = vals[0]; }
    else if (cmd === "C") { x = vals[4]; y = vals[5]; }
    pts.push({ x, y });
  }
  return pts;
}

function onPlateEdge(pt, box, tol = 1.5) {
  const inX = pt.x >= box.x - tol && pt.x <= box.x + box.w + tol;
  const inY = pt.y >= box.y - tol && pt.y <= box.y + box.h + tol;
  const onV = Math.abs(pt.x - box.x) <= tol || Math.abs(pt.x - (box.x + box.w)) <= tol;
  const onH = Math.abs(pt.y - box.y) <= tol || Math.abs(pt.y - (box.y + box.h)) <= tol;
  return inX && inY && (onV || onH);
}

function setSize(container, document, w, h) {
  const wrap = document.getElementById("powerFlow") || container.querySelector(".flow");
  wrap.clientWidth = w;
  wrap.clientHeight = h;
  return wrap;
}

function assertGlyphCentered(document, FlowView, glyphId, plateId) {
  const plate = plateBox(document, plateId);
  const b = FlowView.glyphBounds[glyphId];
  const tr = document.getElementById(glyphId).getAttribute("transform") || "";
  const m = /translate\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/.exec(tr);
  assert.ok(m, `${glyphId} has a translate`);
  const tx = Number(m[1]), ty = Number(m[2]);
  const expX = plate.x + (plate.w - b.w) / 2 - b.x;
  const expY = plate.y + (plate.h - b.h) / 2 - b.y;
  assert.ok(Math.abs(tx - expX) < 0.6, `${glyphId} x ${tx} vs ${expX}`);
  assert.ok(Math.abs(ty - expY) < 0.6, `${glyphId} y ${ty} vs ${expY}`);
}

function assertLinesJoin(document, pairs) {
  for (const [lineId, aId, bId] of pairs) {
    const pts = pathPoints(document.getElementById(lineId).getAttribute("d"));
    assert.ok(pts.length >= 2, `${lineId} has a path`);
    const start = pts[0], end = pts[pts.length - 1];
    const a = plateBox(document, aId);
    const b = plateBox(document, bId);
    assert.ok(onPlateEdge(start, a), `${lineId} start ${JSON.stringify(start)} must sit on ${aId} ${JSON.stringify(a)}`);
    assert.ok(onPlateEdge(end, b), `${lineId} end ${JSON.stringify(end)} must sit on ${bId} ${JSON.stringify(b)}`);
  }
}

const NODE_PAIRS = [
  ["line-solar", "plate-solar", "plate-inv"],
  ["line-bat", "plate-bat", "plate-inv"],
  ["line-grid", "plate-inv", "plate-grid"],
  ["line-house", "plate-inv", "plate-house"],
];

const GLYPHS = [
  ["glyph-bat", "plate-bat"],
  ["glyph-inv", "plate-inv"],
  ["glyph-grid", "plate-grid"],
  ["glyph-house", "plate-house"],
  ["glyph-car", "plate-aux"],
];

test("wide layout (desktop, tablet, landscape phone) joins every node and centres the drawings", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  for (const [w, h] of [[1440, 900], [1024, 768], [844, 390]]) {
    setSize(container, document, w, h);
    FlowView.layout(false);
    assert.equal(document.querySelector("svg").getAttribute("viewBox"), "0 0 1000 700");
    assertLinesJoin(document, NODE_PAIRS);
    GLYPHS.slice(0, 4).forEach(([g, p]) => assertGlyphCentered(document, FlowView, g, p));
    // Without a car, the house sits under the inverter, not shifted to the left.
    const house = plateBox(document, "plate-house");
    const inv = plateBox(document, "plate-inv");
    assert.ok(Math.abs((house.x + house.w / 2) - (inv.x + inv.w / 2)) < 1);
    FlowView.layout(true);
    assertLinesJoin(document, NODE_PAIRS.concat([["line-aux", "plate-inv", "plate-aux"]]));
    GLYPHS.forEach(([g, p]) => assertGlyphCentered(document, FlowView, g, p));
    assert.equal(document.getElementById("line-aux").getAttribute("visibility"), "visible");
  }
});

test("portrait phone layout joins grid and house to the inverter and centres every drawing", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  setSize(container, document, 390, 844);
  assert.equal(FlowView.isPortrait(), true);
  FlowView.layout(false);
  assert.equal(document.querySelector("svg").getAttribute("viewBox"), "0 0 1000 936");
  const inv = plateBox(document, "plate-inv");
  const grid = plateBox(document, "plate-grid");
  const house = plateBox(document, "plate-house");
  const bat = plateBox(document, "plate-bat");
  // 2×2: battery | inverter / grid | house
  assert.ok(grid.y > inv.y + inv.h - 1, "grid is under the mid row");
  assert.ok(house.y > inv.y + inv.h - 1, "house is under the mid row");
  assert.ok(Math.abs(house.x - inv.x) < 1, "house stays in the inverter column");
  assert.ok(Math.abs(grid.x - bat.x) < 1, "grid stays in the battery column");
  assertLinesJoin(document, NODE_PAIRS);
  GLYPHS.slice(0, 4).forEach(([g, p]) => assertGlyphCentered(document, FlowView, g, p));
  // Group transforms must stay identity so line coordinates match the plates.
  for (const id of ["node-mid", "node-low", "node-house", "node-aux", "plate-grid"]) {
    const tr = document.getElementById(id).getAttribute("transform") || "";
    assert.ok(tr === "" || tr === "translate(0,0)", id + " transform " + tr);
  }
  FlowView.layout(true);
  assert.equal(document.querySelector("svg").getAttribute("viewBox"), "0 0 1000 1226");
  assertLinesJoin(document, NODE_PAIRS.concat([["line-aux", "plate-inv", "plate-aux"]]));
  GLYPHS.forEach(([g, p]) => assertGlyphCentered(document, FlowView, g, p));
});
