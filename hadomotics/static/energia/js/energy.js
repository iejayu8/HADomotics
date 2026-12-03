/* HADomotics Energía — Coche/Carga, Solar/Inversor, Batería y flujo.
 * Desde 3.4.2 el modo real es el de por defecto. El modo prueba solo se
 * activa si el usuario lo elige en ⚙ Ajustes y pulsa Guardar
 * (localStorage hadomotics.energy.testmode = "1"). La clave antigua
 * hadomotics.energy.dryrun no se respeta: valía "1" también cuando solo se
 * había guardado el valor por defecto, así que no distingue una elección.
 * Con el modo prueba no hay llamada real.
 * Con el modo prueba apagado, el control sale por el usuario de Home
 * Assistant (hass.callService) o, si no hay frontend, por el proxy de
 * administrador.
 */
"use strict";

(function () {
  const LS = { dry: "hadomotics.energy.testmode", legacyDry: "hadomotics.energy.dryrun" };
  const $ = (id) => document.getElementById(id);
  const states = {};
  const callLog = [];
  window.__callLog = callLog;
  let MAP = null;
  let transport = null;
  let activeTab = "flujo";
  let legacyDryNotice = false;
  let dryRun = readDryRun();

  // Modo prueba solo con elección explícita guardada en la clave nueva.
  function readDryRun() {
    let legacy = null;
    try { legacy = localStorage.getItem(LS.legacyDry); } catch (e) { legacy = null; }
    if (legacy !== null) {
      // El modo prueba antiguo (por defecto o elegido) no se arrastra: se avisa una vez.
      legacyDryNotice = legacy !== "0";
      try { localStorage.removeItem(LS.legacyDry); } catch (e) { /* sin almacenamiento */ }
    }
    try { return localStorage.getItem(LS.dry) === "1"; } catch (e) { return false; }
  }
  let started = false;
  let flowTimer = null;

  const SERVICE_FOR = {
    toggle: (eid, on) => [eid.split(".")[0], on ? "turn_on" : "turn_off", {}],
    number: (eid, v) => [eid.split(".")[0], "set_value", { value: v }],
    select: (eid, o) => [eid.split(".")[0], "select_option", { option: o }],
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function toast(t) {
    const el = $("toast");
    if (!el) return;
    el.textContent = t;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 3500);
  }
  function isNA(s) {
    return !s || s.state == null || s.state === "unavailable" || s.state === "unknown" || s.state === "";
  }

  const madridClockFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const madridDateFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  function madridPick(parts, type) {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : "";
  }

  function madridClock(date) {
    const parts = madridClockFmt.formatToParts(date);
    let hour = madridPick(parts, "hour") || "00";
    if (hour === "24") hour = "00";
    return `${hour}:${madridPick(parts, "minute") || "00"}:${madridPick(parts, "second") || "00"}`;
  }

  // Lunes = 0 … domingo = 6, como energy_map.json. El día civil es el de Madrid.
  function madridWeekdayIndex(date) {
    const parts = madridDateFmt.formatToParts(date);
    const year = Number(madridPick(parts, "year"));
    const month = Number(madridPick(parts, "month"));
    const day = Number(madridPick(parts, "day"));
    const sunday0 = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
    return (sunday0 + 6) % 7;
  }

  function stateMillis(s) {
    if (!s || !s.last_updated) return null;
    const t = Date.parse(s.last_updated);
    return Number.isNaN(t) ? null : t;
  }

  function isStaleUpdate(prev, s) {
    if (!prev) return false;
    const incoming = stateMillis(s);
    const current = stateMillis(prev);
    if (incoming == null || current == null) return false;
    if (incoming < current) return true;
    // Un control local reutiliza last_updated anterior. Un sondeo de esa
    // misma generación no debe devolver el valor viejo.
    if (prev._optimistic && incoming === current && s.state !== prev.state) return true;
    return false;
  }

  function optimisticEntity(prev, entityId, control, value) {
    const state = control === "toggle" ? (value ? "on" : "off") : String(value);
    const next = {
      entity_id: entityId,
      state: state,
      attributes: (prev && prev.attributes) || {},
      _optimistic: true,
    };
    if (prev && prev.last_updated) next.last_updated = prev.last_updated;
    return next;
  }

  function applyStates(store, list) {
    (list || []).forEach((s) => {
      if (!s || !s.entity_id) return;
      if (s._removed) { delete store[s.entity_id]; return; }
      const prev = store[s.entity_id];
      if (isStaleUpdate(prev, s)) return;
      if (s._delta && prev) {
        if (s.state !== undefined) prev.state = s.state;
        if (s.attributes) prev.attributes = Object.assign({}, prev.attributes, s.attributes);
        (s.attrs_removed || []).forEach((k) => delete prev.attributes[k]);
        if (s.last_updated) prev.last_updated = s.last_updated;
        delete prev._optimistic;
      } else {
        store[s.entity_id] = {
          entity_id: s.entity_id,
          state: s.state,
          attributes: s.attributes || {},
          last_updated: s.last_updated,
        };
      }
    });
    return store;
  }

  function callLogLine(c) {
    const clock = madridClock(new Date(c.ts));
    return `${clock} ${c.dry_run ? "DRY " : ""}${c.domain}.${c.service} ${c.entity_id} ${JSON.stringify(c.data)} → ${c.result}`;
  }

  function fmt(it, s) {
    if (!s) return { txt: "sin dato", na: true };
    if (isNA(s)) return { txt: s.state === "unknown" ? "desconocido" : "no disponible", na: true };
    const dom = it.entity.split(".")[0];
    let v = s.state;
    if (it.format === "datetime" || (s.attributes && s.attributes.device_class === "timestamp")) {
      const d = new Date(v);
      if (!isNaN(d)) {
        return { txt: d.toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) };
      }
    }
    if (dom === "binary_sensor" || dom === "switch" || dom === "input_boolean" || dom === "automation") {
      const on = v === "on";
      return { txt: dom === "automation" ? (on ? "activa" : "desactivada") : (on ? "sí" : "no") };
    }
    if (dom === "device_tracker") return { txt: v === "home" ? "en casa" : v === "not_home" ? "fuera" : v };
    const unit = (s.attributes && s.attributes.unit_of_measurement) || "";
    if (v !== "" && !isNaN(Number(v))) {
      const n = Number(v);
      v = Math.abs(n) >= 100 || Number.isInteger(n) ? String(Math.round(n * 10) / 10) : n.toFixed(1);
      v = v.replace(".", ",");
    }
    return { txt: unit ? v + " " + unit : v };
  }

  function allItems() {
    const o = [];
    (MAP.screens || []).forEach((sc) => sc.sections.forEach((se) => se.items.forEach((it) => o.push(it))));
    return o;
  }

  function buildUI() {
    const main = $("screens");
    const tabs = $("tabs");
    if (!main || !tabs) return;
    main.innerHTML = "";
    tabs.innerHTML = "";
    const icons = { flujo: "⚡", factura: "💶", coche: "🚗", solar: "☀️", bateria: "🔋" };
    const screens = [
      { id: "flujo", title: "Flujo", sections: [] },
      { id: "factura", title: "Factura", sections: [] },
    ].concat(MAP.screens || []);
    screens.forEach((sc) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.tab = sc.id;
      b.innerHTML = `<span class="ic">${icons[sc.id] || "•"}</span>${esc(sc.title)}`;
      b.onclick = () => showTab(sc.id);
      tabs.appendChild(b);
      const div = document.createElement("section");
      div.className = "screen" + (sc.id === "flujo" ? " flow-screen" : sc.id === "factura" ? " bill-screen" : "");
      div.id = "screen-" + sc.id;
      if (sc.id === "flujo" && window.FlowView) window.FlowView.mount(div);
      if (sc.id === "factura" && window.TariffView) window.TariffView.mount(div);
      (sc.sections || []).forEach((se) => {
        const card = document.createElement("div");
        card.className = "card";
        card.dataset.kind = se.kind || "";
        card.innerHTML = `<h3>${esc(se.title)}</h3>`;
        if (se.kind === "decision") {
          card.innerHTML += `<div class="decision" id="decTitle">…</div><div class="motivo" id="decMotivo"></div>`;
        } else {
          (se.items || []).forEach((it) => {
            const row = document.createElement("div");
            row.className = "item" + (it.big ? " big" : "");
            row.dataset.entity = it.entity;
            if (it.weekday != null) row.dataset.weekday = it.weekday;
            row.innerHTML = `<span class="lbl">${esc(it.label)}</span><span class="val"></span>`;
            if (it.control) row.dataset.control = it.control;
            card.appendChild(row);
          });
        }
        div.appendChild(card);
      });
      main.appendChild(div);
    });
    showTab(activeTab);
  }

  function showTab(id) {
    activeTab = id;
    document.querySelectorAll("#appEnergia .screen").forEach((s) => s.classList.toggle("active", s.id === "screen-" + id));
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === id));
    const root = document.getElementById("appEnergia");
    if (root) root.classList.toggle("energy-flow-active", id === "flujo");
    if (id === "flujo") refreshFlow();
    if (id === "factura" && window.TariffView) window.TariffView.load();
  }

  function renderDecision() {
    const t = $("decTitle");
    const m = $("decMotivo");
    if (!t) return;
    const toda = states["input_boolean.carga_coche_toda_la_noche"];
    const inst = states["input_boolean.carga_instantanea_tesla"];
    const dec = states["sensor.carga_decision_noche"];
    const mot = states["sensor.carga_decision_motivo"];
    let cls = "na";
    let txt;
    if (inst && inst.state === "on") { txt = "⚡ CARGA INSTANTÁNEA ACTIVA"; cls = "noche"; }
    else if (toda && toda.state === "on") { txt = "🔌 TODA LA NOCHE (5 kW hasta el amanecer)"; cls = "noche"; }
    else if (isNA(dec)) txt = "⚠️ DECISIÓN NO DISPONIBLE (falta dato en HA: no se programa carga)";
    else if (dec.state === "cargar_noche") { txt = "🌙 CARGAR ESTA NOCHE (03:30–05:00, 5 kW)"; cls = "noche"; }
    else if (dec.state === "esperar_sol") { txt = "☀️ ESPERAR AL SOL (excedente de día)"; cls = "sol"; }
    else txt = dec.state;
    t.textContent = txt;
    t.className = "decision " + cls;
    m.textContent = isNA(mot) ? "" : mot.state;
  }

  function renderRow(row, today) {
    const eid = row.dataset.entity;
    const s = states[eid];
    const it = itemByEntity[eid];
    const val = row.querySelector(".val");
    const ctl = row.dataset.control;
    if (row.dataset.weekday != null) {
      const wd = Number(row.dataset.weekday);
      row.classList.toggle("today", wd === today);
      row.classList.toggle("tomorrow", wd === (today + 1) % 7);
    }
    if (!it) return;
    if (!ctl || isNA(s)) {
      const f = fmt(it, s);
      val.className = "val" + (f.na ? " unavail" : "");
      val.textContent = f.txt;
      return;
    }
    val.className = "val";
    const a = s.attributes || {};
    if (ctl === "toggle") {
      let cb = val.querySelector("input");
      if (!cb) {
        val.innerHTML = `<label class="switch"><input type="checkbox"><span></span></label>`;
        cb = val.querySelector("input");
        cb.onchange = () => { const want = cb.checked; cb.checked = !want; request(it, want); };
      }
      cb.checked = s.state === "on";
    } else if (ctl === "number") {
      let inp = val.querySelector("input");
      if (!inp) {
        val.innerHTML = `<span class="numctl"><input type="number" inputmode="decimal"><button type="button">Aplicar</button></span>`;
        inp = val.querySelector("input");
        val.querySelector("button").onclick = () => {
          const n = Number(String(inp.value).replace(",", "."));
          const lo = Number(a.min);
          const hi = Number(a.max);
          if (isNaN(n) || (!isNaN(lo) && n < lo) || (!isNaN(hi) && n > hi)) {
            toast(`Valor fuera de rango (${a.min}–${a.max} ${a.unit_of_measurement || ""})`);
            return;
          }
          request(it, n);
        };
      }
      inp.min = a.min;
      inp.max = a.max;
      inp.step = a.step || "any";
      if (document.activeElement !== inp) inp.value = s.state;
      inp.title = `${a.min}–${a.max} ${a.unit_of_measurement || ""}`;
    } else if (ctl === "select") {
      const opts = a.options || [];
      let seg = val.querySelector(".seg");
      if (!seg || seg.dataset.opts !== opts.join("|")) {
        val.innerHTML = `<span class="seg" data-opts="${esc(opts.join("|"))}">${opts.map((o) => `<button type="button" data-o="${esc(o)}">${esc(o)}</button>`).join("")}</span>`;
        seg = val.querySelector(".seg");
        seg.querySelectorAll("button").forEach((b) => (b.onclick = () => {
          if (states[eid] && states[eid].state !== b.dataset.o) request(it, b.dataset.o);
        }));
      }
      seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.o === s.state));
    }
  }

  let itemByEntity = {};
  function renderAll() {
    const today = madridWeekdayIndex(new Date());
    document.querySelectorAll("#appEnergia .item[data-entity]").forEach((row) => renderRow(row, today));
    renderDecision();
  }

  function confirmDlg(text) {
    return new Promise((res) => {
      $("confirmText").textContent = text;
      $("confirm").classList.remove("hidden");
      const done = (v) => { $("confirm").classList.add("hidden"); res(v); };
      $("confirmYes").onclick = () => done(true);
      $("confirmNo").onclick = () => done(false);
    });
  }

  function embeddedHass() {
    if (typeof window.embeddedHass === "function") return window.embeddedHass();
    return null;
  }

  async function request(it, value) {
    const [domain, service, data] = SERVICE_FOR[it.control](it.entity, value);
    if (it.confirm) {
      const ok = await confirmDlg(`${it.label}: ${value === true ? "activar" : value === false ? "desactivar" : value}?`);
      if (!ok) return;
    }
    const entry = { ts: new Date().toISOString(), dry_run: dryRun, domain, service, entity_id: it.entity, data };
    let sent = false;
    try {
      if (dryRun) {
        try {
          const r = await transport.callService(domain, service, it.entity, data, true);
          entry.result = r && r.would_call ? "validado por el add-on, no enviado" : "no enviado (dry-run)";
          if (r && r.would_call) entry.would_call = r.would_call;
        } catch (e) {
          if (/403|401|Administrator|Authentication|autentic/i.test(String(e.message))) {
            entry.result = "no enviado (dry-run)";
          } else {
            throw e;
          }
        }
      } else {
        const hass = embeddedHass();
        if (hass && typeof hass.callService === "function") {
          await hass.callService(domain, service, Object.assign({ entity_id: it.entity }, data));
          entry.result = "enviado como usuario";
        } else {
          const r = await transport.callService(domain, service, it.entity, data, false);
          entry.result = "enviado";
          if (r && r.called) entry.called = r.called;
        }
        sent = true;
      }
      toast((dryRun ? "[PRUEBA] " : "") + `${domain}.${service} → ${it.entity}`);
    } catch (e) {
      entry.result = "error: " + e.message;
      toast("Error: " + e.message);
    }
    callLog.push(entry);
    const logEl = $("callLog");
    if (logEl) logEl.textContent = callLog.slice(-30).map(callLogLine).join("\n");
    if (sent) {
      states[it.entity] = optimisticEntity(states[it.entity], it.entity, it.control, value);
      renderAll();
      refreshStatesSoon();
    }
  }

  function refreshStatesSoon() {
    if (!transport || typeof transport.refresh !== "function") return;
    const run = () => {
      try {
        const pending = transport.refresh();
        if (pending && typeof pending.then === "function") {
          pending.catch((e) => console.error("EnergyTransport: state refresh failed", e));
        }
      } catch (e) {
        console.error("EnergyTransport: state refresh failed", e);
      }
    };
    run();
    setTimeout(run, 500);
  }

  function setConn(st) {
    const c = $("conn");
    if (!c) return;
    c.classList.toggle("on", st === "connected");
    c.classList.toggle("stale", st === "connecting");
    $("connText").textContent = {
      connected: "En vivo",
      connecting: "Conectando…",
      disconnected: "Sin conexión",
      auth_invalid: "Token no válido",
      error: "Error",
    }[st] || st;
  }

  function onStates(list) {
    applyStates(states, list);
    renderAll();
  }

  async function refreshFlow() {
    if (!window.FlowView) return;
    try {
      const root = (window.HADomotics && window.HADomotics.panelRoot) ? window.HADomotics.panelRoot() : "";
      const r = await fetch(root + "/api/energy/flow", { cache: "no-store" });
      if (!r.ok) return;
      window.FlowView.render(await r.json());
    } catch (_) { /* el diagrama se queda en el último valor */ }
  }

  function start() {
    if (transport) transport.stop();
    const ids = Object.keys(itemByEntity);
    const hass = embeddedHass();
    if (hass && hass.states) transport = EnergyTransport.Embedded({ entityIds: ids, getHass: embeddedHass });
    else transport = EnergyTransport.Addon({ entityIds: ids });
    transport.on("status", setConn);
    transport.on("states", onStates);
    transport.on("tick", () => { if (activeTab === "flujo") refreshFlow(); });
    transport.start();
    refreshFlow();
    if (flowTimer) clearInterval(flowTimer);
    flowTimer = setInterval(refreshFlow, 2000);
  }

  async function loadCapacitySettings() {
    const root = (window.HADomotics && window.HADomotics.panelRoot) ? window.HADomotics.panelRoot() : "";
    const cap = $("battCap");
    const hint = $("battCapHint");
    if (!cap) return;
    try {
      const r = await fetch(root + "/api/energy/options", { cache: "no-store" });
      if (!r.ok) return;
      const o = await r.json();
      const shown = o.ui_battery_capacity_wh != null ? o.ui_battery_capacity_wh : (
        o.addon_battery_capacity_wh != null ? o.addon_battery_capacity_wh : o.battery_capacity_wh
      );
      cap.value = shown == null ? "" : String(shown);
      const src = {
        ui: "Valor guardado en estos ajustes.",
        addon: "Valor de las opciones del add-on.",
        sensor: "Tomado del sensor de Home Assistant.",
        map: "Valor del mapa de Energía.",
        default: "Valor por defecto (8200 Wh).",
      }[o.battery_capacity_source] || "";
      const sensor = o.sensor_battery_capacity_wh != null
        ? (" Sensor actual: " + Math.round(o.sensor_battery_capacity_wh) + " Wh.")
        : " No hay sensor de capacidad disponible.";
      if (hint) {
        hint.textContent = "En uso: " + Math.round(o.battery_capacity_wh) + " Wh. " + src
          + sensor
          + " 0 = automático. Lo guardado aquí tiene prioridad sobre la opción del add-on.";
      }
      const ui = o.ui_tariff || {};
      const resolved = o.tariff || {};
      const fill = (id, uiKey, resKey) => {
        const el = $(id);
        if (!el) return;
        if (ui[uiKey] != null && ui[uiKey] !== "") el.value = String(ui[uiKey]);
        else el.value = "";
        if (!el.placeholder && resolved[resKey] != null) el.placeholder = String(resolved[resKey]);
      };
      fill("tariffValle", "tariff_price_valle", "price_valle");
      fill("tariffLlano", "tariff_price_llano", "price_llano");
      fill("tariffPunta", "tariff_price_punta", "price_punta");
      fill("tariffComp", "tariff_compensation", "compensation");
      fill("tariffPower", "tariff_power_eur_per_day", "power_eur_per_day");
      fill("tariffTax", "tariff_tax_factor", "tax_factor");
      const hol = $("tariffHolidays");
      if (hol) hol.value = ui.tariff_holidays != null ? String(ui.tariff_holidays) : "";
      const gf = $("tariffGoodFriday");
      if (gf) gf.checked = ui.tariff_good_friday != null ? !!ui.tariff_good_friday : (resolved.include_good_friday !== false);
      const th = $("tariffHint");
      if (th && resolved.tax_factor != null) {
        th.textContent = "En uso ahora: valle " + resolved.price_valle + " €/kWh, factor " + resolved.tax_factor
          + ". El total de la pestaña Factura incluye IVA e impuesto eléctrico. Vacío = sensor de HA o el valor de la factura.";
      }
    } catch (err) { /* ignore */ }
  }

  function openSettings() {
    $("dryRun").checked = dryRun;
    $("modeInfo").textContent = "Los controles se ejecutan como tu usuario de Home Assistant y se envían de verdad (modo real, por defecto). Marca «Modo prueba» y pulsa Guardar para no enviar servicios. Se recuerda en este navegador (hadomotics.energy.testmode = 1).";
    $("settings").classList.remove("hidden");
    loadCapacitySettings();
  }

  function applyDry() {
    const b = $("dryBanner");
    if (b) b.classList.toggle("hidden", !dryRun);
  }

  async function init() {
    // Energía desactivada en los módulos: no se carga el mapa ni arranca ningún sondeo.
    const mods = window.HDModules;
    if (mods && mods.ready) await mods.ready;
    if (mods && !mods.isEnabled("energia")) return;
    const root = (window.HADomotics && window.HADomotics.panelRoot) ? window.HADomotics.panelRoot() : "";
    const r = await fetch(root + "/api/energy/map", { cache: "no-store" });
    if (!r.ok) {
      setConn("disconnected");
      return;
    }
    MAP = await r.json();
    itemByEntity = {};
    allItems().forEach((it) => { itemByEntity[it.entity] = it; });
    buildUI();
    applyDry();
    if (legacyDryNotice) {
      toast("Desde 3.4.2 los controles de Energía están en modo real. Para no enviarlos: ⚙ Ajustes → Modo prueba → Guardar.");
    }
    $("btnSettings").onclick = openSettings;
    $("btnClose").onclick = () => $("settings").classList.add("hidden");
    $("btnSave").onclick = async () => {
      dryRun = $("dryRun").checked;
      localStorage.setItem(LS.dry, dryRun ? "1" : "0");
      applyDry();
      const root = (window.HADomotics && window.HADomotics.panelRoot) ? window.HADomotics.panelRoot() : "";
      const payload = {};
      const cap = $("battCap");
      if (cap && cap.value !== "") payload.battery_capacity_wh = Number(cap.value);
      const numOrAuto = (id) => {
        const el = $(id);
        if (!el) return undefined;
        const v = el.value.trim();
        return v === "" ? null : Number(v);
      };
      payload.tariff_price_valle = numOrAuto("tariffValle");
      payload.tariff_price_llano = numOrAuto("tariffLlano");
      payload.tariff_price_punta = numOrAuto("tariffPunta");
      payload.tariff_compensation = numOrAuto("tariffComp");
      payload.tariff_power_eur_per_day = numOrAuto("tariffPower");
      payload.tariff_tax_factor = numOrAuto("tariffTax");
      const hol = $("tariffHolidays");
      payload.tariff_holidays = hol && hol.value.trim() ? hol.value.trim() : null;
      const gf = $("tariffGoodFriday");
      if (gf) payload.tariff_good_friday = gf.checked;
      try {
        const r = await fetch(root + "/api/energy/options", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) {
          toast(body.error || "No se pudo guardar (hace falta ser administrador)");
          return;
        }
        if (window.FlowView) refreshFlow();
        if (window.TariffView && activeTab === "factura") window.TariffView.load();
      } catch (err) {
        toast("No se pudieron guardar los ajustes de Energía");
        return;
      }
      toast(dryRun ? "Modo prueba activado: los controles no se enviarán" : "Ajustes guardados");
      $("settings").classList.add("hidden");
    };
    started = true;
    start();
    setInterval(renderDecision, 60000);
  }

  window.HADomoticsEnergy = {
    states: states,
    callLog: callLog,
    showTab: showTab,
    refreshFlow: refreshFlow,
    ensureStarted: function () { if (started) refreshFlow(); },
    applyStates: applyStates,
    optimisticEntity: optimisticEntity,
    madridClock: madridClock,
    madridWeekdayIndex: madridWeekdayIndex,
    callLogLine: callLogLine,
    get dryRun() { return dryRun; },
    get mode() { return transport ? transport.kind : "addon"; },
  };
  document.addEventListener("DOMContentLoaded", init);
})();
