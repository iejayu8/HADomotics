"use strict";
// Comprueba que el port JS de build_flow (3.9.1) da lo mismo que hadomotics/energy.py:
// SoC mín./máx., tiempo hasta el límite, vehículo en el cargador y prioridad de capacidad.
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const energy = require("../src/energy/flow.js");

const ADDON = path.resolve(__dirname, "../../hadomotics");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/energy_states.json"), "utf8"));

/** energy.build_flow en Python con un DATA_DIR temporal (opciones del add-on y de Ajustes). */
function python(states, map, ui, addon) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hd-parity-"));
  try {
    if (ui) fs.writeFileSync(path.join(dir, "energy_options.json"), JSON.stringify(ui));
    if (addon) fs.writeFileSync(path.join(dir, "options.json"), JSON.stringify(addon));
    const code = `import json,sys; sys.path.insert(0, ${JSON.stringify(ADDON)})
import energy
d=json.load(sys.stdin)
print(json.dumps(energy.build_flow(d['states'], d['map'])))`;
    return JSON.parse(execFileSync("python3", ["-c", code], { input: JSON.stringify({ states, map }), env: Object.assign({}, process.env, { DATA_DIR: dir }) }).toString());
  } catch (e) {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function close(a, b, p) {
  if (typeof a === "number" && typeof b === "number") return assert.ok(Math.abs(a - b) < 1e-9, `${p}: ${a} vs ${b}`);
  if (b && typeof b === "object") { assert.ok(a && typeof a === "object", `${p}: falta en JS`); Object.keys(b).forEach((k) => close(a[k], b[k], `${p}.${k}`)); return; }
  assert.strictEqual(a === undefined ? null : a, b, p);
}

const st = (v, u) => ({ state: v, attributes: u ? { unit_of_measurement: u } : {} });

test("build_flow JS == energy.py (mapa real del add-on y estados de ejemplo)", (t) => {
  const map = JSON.parse(fs.readFileSync(path.join(ADDON, "energy_map.json"), "utf8"));
  const py = python(fixture, map);
  if (!py) return t.skip("python3/flask no disponible");
  close(energy.buildFlow(fixture, map), py, "flow");
});

test("build_flow JS == energy.py con valores raros (kW, sin unidad, unavailable)", (t) => {
  const map = { flow: { entities: { grid_power: "sensor.g", pv_power: "sensor.s", battery_power: "sensor.b", battery_soc: "sensor.soc", inverter_power: "sensor.i", aux_power: "sensor.a", grid_connected: "binary_sensor.gc" } } };
  const cases = [
    { "sensor.g": st("1.5"), "sensor.s": st("2", "kW"), "sensor.b": st("-300", "W"), "sensor.soc": st("55"), "sensor.i": st("900", "W"), "sensor.a": st("unavailable"), "binary_sensor.gc": st("on") },
    { "sensor.g": st("-250", "W"), "sensor.s": st("unknown"), "sensor.b": st("0.5"), "sensor.i": st("abc"), "binary_sensor.gc": st("off") },
  ];
  for (const c of cases) {
    const py = python(c, map);
    if (!py) return t.skip("python3/flask no disponible");
    close(energy.buildFlow(c, map), py, "flow");
  }
});

test("3.9.1: SoC mín./máx., tiempo hasta el límite y vehículo (estado OCPP o potencia)", (t) => {
  const map = { flow: { entities: {
    pv_power: "sensor.s", pv1_power: "sensor.p1", pv2_power: "sensor.p2", battery_power: "sensor.b", battery_soc: "sensor.soc",
    battery_soc_min: "number.min", battery_soc_max: "number.max", inverter_power: "sensor.i", aux_power: "sensor.a", aux_status: "sensor.as",
    grid_power: "sensor.g", pv_daily: "sensor.pvd", grid_export_daily: "sensor.ged",
  } } };
  const base = { "sensor.s": st("3200", "W"), "sensor.p1": st("1800", "W"), "sensor.p2": st("1400", "W"), "sensor.i": st("2100", "W"), "sensor.g": st("-400", "W"), "sensor.pvd": st("12.5", "kWh"), "sensor.ged": st("3.1", "kWh") };
  const cases = [
    Object.assign({}, base, { "sensor.b": st("-1500", "W"), "sensor.soc": st("60"), "number.min": st("20"), "number.max": st("95"), "sensor.a": st("7200", "W"), "sensor.as": st("Charging") }),
    Object.assign({}, base, { "sensor.b": st("900", "W"), "sensor.soc": st("40"), "number.min": st("25"), "sensor.a": st("0", "W"), "sensor.as": st("Available") }),
    Object.assign({}, base, { "sensor.b": st("900", "W"), "sensor.soc": st("40"), "sensor.a": st("0", "W"), "sensor.as": st("SuspendedEV") }),
    Object.assign({}, base, { "sensor.b": st("-2000", "W"), "sensor.soc": st("100"), "sensor.a": st("1500", "W") }),
    Object.assign({}, base, { "sensor.b": st("1200", "W"), "sensor.soc": st("50"), "sensor.a": st("unavailable"), "sensor.as": st("unknown") }),
  ];
  for (const c of cases) {
    const py = python(c, map);
    if (!py) return t.skip("python3/flask no disponible");
    close(energy.buildFlow(c, map), py, "flow");
  }
});

test("3.9.1: prioridad de capacidad Ajustes > opción > sensor > mapa > 8200", (t) => {
  const ents = { battery_power: "sensor.b", battery_soc: "sensor.soc" };
  const live = { "sensor.b": st("800", "W"), "sensor.soc": st("70") };
  const withSensor = Object.assign({ "sensor.inverter_battery_capacity": st("8.2", "kWh") }, live);
  const cases = [
    { states: live, map: { flow: { entities: ents } }, ui: null, addon: null },
    { states: live, map: { flow: { entities: ents, battery_capacity_wh: 7600 } }, ui: null, addon: null },
    { states: withSensor, map: { flow: { entities: ents, battery_capacity_wh: 7600 } }, ui: null, addon: null },
    { states: withSensor, map: { flow: { entities: ents } }, ui: null, addon: { battery_capacity_wh: 9000 } },
    { states: withSensor, map: { flow: { entities: ents } }, ui: { battery_capacity_wh: 10000 }, addon: { battery_capacity_wh: 9000 } },
    { states: withSensor, map: { flow: { entities: ents } }, ui: { battery_capacity_wh: 0 }, addon: { battery_capacity_wh: 9000 } },
    { states: live, map: { flow: { entities: ents } }, ui: null, addon: { battery_capacity_wh: 0 } },
  ];
  for (const c of cases) {
    const py = python(c.states, c.map, c.ui, c.addon);
    if (!py) return t.skip("python3/flask no disponible");
    const js = energy.buildFlow(c.states, c.map, { ui: c.ui || {}, addon: c.addon || {} });
    close(js, py, "flow");
    assert.strictEqual(js.battery_capacity_source, py.battery_capacity_source);
  }
});

test("vehicleConnected: estados OCPP del mapeador Tuya (Charging, Available…)", () => {
  assert.strictEqual(energy.vehicleConnected("Charging", 0), true);
  assert.strictEqual(energy.vehicleConnected("SuspendedEV", 0), true);
  assert.strictEqual(energy.vehicleConnected("Available", 7000), false);
  assert.strictEqual(energy.vehicleConnected(null, 50), true);
  assert.strictEqual(energy.vehicleConnected(null, 0.5), false);
});

test("buildEnergyMap: sin capacidad elegida no inventa 7600; los ajustes ganan a los valores demo", () => {
  const m = energy.buildEnergyMap({ energy: { pv_power: "sensor.mio", grid_power: null } }, {}, { defaults: { pv_power: "sensor.demo", grid_power: "sensor.demo_red", battery_capacity_wh: 8200 } });
  assert.strictEqual(m.flow.entities.pv_power, "sensor.mio");
  assert.strictEqual(m.flow.entities.grid_power, "sensor.demo_red");
  assert.strictEqual(m.flow.battery_capacity_wh, 8200);
  const n = energy.buildEnergyMap({ energy: { grid_power: "sensor.g" } }, {});
  assert.strictEqual(n.flow.battery_capacity_wh, undefined);
  assert.deepStrictEqual(energy.resolveBatteryCapacity({}, n, {}, {}), [8200, "default"]);
});
