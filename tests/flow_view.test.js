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
    battery_eta_seconds: 0.34 * 7600 / 812 * 3600,
    battery_remaining_wh: 0.59 * 7600,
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

test("charge eta is hidden when there is no max SoC, shown when max exists", () => {
  const { FlowView, container, document } = loadFlow();
  FlowView.mount(container);
  FlowView.render(sample({
    battery_w: -800,
    battery_soc_max: null,
    battery_eta_seconds: null,
    directions: { solar_to_inverter: true, battery: "charge", grid: "idle", inverter_to_house: true, inverter_to_aux: false },
  }));
  assert.equal(document.getElementById("flow-bat-eta").textContent, "");
  assert.ok(container.querySelector(".flow").classList.contains("bat-charge"));
  FlowView.render(sample({
    battery_w: -800,
    battery_soc_max: 100,
    battery_eta_seconds: 3600,
    directions: { solar_to_inverter: true, battery: "charge", grid: "idle", inverter_to_house: true, inverter_to_aux: false },
  }));
  assert.match(document.getElementById("flow-bat-eta").textContent, /hasta 100 %/);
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
