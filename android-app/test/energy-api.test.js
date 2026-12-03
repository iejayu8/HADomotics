"use strict";
// 0.2.0: Flujo 3.9.1 con inversor simulado (demo), Factura, opciones de Energía,
// iconos redondo/cuadrado y electrodomésticos sobre la API local.
const test = require("node:test");
const assert = require("node:assert");
const { MemoryStore, SecureStore } = require("../src/core/store.js");
const { Hub } = require("../src/backend/hub.js");
const { createApi } = require("../src/backend/api.js");
const { MockTuyaServer } = require("../src/tuya/mock-server.js");

const NOW = Date.parse("2026-12-03T13:15:00+01:00");

async function setup(mode) {
  const now = NOW;
  const store = new MemoryStore();
  const secure = new SecureStore(null);
  const server = new MockTuyaServer({ now: () => now });
  class FixedMock { constructor() { return server; } }
  const hub = new Hub({ store, secure, http: server.handler(), now: () => now, notify: async () => {}, MockServer: FixedMock, native: { configure: async () => {} } });
  await hub.init();
  const api = createApi({ hub, store, secure, now: () => now });
  const call = (method, path, body, query) => api.handle({ method, path, body, query });
  if (mode === "demo") await call("POST", "/api/standalone/demo", { enabled: true });
  return { hub, call, store };
}

test("demo: inversor simulado en el Flujo (PV1-3, batería con SoC mínimo, coche, ETA)", async () => {
  const { call, hub } = await setup("demo");
  const map = (await call("GET", "/api/energy/map")).body;
  assert.strictEqual(map.flow.entities.pv_power, "sensor.demo_inversor_produccion");
  assert.strictEqual(map.flow.entities.aux_status, "sensor.cargador_coche_estado");
  const f = (await call("GET", "/api/energy/flow")).body;
  assert.ok(f.solar_w > 0, "a mediodía hay producción");
  assert.strictEqual(f.pv.length, 3);
  assert.strictEqual(f.battery_soc_min, 25);
  assert.strictEqual(f.battery_capacity_wh, 8200);
  assert.strictEqual(f.aux_vehicle_connected, true);
  assert.ok(f.house_w >= 0);
  assert.ok(hub.getState("sensor.demo_inversor_produccion").attributes.friendly_name.includes("demo"));
});

test("demo: sin inversor simulado si eliges tus propios sensores de potencia", async () => {
  const { call, hub } = await setup("demo");
  await call("PUT", "/api/standalone/settings", { energy: { grid_power: "sensor.contador_general_phase_a_potencia" } });
  assert.strictEqual(hub.getState("sensor.demo_inversor_produccion"), null);
  assert.strictEqual((await call("GET", "/api/energy/map")).body.flow.entities.inverter_power, "sensor.hd_consumo_casa");
});

test("Factura en demo: histórico simulado, marcado como tal, con meses y score", async () => {
  const { call } = await setup("demo");
  const r = await call("GET", "/api/energy/tariffs", null, {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.demo, true);
  assert.match(r.body.note, /simulado/);
  assert.strictEqual(r.body.year, 2026);
  assert.strictEqual(r.body.month, 12);
  assert.ok(r.body.months.length >= 16);
  assert.ok(r.body.eur.total > 0);
  const nov = await call("GET", "/api/energy/tariffs", null, { year: "2026", month: "11" });
  assert.strictEqual(nov.body.month, 11);
  assert.strictEqual(nov.body.eur.projected, null);
  assert.strictEqual((await call("GET", "/api/energy/tariffs", null, { year: "2026", month: "13" })).status, 400);
});

test("Factura con Tuya: no hay histórico horario -> aviso y ninguna cifra", async () => {
  const { call, hub } = await setup();
  await call("POST", "/api/standalone/credentials", { access_id: "abcdefghij1234567890", access_secret: "s".repeat(32), region: "eu" });
  assert.strictEqual(hub.settings.mode, "tuya");
  const r = await call("GET", "/api/energy/tariffs", null, {});
  assert.strictEqual(r.body.ok, false);
  assert.match(r.body.error, /histórico horario/);
  assert.strictEqual(r.body.eur, undefined);
  assert.strictEqual(r.body.kwh, undefined);
});

test("opciones de Energía: capacidad y tarifa se guardan, se validan y cambian el Flujo y la Factura", async () => {
  const { call } = await setup("demo");
  const o = (await call("GET", "/api/energy/options")).body;
  assert.strictEqual(o.battery_capacity_source, "map");
  assert.strictEqual(o.tariff.price_punta, o.tariff_defaults.price_punta);
  assert.strictEqual((await call("PUT", "/api/energy/options", { battery_capacity_wh: -1 })).status, 400);
  assert.strictEqual((await call("PUT", "/api/energy/options", { tariff_price_punta: 99 })).status, 400);
  const before = (await call("GET", "/api/energy/tariffs", null, { year: "2026", month: "11" })).body;
  const put = await call("PUT", "/api/energy/options", { battery_capacity_wh: 10000, tariff_price_punta: 0.3 });
  assert.strictEqual(put.body.ok, true);
  assert.strictEqual(put.body.battery_capacity_source, "ui");
  assert.strictEqual(put.body.ui_tariff.tariff_price_punta, 0.3);
  assert.strictEqual((await call("GET", "/api/energy/flow")).body.battery_capacity_wh, 10000);
  const after = (await call("GET", "/api/energy/tariffs", null, { year: "2026", month: "11" })).body;
  assert.ok(after.eur.total > before.eur.total);
  await call("PUT", "/api/energy/options", { tariff_price_punta: null });
  assert.strictEqual((await call("GET", "/api/energy/options")).body.ui_tariff.tariff_price_punta, undefined);
});

test("elementos: icon_shape redondo/cuadrado, svg_icon, fuera del plano y electrodomésticos", async () => {
  const { call } = await setup("demo");
  const a = (await call("POST", "/api/floors/planta_baja/elements", { type: "light", entity_id: "light.luz_salon", icon_shape: "square", outside: true })).body;
  assert.strictEqual(a.icon_shape, "square");
  assert.strictEqual(a.outside, true);
  const b = (await call("PUT", `/api/floors/planta_baja/elements/${a.id}`, { icon_shape: "triangle" })).body;
  assert.strictEqual(b.icon_shape, "round");
  const types = (await call("GET", "/api/appliances/types")).body;
  assert.ok(types.kinds.fridge && types.kinds.vacuum);
  const role = Object.keys(types.kinds.fridge.roles)[0];
  const dom = types.kinds.fridge.roles[role].domain;
  const fr = (await call("POST", "/api/floors/planta_baja/elements", { type: "fridge", entity_id: "sensor.x", appliance_entities: { [role]: `${dom}.nevera`, bogus: "light.x" } })).body;
  assert.deepStrictEqual(fr.appliance_entities, { [role]: `${dom}.nevera` });
  const back = (await call("PUT", `/api/floors/planta_baja/elements/${fr.id}`, { type: "light" })).body;
  assert.strictEqual(back.appliance_entities, undefined);
  const de = (await call("GET", "/api/ha/device_entities", null, { entity_id: "sensor.cargador_coche_estado" })).body;
  assert.ok(de.entities.some((e) => e.entity_id === "sensor.cargador_coche_potencia_de_carga"));
  assert.strictEqual((await call("GET", "/api/ha/device_entities", null, { entity_id: "../x" })).status, 400);
});
