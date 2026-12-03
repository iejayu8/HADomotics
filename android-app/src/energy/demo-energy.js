/* Inversor y histórico SIMULADOS para el modo demo. No hay ningún dispositivo real
 * detrás: sirve para ver el Flujo (producción, inversor, batería, red, casa) y la
 * Factura sin cuenta. Determinista: mismo instante, mismos números. */
(function (root) {
  "use strict";
  if (!root.HDX && typeof require === "function") require("../core/umd.js");
  const HDX = root.HDX;
  const tariffs = HDX.tariffs || require("./tariffs.js");

  const HISTORY_START = { y: 2025, m: 8, d: 1 };
  const CAPACITY_KWH = 8.2;
  const SOC_MIN = 25;
  const STRINGS = [0.38, 0.34, 0.28]; // reparto de la producción entre PV1, PV2 y PV3
  const P = "demo_inversor";
  const ENTITY = {
    pv1_power: `sensor.${P}_pv1_potencia`, pv2_power: `sensor.${P}_pv2_potencia`, pv3_power: `sensor.${P}_pv3_potencia`,
    pv_power: `sensor.${P}_produccion`, pv_daily: `sensor.${P}_produccion_hoy`,
    battery_power: `sensor.${P}_bateria_potencia`, battery_soc: `sensor.${P}_bateria_soc`, battery_soc_min: `number.${P}_bateria_soc_minimo`,
    inverter_power: `sensor.${P}_salida`, grid_power: `sensor.${P}_red_potencia`, grid_connected: `binary_sensor.${P}_red`,
    grid_import_daily: `sensor.${P}_importado_hoy`, grid_export_daily: `sensor.${P}_exportado_hoy`, load_daily: `sensor.${P}_consumo_hoy`,
  };
  /** Mapa de Energía del modo demo (lo que se elegiría en Ajustes → Energía). */
  const DEMO_ENERGY_SETTINGS = Object.assign({}, ENTITY, {
    aux_power: "sensor.cargador_coche_potencia_de_carga", aux_status: "sensor.cargador_coche_estado",
    battery_capacity_wh: CAPACITY_KWH * 1000,
  });

  function rand(seed) { // determinista en [0, 1)
    let x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }
  function dayIndex(p) { return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86400000); }
  function doy(p) { return Math.floor((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 0)) / 86400000); }

  /** kWh medios de una hora local: { pv, load } (consumo de la casa, sin el coche). */
  function hourModel(p, frac) {
    const h = p.hour + (frac === undefined ? 0.5 : frac);
    const di = dayIndex(p);
    const season = 0.5 + 0.5 * Math.cos(2 * Math.PI * (doy(p) - 172) / 365); // 1 en verano, 0 en invierno
    const daylen = 9.5 + 5.5 * season;
    const noon = 14.0;
    const x = (h - (noon - daylen / 2)) / daylen;
    const clouds = 0.35 + 0.65 * rand(di * 3.1);
    const pv = x > 0 && x < 1 ? 6.2 * (0.45 + 0.55 * season) * Math.pow(Math.sin(Math.PI * x), 1.5) * clouds : 0;
    const weekend = p.weekday >= 5;
    let load = 0.32 + 0.08 * rand(di * 7 + p.hour);
    if (h >= 7 && h < 9) load += weekend ? 0.3 : 0.7;
    if (h >= 13 && h < 15) load += weekend ? 0.9 : 0.4;
    if (h >= 19 && h < 23) load += 1.1;
    if (h >= 9 && h < 19 && weekend) load += 0.35;
    load += (1 - season) * (h >= 6 && h < 23 ? 0.3 : 0.12); // calefacción en invierno
    if (h >= 2 && h < 5 && rand(di * 5.7) > 0.55) load += 2.4; // lavadora/lavavajillas programados en valle
    return { pv: Math.max(0, pv), load };
  }

  /** Balance de una hora con la batería: devuelve { imp, exp, soc } (soc en kWh al final). */
  function balance(pv, load, socKwh) {
    const min = CAPACITY_KWH * SOC_MIN / 100;
    let imp = 0, exp = 0, soc = socKwh;
    const net = pv - load;
    if (net >= 0) {
      const room = CAPACITY_KWH - soc;
      const ch = Math.min(room, net);
      soc += ch; exp = net - ch;
    } else {
      const need = -net;
      const dis = Math.min(Math.max(0, soc - min), need);
      soc -= dis; imp = need - dis;
    }
    return { imp, exp, soc };
  }

  let cache = null;
  /** Histórico horario simulado [epoch_s, imp, exp, pv, load] desde el 1/8/2025 hasta la hora en curso (excluida). */
  function history(nowMs) {
    const now = nowMs === undefined ? Date.now() : nowMs;
    const endHour = Math.floor(now / 3600000) * 3600000;
    if (cache && cache.endHour === endHour) return cache.rows;
    const start = tariffs.localToMs(HISTORY_START.y, HISTORY_START.m, HISTORY_START.d, 0, 0, 0);
    const rows = [];
    let soc = CAPACITY_KWH * 0.5;
    for (let t = start; t < endHour; t += 3600000) {
      const p = tariffs.parts(t);
      const { pv, load } = hourModel(p);
      const b = balance(pv, load, soc);
      soc = b.soc;
      const r = (v) => Math.round(v * 1000) / 1000;
      rows.push([t / 1000, r(b.imp), r(b.exp), r(pv), r(load)]);
    }
    cache = { endHour, rows, soc };
    return rows;
  }

  function st(entity_id, state, unit, name, extra) {
    const attrs = Object.assign({ friendly_name: name + " (demo)" }, unit ? { unit_of_measurement: unit } : {}, extra || {});
    const now = new Date().toISOString();
    return { entity_id, state: String(state), attributes: attrs, last_changed: now, last_updated: now, context: { id: "" } };
  }

  /** Estados en vivo del inversor simulado para el instante now. auxW: lo que consume
   *  ahora el cargador (dispositivo demo), que sale del inversor y se compra a la red. */
  function states(nowMs, auxW) {
    const aux = Math.max(0, Number(auxW) || 0);
    const now = nowMs === undefined ? Date.now() : nowMs;
    const rows = history(now);
    const soc0 = cache.soc;
    const p = tariffs.parts(now);
    const frac = (p.minute * 60 + p.second) / 3600;
    const live = hourModel(p, frac);
    const b = balance(live.pv * frac, live.load * frac, soc0);
    const pvW = Math.round(live.pv * 1000);
    const loadW = Math.round(live.load * 1000);
    const net = pvW - loadW;
    const socPct = (b.soc / CAPACITY_KWH) * 100;
    let batW = 0;
    if (net > 0 && socPct < 99.5) batW = -net; // carga (− = carga)
    else if (net < 0 && socPct > SOC_MIN + 0.2) batW = -net; // descarga (+)
    const gridW = loadW + aux - pvW - batW;
    // acumulados de hoy: horas completas de hoy + fracción de la hora en curso
    const dayStart = tariffs.localToMs(p.year, p.month, p.day, 0, 0, 0) / 1000;
    const today = rows.filter((r) => r[0] >= dayStart);
    const sum = (i) => today.reduce((s, r) => s + r[i], 0);
    const imp = sum(1) + b.imp, exp = sum(2) + b.exp, pv = sum(3) + live.pv * frac, load = sum(4) + live.load * frac;
    const out = [
      st(ENTITY.pv_power, pvW, "W", "Producción solar", { device_class: "power" }),
      st(ENTITY.pv_daily, pv.toFixed(2), "kWh", "Producción hoy", { device_class: "energy" }),
      st(ENTITY.battery_power, Math.round(batW), "W", "Batería", { device_class: "power" }),
      st(ENTITY.battery_soc, socPct.toFixed(0), "%", "Batería SoC", { device_class: "battery" }),
      st(ENTITY.battery_soc_min, SOC_MIN, "%", "SoC mínimo"),
      st(ENTITY.inverter_power, loadW + Math.round(aux), "W", "Salida del inversor", { device_class: "power" }),
      st(ENTITY.grid_power, Math.round(gridW), "W", "Red", { device_class: "power" }),
      st(ENTITY.grid_connected, "on", null, "Red presente"),
      st(ENTITY.grid_import_daily, imp.toFixed(2), "kWh", "Importado hoy", { device_class: "energy" }),
      st(ENTITY.grid_export_daily, exp.toFixed(2), "kWh", "Exportado hoy", { device_class: "energy" }),
      st(ENTITY.load_daily, load.toFixed(2), "kWh", "Consumo hoy", { device_class: "energy" }),
    ];
    STRINGS.forEach((share, i) => out.push(st(ENTITY[`pv${i + 1}_power`], Math.round(pvW * share), "W", `PV${i + 1}`, { device_class: "power" })));
    return out;
  }

  const api = { history, states, hourModel, balance, ENTITY, DEMO_ENERGY_SETTINGS, CAPACITY_KWH, SOC_MIN, _reset() { cache = null; } };
  HDX.define("demoEnergy", () => api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
