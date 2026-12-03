/* Port a JavaScript de hadomotics/tariffs.py (3.9.1): tarifa 2.0TD, estimación de
 * factura e indicador de uso solar. Cálculo puro: las horas (import, export, FV y
 * consumo en kWh) las pone quien llama. Un test compara el resultado con Python. */
(function (root) {
  "use strict";
  if (!root.HDX && typeof require === "function") require("../core/umd.js");
  const HDX = root.HDX;

  const TZ = "Europe/Madrid";
  const DEFAULT_PRICE_VALLE = 0.093991;
  const DEFAULT_PRICE_LLANO = 0.138888;
  const DEFAULT_PRICE_PUNTA = 0.231734;
  const DEFAULT_COMPENSATION = 0.076312;
  const DEFAULT_POWER_EUR_PER_DAY = 1.349962;
  const DEFAULT_TAX_FACTOR = 1.2718;
  const FIXED_NATIONAL_HOLIDAYS = [[1, 1], [1, 6], [5, 1], [8, 15], [10, 12], [11, 1], [12, 6], [12, 8], [12, 25]];
  const UNRELIABLE_MONTHS = { "2026-6": "Reinicio del contador de consumo; las cifras de este mes no son fiables." };
  const LEVELS = [[40, "muy_mal", "Muy mal uso"], [55, "mejorable", "Mejorable"], [65, "aceptable", "Aceptable"], [75, "bueno", "Bueno"], [null, "optimo", "Óptimo"]];
  const BANDS = ["valle", "llano", "punta"];
  const MONTHS_ES = ["", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

  let fmt = null;
  /** Partes de la hora local de Madrid para un instante (ms). */
  function parts(ms) {
    if (!fmt) fmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23" });
    const o = {};
    fmt.formatToParts(new Date(ms)).forEach((p) => { o[p.type] = p.value; });
    const wd = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[o.weekday];
    return { year: +o.year, month: +o.month, day: +o.day, hour: +o.hour === 24 ? 0 : +o.hour, minute: +o.minute, second: +o.second, weekday: wd };
  }
  /** Instante (ms) de una hora local de Madrid. */
  function localToMs(y, mo, d, h, mi, s) {
    const guess = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0);
    let ms = guess;
    for (let i = 0; i < 3; i++) {
      const p = parts(ms);
      const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const diff = asUtc - guess;
      if (diff === ms - guess) break;
      ms = guess - (asUtc - ms);
    }
    return ms;
  }
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const key = (y, m, d) => `${y}-${m}-${d}`;

  function easterSunday(year) {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return [year, month, day];
  }
  function goodFriday(year) {
    const [y, m, d] = easterSunday(year);
    const t = new Date(Date.UTC(y, m - 1, d - 2));
    return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  }

  function parseHolidayMd(text) {
    if (!text) return FIXED_NATIONAL_HOLIDAYS.map((x) => x.slice());
    const out = [], seen = new Set();
    String(text).replace(/;/g, ",").replace(/\n/g, ",").split(",").forEach((raw) => {
      const part = raw.trim();
      if (!part) return;
      const bits = part.replace(/\//g, "-").split("-");
      if (bits.length !== 2 || !/^\d+$/.test(bits[0].trim()) || !/^\d+$/.test(bits[1].trim())) throw new Error(`festivo no válido: ${part}`);
      const m = +bits[0], d = +bits[1];
      if (m < 1 || m > 12 || d < 1 || d > daysInMonth(2000, m)) throw new Error(`festivo no válido: ${part}`);
      if (!seen.has(m * 100 + d)) { seen.add(m * 100 + d); out.push([m, d]); }
    });
    return out;
  }
  const formatHolidayMd = (pairs) => (pairs || FIXED_NATIONAL_HOLIDAYS).map(([m, d]) => `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`).join(", ");

  function holidaysFor(year, tariff) {
    const set = new Set();
    (tariff.holidays_md || FIXED_NATIONAL_HOLIDAYS).forEach(([m, d]) => { if (d <= daysInMonth(year, m)) set.add(key(year, m, d)); });
    if (tariff.include_good_friday !== false) set.add(key.apply(null, goodFriday(year)));
    return set;
  }

  /** Tramo 2.0TD de la hora que empieza en ms (hora peninsular). */
  function bandFor(ms, holidays) {
    const p = parts(ms);
    const hols = holidays || holidaysFor(p.year, {}); // sin lista: festivos nacionales + Viernes Santo
    if (p.weekday >= 5 || hols.has(key(p.year, p.month, p.day))) return "valle";
    if (p.hour < 8) return "valle";
    if ((p.hour >= 10 && p.hour < 14) || (p.hour >= 18 && p.hour < 22)) return "punta";
    return "llano";
  }

  function num(v, dflt) {
    if (v === null || v === undefined || v === "") return dflt === undefined ? null : dflt;
    const n = Number(v);
    return Number.isFinite(n) ? n : (dflt === undefined ? null : dflt);
  }
  const clamp01 = (v) => (v === null || v === undefined ? 0 : Math.max(0, Math.min(1, v)));
  const round = (v, n) => { const f = Math.pow(10, n); return Math.round(v * f + (v >= 0 ? 1e-9 : -1e-9)) / f; };

  function levelFor(score) {
    if (score === null || score === undefined) return ["aceptable", "Aceptable"];
    for (const [upper, k, label] of LEVELS) if (upper === null || score < upper) return [k, label];
    return ["optimo", "Óptimo"];
  }

  function usageScore(load, pv, imp, exp, impValle, impPunta, expValle, expLlano) {
    const autarky = load > 0 ? clamp01(1 - imp / load) : 0;
    const valleShare = imp > 0 ? clamp01(impValle / imp) : 1;
    const pvUsed = pv > 0 ? clamp01((pv - exp) / pv) : 0;
    const missed = clamp01(pv > 0 ? Math.min(Math.max(expValle, 0) + Math.max(expLlano, 0), Math.max(impPunta, 0)) / pv : 0);
    const score = 100 * (0.45 * autarky + 0.25 * valleShare + 0.2 * pvUsed + 0.1 * (1 - missed));
    const [level, label] = levelFor(score);
    return { value: round(score, 1), level, label, parts: { autarky: round(autarky * 100, 1), valle_share: round(valleShare * 100, 1), pv_used: round(pvUsed * 100, 1), missed: round(missed * 100, 1) } };
  }

  function defaultTariff() {
    return { price_valle: DEFAULT_PRICE_VALLE, price_llano: DEFAULT_PRICE_LLANO, price_punta: DEFAULT_PRICE_PUNTA, compensation: DEFAULT_COMPENSATION, power_eur_per_day: DEFAULT_POWER_EUR_PER_DAY, tax_factor: DEFAULT_TAX_FACTOR, include_good_friday: true, holidays_md: FIXED_NATIONAL_HOLIDAYS.map((x) => x.slice()) };
  }

  const OVERRIDES = { tariff_price_valle: ["price_valle", 0, 5], tariff_price_llano: ["price_llano", 0, 5], tariff_price_punta: ["price_punta", 0, 5], tariff_compensation: ["compensation", 0, 5], tariff_power_eur_per_day: ["power_eur_per_day", 0, 50], tariff_tax_factor: ["tax_factor", 0.5, 3] };
  /** Igual que sanitize_tariff_overrides: valida; null borra el override. */
  function sanitizeTariffOverrides(data) {
    const out = {};
    Object.keys(OVERRIDES).forEach((src) => {
      const [dest, lo, hi] = OVERRIDES[src];
      if (!(src in data) && !(dest in data)) return;
      const raw = src in data ? data[src] : data[dest];
      if (raw === null || raw === undefined || raw === "" || String(raw).trim().toLowerCase() === "auto") { out[src] = null; return; }
      const n = num(raw);
      if (n === null || n < lo || n > hi) throw new Error("precio fuera de rango");
      out[src] = n;
    });
    if ("tariff_good_friday" in data) out.tariff_good_friday = !!data.tariff_good_friday;
    if ("tariff_holidays" in data) {
      const raw = data.tariff_holidays;
      if (raw === null || raw === undefined || raw === "" || raw === "auto") out.tariff_holidays = null;
      else out.tariff_holidays = formatHolidayMd(parseHolidayMd(Array.isArray(raw) ? raw.join(", ") : String(raw)));
    }
    return out;
  }

  /** Ajustes > sensor (si existe) > factura. El factor 1 de un sensor no se usa. */
  function resolveTariff(ui, states, entities) {
    ui = ui || {}; states = states || {}; entities = entities || {};
    const base = defaultTariff();
    const sources = { price_valle: "default", price_llano: "default", price_punta: "default", compensation: "default", power_eur_per_day: "default", tax_factor: "default" };
    const haMap = {
      price_valle: entities.price_valle || "input_number.precio_kwh_valle",
      price_llano: entities.price_llano || "input_number.precio_kwh_llano",
      price_punta: entities.price_punta || "input_number.precio_kwh_punta",
      compensation: entities.compensation || "input_number.precio_kwh_compensacion",
      power_eur_per_day: entities.power_per_day || "sensor.coste_potencia_diario",
      tax_factor: entities.tax_factor || "input_number.factor_impuestos_energia",
    };
    Object.keys(haMap).forEach((k) => {
      const st = states[haMap[k]];
      const n = st ? num(typeof st === "object" ? st.state : st) : null;
      if (n === null || n < 0) return;
      if (k === "tax_factor" && Math.abs(n - 1) < 1e-9) return;
      base[k] = n; sources[k] = "ha";
    });
    Object.keys(OVERRIDES).forEach((uk) => {
      const k = OVERRIDES[uk][0];
      if (!(uk in ui) || ui[uk] === null || ui[uk] === "") return;
      const n = num(ui[uk]);
      if (n === null) return;
      base[k] = n; sources[k] = "ui";
    });
    if ("tariff_good_friday" in ui && ui.tariff_good_friday !== null && ui.tariff_good_friday !== undefined) { base.include_good_friday = !!ui.tariff_good_friday; sources.holidays = "ui"; }
    if (ui.tariff_holidays) { try { base.holidays_md = parseHolidayMd(ui.tariff_holidays); sources.holidays = "ui"; } catch (e) { /* se ignora */ } }
    if (!sources.holidays) sources.holidays = "default";
    base.sources = sources;
    return base;
  }

  /** Hora: { start (s, ms o ISO), imp, exp, pv, load } o fila [epoch_s, imp, exp, pv, load]. */
  function hourStartMs(rec) {
    const raw = Array.isArray(rec) ? rec[0] : rec && rec.start;
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "number") return raw > 1e12 ? raw : raw * 1000;
    const t = Date.parse(String(raw));
    return Number.isFinite(t) ? t : null;
  }
  const field = (rec, i, k) => Number((Array.isArray(rec) ? rec[i] : rec[k]) || 0);

  function summarizeMonth(hours, year, month, tariff, nowMs) {
    const t = Object.assign(defaultTariff(), tariff || {});
    const now = nowMs === undefined || nowMs === null ? Date.now() : nowMs;
    const np = parts(now);
    const current = np.year === year && np.month === month;
    const dim = daysInMonth(year, month);
    const monthHours = dim * 24;
    const start = localToMs(year, month, 1, 0, 0, 0);
    const end = localToMs(year, month, dim, 23, 59, 59);
    const holidays = holidaysFor(year, t);
    const prices = { valle: +t.price_valle, llano: +t.price_llano, punta: +t.price_punta };
    const comp = +t.compensation, powerDay = +t.power_eur_per_day, tax = +t.tax_factor;
    const bands = {}; BANDS.forEach((b) => { bands[b] = { kwh_import: 0, kwh_export: 0, eur: 0 }; });
    const totals = { import: 0, export: 0, pv: 0, load: 0 };
    let used = 0;
    (hours || []).forEach((rec) => {
      const st = hourStartMs(rec);
      if (st === null || st < start || st > end) return;
      if (current && st > now) return;
      const b = bandFor(st, holidays);
      const imp = field(rec, 1, "imp"), exp = field(rec, 2, "exp"), pv = field(rec, 3, "pv"), load = field(rec, 4, "load");
      bands[b].kwh_import += imp; bands[b].kwh_export += exp; bands[b].eur += imp * prices[b];
      totals.import += imp; totals.export += exp; totals.pv += pv; totals.load += load;
      used += 1;
    });
    const eurImport = BANDS.reduce((s, b) => s + bands[b].eur, 0);
    BANDS.forEach((b) => { bands[b].kwh_import = round(bands[b].kwh_import, 3); bands[b].kwh_export = round(bands[b].kwh_export, 3); bands[b].eur = round(bands[b].eur, 2); });
    const eurComp = totals.export * comp; // sin tope
    const eurEnergy = eurImport - eurComp;
    const elapsed = current ? Math.max((now - start) / 3600000, 0) : monthHours;
    const powerDays = current ? Math.min(np.day, dim) : dim;
    const eurPower = powerDay * powerDays;
    const eurPretax = eurEnergy + eurPower;
    const eurTotal = eurPretax * tax;
    const energyProj = current ? (elapsed > 0 ? eurEnergy * (monthHours / elapsed) : null) : eurEnergy;
    const powerProj = powerDay * dim;
    const pretaxProj = energyProj === null ? null : energyProj + powerProj;
    const totalProj = pretaxProj === null ? null : pretaxProj * tax;
    const expected = current ? elapsed : monthHours;
    let unreliable = Object.prototype.hasOwnProperty.call(UNRELIABLE_MONTHS, `${year}-${month}`);
    let reason = UNRELIABLE_MONTHS[`${year}-${month}`] || null;
    if (totals.load < -1) { unreliable = true; reason = reason || "El consumo del mes es negativo (posible reinicio del contador)."; }
    const score = usageScore(totals.load, totals.pv, totals.import, totals.export, bands.valle.kwh_import, bands.punta.kwh_import, bands.valle.kwh_export, bands.llano.kwh_export);
    const r2 = (v) => (v === null ? null : round(v, 2));
    const r3 = (v) => (v === null ? null : round(v, 3));
    return {
      year, month, label: `${MONTHS_ES[month]} ${year}`, current, unreliable, unreliable_reason: reason,
      coverage: round(expected ? used / expected : 0, 4), hours: used, days_in_month: dim, elapsed_hours: round(elapsed, 2),
      bands, kwh: { import: r3(totals.import), export: r3(totals.export), pv: r3(totals.pv), load: r3(totals.load) },
      eur: {
        import: r2(eurImport), compensation: r2(eurComp), energy: r2(eurEnergy), power: r2(eurPower), pretax: r2(eurPretax),
        tax: r2(eurTotal - eurPretax), total: r2(eurTotal),
        projected_energy: current ? r2(energyProj) : null, projected_power: current ? r2(powerProj) : null,
        projected_pretax: current ? r2(pretaxProj) : null, projected: current ? r2(totalProj) : null,
      },
      tax_factor: tax,
      note: `Estimación. El total incluye IVA e impuesto eléctrico (factor ${tax.toFixed(4).replace(".", ",")}). No incluye alquiler del contador.`,
      score,
      tariff: { price_valle: prices.valle, price_llano: prices.llano, price_punta: prices.punta, compensation: comp, power_eur_per_day: powerDay, tax_factor: tax, sources: t.sources || {} },
    };
  }

  function availableMonths(hours, nowMs) {
    const now = nowMs === undefined || nowMs === null ? Date.now() : nowMs;
    const np = parts(now);
    const set = new Set();
    (hours || []).forEach((rec) => { const st = hourStartMs(rec); if (st === null) return; const p = parts(st); set.add(p.year * 100 + p.month); });
    set.add(np.year * 100 + np.month);
    return [...set].sort((a, b) => b - a).map((v) => {
      const y = Math.floor(v / 100), m = v % 100;
      return { year: y, month: m, label: `${MONTHS_ES[m]} ${y}`, current: y === np.year && m === np.month, unreliable: Object.prototype.hasOwnProperty.call(UNRELIABLE_MONTHS, `${y}-${m}`) };
    });
  }

  const api = { TZ, parts, localToMs, easterSunday, goodFriday, parseHolidayMd, formatHolidayMd, bandFor, holidaysFor, levelFor, usageScore, defaultTariff, sanitizeTariffOverrides, resolveTariff, summarizeMonth, availableMonths, FIXED_NATIONAL_HOLIDAYS, UNRELIABLE_MONTHS };
  HDX.define("tariffs", () => api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
