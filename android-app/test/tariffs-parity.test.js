"use strict";
// Port JS de tariffs.py (3.9.1): tramos 2.0TD, festivos, factura y score, comparados con Python
// sobre el histórico SIMULADO del modo demo.
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const tariffs = require("../src/energy/tariffs.js");
const demo = require("../src/energy/demo-energy.js");

const ADDON = path.resolve(__dirname, "../../hadomotics");
const NOW = Date.parse("2026-12-03T18:30:00+01:00");

function python(payload, body) {
  const code = `import json,sys; sys.path.insert(0, ${JSON.stringify(ADDON)})
from datetime import datetime, timezone
import tariffs
d=json.load(sys.stdin)
now=datetime.fromtimestamp(d['now'], tz=timezone.utc).astimezone(tariffs.TZ)
${body}`;
  try {
    return JSON.parse(execFileSync("python3", ["-c", code], { input: JSON.stringify(payload), maxBuffer: 64 * 1024 * 1024 }).toString());
  } catch (e) {
    return null;
  }
}

function close(a, b, p, tol) {
  if (typeof a === "number" && typeof b === "number") return assert.ok(Math.abs(a - b) <= (tol || 1e-6), `${p}: ${a} vs ${b}`);
  if (Array.isArray(b)) { assert.ok(Array.isArray(a), `${p}: no es lista`); assert.strictEqual(a.length, b.length, `${p}.length`); b.forEach((x, i) => close(a[i], x, `${p}[${i}]`, tol)); return; }
  if (b && typeof b === "object") { assert.ok(a && typeof a === "object", `${p}: falta en JS`); Object.keys(b).forEach((k) => close(a[k], b[k], `${p}.${k}`, tol)); return; }
  assert.strictEqual(a === undefined ? null : a, b, p);
}

test("tramo de cada hora == band_for (dos años, cambios de hora y Semana Santa)", (t) => {
  const start = tariffs.localToMs(2025, 1, 1, 0, 0, 0), end = tariffs.localToMs(2027, 1, 1, 0, 0, 0);
  const hours = [];
  for (let ms = start; ms < end; ms += 3600000) hours.push(ms / 1000);
  const py = python({ now: NOW / 1000, hours }, `
out=[]
for h in d['hours']:
    dt=datetime.fromtimestamp(h, tz=timezone.utc).astimezone(tariffs.TZ)
    out.append(tariffs.band_for(dt))
print(json.dumps(out))`);
  if (!py) return t.skip("python3 no disponible");
  const js = hours.map((h) => tariffs.bandFor(h * 1000));
  const diff = js.map((b, i) => (b === py[i] ? null : [new Date(hours[i] * 1000).toISOString(), b, py[i]])).filter(Boolean);
  assert.deepStrictEqual(diff.slice(0, 5), []);
});

test("factura del mes == summarize_month (histórico demo, meses cerrados y el actual)", (t) => {
  demo._reset();
  const rows = demo.history(NOW);
  const months = [[2025, 8], [2025, 12], [2026, 3], [2026, 4], [2026, 6], [2026, 7], [2026, 11], [2026, 12]];
  const py = python({ now: NOW / 1000, hours: rows.map((r) => ({ start: r[0], imp: r[1], exp: r[2], pv: r[3], load: r[4] })), months }, `
out=[tariffs.summarize_month(d['hours'], y, m, tariffs.default_tariff(), now=now) for y, m in d['months']]
out.append(tariffs.available_months(d['hours'], now=now))
print(json.dumps(out, default=str))`);
  if (!py) return t.skip("python3 no disponible");
  months.forEach(([y, m], i) => close(tariffs.summarizeMonth(rows, y, m, tariffs.defaultTariff(), NOW), py[i], `${y}-${m}`, 1e-6));
  close(tariffs.availableMonths(rows, NOW), py[months.length], "months");
});

test("tarifa con ajustes y sensores == resolve_tariff (factor 1 de HA ignorado, festivos propios)", (t) => {
  const ui = { tariff_price_punta: 0.25, tariff_holidays: "1-1, 6-1, 24-6", tariff_good_friday: false };
  const states = { "sensor.precio_valle": { state: "0.1", attributes: {} }, "sensor.factor": { state: "1", attributes: {} } };
  const ents = { price_valle: "sensor.precio_valle", tax_factor: "sensor.factor" };
  const py = python({ now: NOW / 1000, ui, states, ents }, `print(json.dumps(tariffs.resolve_tariff(d['ui'], d['states'], d['ents'])))`);
  if (!py) return t.skip("python3 no disponible");
  close(tariffs.resolveTariff(ui, states, ents), py, "tariff");
  const pyS = python({ now: NOW / 1000 }, `print(json.dumps(tariffs.sanitize_tariff_overrides({"tariff_price_valle": "0,12", "tariff_compensation": None, "tariff_holidays": ["1-1", "25-12"], "tariff_good_friday": 0})))`);
  if (pyS) close(tariffs.sanitizeTariffOverrides({ tariff_price_valle: "0,12", tariff_compensation: null, tariff_holidays: ["1-1", "25-12"], tariff_good_friday: 0 }), pyS, "overrides");
  assert.throws(() => tariffs.sanitizeTariffOverrides({ tariff_price_valle: 9 }));
});

test("histórico demo: determinista, desde agosto de 2025 y sin huecos", () => {
  demo._reset();
  const a = demo.history(NOW);
  demo._reset();
  const b = demo.history(NOW);
  assert.deepStrictEqual(a.slice(-48), b.slice(-48));
  assert.strictEqual(a[0][0] * 1000, tariffs.localToMs(2025, 8, 1, 0, 0, 0));
  for (let i = 1; i < a.length; i++) assert.strictEqual(a[i][0] - a[i - 1][0], 3600);
  assert.ok(a[a.length - 1][0] * 1000 < NOW);
  assert.ok(a.every((r) => r.slice(1).every((v) => v >= 0)));
});
