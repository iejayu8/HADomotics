"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const STATIC = path.join(__dirname, "..", "hadomotics", "static");
const OVERLAYS = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hadomotics", "plan_overlays.json"), "utf8"));

function load() {
  const sandbox = {
    console,
    Intl,
    Date,
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame() { return 1; },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    location: { pathname: "/" },
    document: {
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      createElementNS() { return { setAttribute() {}, appendChild() {}, style: {}, dataset: {} }; },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "js", "plan_overlays.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8"), sandbox);
  return { plan: sandbox.HADomoticsPlan, sec: sandbox.HADomoticsSecurity };
}

const PB = OVERLAYS.floors.find((f) => f.key === "planta_baja");
const CABLE = PB.evse_cable;

test("floors are matched by name, then by order", () => {
  const { plan } = load();
  const floors = [
    { id: "a", name: "PlantaBaja", order: 1 },
    { id: "b", name: "Planta1", order: 2 },
  ];
  assert.equal(plan.configFor(floors[0], floors, OVERLAYS).key, "planta_baja");
  assert.equal(plan.configFor(floors[1], floors, OVERLAYS).key, "planta_1");
  assert.equal(plan.configFor({ id: "x", name: "Planta Baja" }, [], OVERLAYS).key, "planta_baja");
  const renamed = [{ id: "a", name: "Abajo", order: 1 }, { id: "b", name: "Arriba", order: 2 }];
  assert.equal(plan.configFor(renamed[0], renamed, OVERLAYS).key, "planta_baja");
  assert.equal(plan.configFor(renamed[1], renamed, OVERLAYS).key, "planta_1");
  assert.equal(plan.configFor({ id: "z", name: "Sótano" }, [{ id: "z", name: "Sótano" }, { id: "y", name: "PlantaBaja" }, { id: "w", name: "Planta1" }].map((f, i) => ({ ...f, order: i })), OVERLAYS), null);
});

test("EVSE charging uses real power (W/kW) or the Charging state, not the limit", () => {
  const { plan } = load();
  const st = (power, unit, op) => ({
    "sensor.evse_charging_power": { state: String(power), attributes: { unit_of_measurement: unit } },
    "sensor.evse_charging_operational_state": { state: op, attributes: {} },
    "number.evse_charging_power_limit": { state: "7400", attributes: { unit_of_measurement: "W" } },
  });
  assert.equal(plan.evseCharging(st(0, "W", "Available"), CABLE).charging, false);
  assert.equal(plan.evseCharging(st(80, "W", "SuspendedEV"), CABLE).charging, false);
  assert.equal(plan.evseCharging(st(100, "W", "Preparing"), CABLE).charging, false);
  assert.equal(plan.evseCharging(st(101, "W", "Preparing"), CABLE).charging, true);
  assert.equal(plan.evseCharging(st(7.2, "kW", "Available"), CABLE).charging, true);
  assert.equal(plan.evseCharging(st(7.2, "kW", "Available"), CABLE).watts, 7200);
  assert.equal(plan.evseCharging(st(0.05, "kW", "SuspendedEVSE"), CABLE).charging, false);
  assert.equal(plan.evseCharging(st("unavailable", "W", "Charging"), CABLE).charging, true);
  assert.equal(plan.evseCharging({}, CABLE).charging, false);
});

test("alarm modes follow the dashboard and Alarmo supported_features", () => {
  const { sec } = load();
  const alarmo = { state: "disarmed", attributes: { supported_features: 14, code_format: null, code_arm_required: false } };
  assert.deepEqual([...sec.availableModes(alarmo, ["disarmed", "armed_night", "armed_away"])], ["disarmed", "armed_night", "armed_away"]);
  assert.deepEqual([...sec.availableModes(alarmo, ["disarmed", "armed_home", "armed_away"])], ["disarmed", "armed_away"]);
  assert.deepEqual([...sec.availableModes({ attributes: { supported_features: 1 } }, null)], ["disarmed", "armed_home"]);
});

test("alarm code is asked only when Alarmo requires it", () => {
  const { sec } = load();
  const none = { attributes: { code_format: null } };
  const num = { attributes: { code_format: "number", code_arm_required: false } };
  const numArm = { attributes: { code_format: "number", code_arm_required: true } };
  assert.equal(sec.needsCode("alarm_disarm", none), false);
  assert.equal(sec.needsCode("alarm_arm_away", none), false);
  assert.equal(sec.needsCode("alarm_disarm", num), true);
  assert.equal(sec.needsCode("alarm_arm_away", num), false);
  assert.equal(sec.needsCode("alarm_arm_away", numArm), true);
});

test("presence: three states, full text only for aria/title and the dropdown", () => {
  const { sec } = load();
  const now = new Date().toISOString();
  assert.equal(sec.presenceState({ state: "on" }), "on");
  assert.equal(sec.presenceState({ state: "off" }), "off");
  assert.equal(sec.presenceState({ state: "unavailable" }), "na");
  assert.equal(sec.presenceState({ state: "unknown" }), "na");
  assert.equal(sec.presenceState(undefined), "na");
  assert.match(sec.presenceText({ name: "Cocina / comedor" }, { state: "on", last_changed: now }), /^Cocina \/ comedor: Detección · \d{2}:\d{2}$/);
  assert.match(sec.presenceText({ name: "Estar" }, { state: "off", last_changed: now }), /^Estar: Sin detección · \d{2}:\d{2}$/);
  assert.equal(sec.presenceText({ name: "Baño" }, { state: "unavailable" }), "Baño: No disponible");
});

test("white-border crop only applies to the reference image size", () => {
  const { plan } = load();
  const floors = [{ id: "a", name: "PlantaBaja", order: 1 }, { id: "b", name: "Planta1", order: 2 }];
  const crop = plan.cropFor(floors[0], floors, 1425, 736, OVERLAYS);
  assert.ok(crop && crop.x > 0 && crop.y > 0 && crop.x + crop.w < 1425 && crop.y + crop.h < 736);
  // Otra imagen subida por el usuario: sin recorte, coordenadas intactas.
  assert.equal(plan.cropFor(floors[0], floors, 1600, 900, OVERLAYS), null);
  const p1 = plan.cropFor(floors[1], floors, 1315, 652, OVERLAYS);
  assert.ok(p1);
  assert.match(plan.clipInset(p1), /^inset\(\d+\.\d\dpx \d+\.\d\dpx \d+\.\d\dpx \d+\.\d\dpx\)$/);
});

test("elements outside the crop are shown at the nearest point inside", () => {
  const { plan } = load();
  const floors = [{ id: "a", name: "PlantaBaja", order: 1 }];
  const crop = plan.cropFor(floors[0], floors, 1425, 736, OVERLAYS);
  // Dentro: no se mueve.
  const clima = { x: 559, y: 356, width: 33, height: 31, rotation: 0 };
  assert.deepEqual({ ...plan.placeInCrop(clima, crop) }, { x: 559, y: 356, moved: false });
  // Recolocación explícita (Depuradora, en la esquina blanca).
  const dep = plan.placeInCrop({ entity_id: "switch.depuradora", x: 0, y: 5, width: 74, height: 60 }, crop);
  assert.equal(dep.moved, true);
  assert.ok(dep.x >= crop.x && dep.y >= crop.y);
  // Genérico, con giro de 90°: la caja visible queda dentro del recorte.
  const door = { entity_id: "cover.x", x: 1182, y: 354, width: 400, height: 30, rotation: 90 };
  const p = plan.placeInCrop(door, crop);
  const cx = p.x + door.width / 2;
  assert.ok(cx + door.height / 2 <= crop.x + crop.w + 0.01);
  // Sin recorte (modo edición): coordenadas guardadas.
  assert.deepEqual({ ...plan.placeInCrop(door, null) }, { x: 1182, y: 354, moved: false });
  assert.deepEqual([...plan.clampPoint(5, 400, crop, 0)], [crop.x, 400]);
});

test("Seguridad layout: alarm card + Zonas popover, same floor dock, nav order", () => {
  const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const secSrc = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  const pane = html.slice(html.indexOf('id="appSeguridad"'), html.indexOf('id="appNav"'));
  assert.match(pane, /id="secAlarmCard"/);
  assert.match(pane, /id="secZonesBtn"[^>]*aria-haspopup="dialog"/);
  assert.match(pane, /id="secZonesPop"[^>]*role="dialog"/);
  assert.match(pane, /class="sec-dock"[\s\S]*id="secFloorSwitcher"/);
  for (const gone of ["secOpen", "secPresence", "sec-side"]) assert.doesNotMatch(pane, new RegExp(gone));
  // Coche y cable solo en Dispositivos.
  assert.doesNotMatch(secSrc, /HADomoticsPlan\.render\(/);
  assert.match(secSrc, /e\.key !== "Escape"/);
  const navStart = html.indexOf('id="appNav"');
  const nav = html.slice(navStart, html.indexOf("</nav>", navStart));
  const order = [...nav.matchAll(/data-app="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["seguridad", "dispositivos", "energia"]);
});

test("Detecciones: discreet button next to Zonas, one popover at a time, three colours", () => {
  const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const secSrc = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  const css = fs.readFileSync(path.join(STATIC, "seguridad", "css", "security.css"), "utf8");
  const tools = html.slice(html.indexOf('class="sec-tools"'), html.indexOf('id="secCanvasWrapper"'));
  assert.ok(tools.indexOf('id="secZonesBtn"') > 0);
  assert.ok(tools.indexOf('id="secZonesBtn"') < tools.indexOf('id="secDetBtn"'));
  assert.match(tools, /class="sec-det-btn sec-tool-btn" id="secDetBtn"[^>]*aria-haspopup="dialog"/);
  assert.match(html, /id="secDetPop"[^>]*role="dialog"/);
  assert.match(html, /id="secDetClose"[^>]*aria-label="Cerrar"/);
  // En el plano solo el nombre; el estado completo en aria-label/title.
  assert.match(secSrc, /<span class="tag" aria-hidden="true">\$\{esc\(p\.name\)\}<\/span>/);
  assert.match(secSrc, /d\.setAttribute\("aria-label", full\)/);
  assert.doesNotMatch(secSrc, /PERSONA/);
  // Abrir uno cierra el otro; botón otra vez, X, Esc y clic fuera cierran.
  assert.match(secSrc, /if \(open\) Object\.keys\(POPS\)\.forEach\(\(other\) => \{ if \(other !== name\) setPopOpen\(other, false\); \}\)/);
  assert.match(secSrc, /setPopOpen\(name, !isOpen\(name\)\)/);
  assert.match(secSrc, /card && card\.contains\(e\.target\)/);
  for (const v of ["--pres-on: #ef4444", "--pres-off: #22c55e", "--pres-na: #64748b"]) assert.ok(css.includes(v), v);
  assert.match(css, /\.presence\.on \.dot \{[^}]*var\(--pres-on\)/);
  assert.match(css, /\.presence\.off \.dot \{[^}]*var\(--pres-off\)/);
  assert.match(css, /\.presence\.unavailable \.dot \{[^}]*var\(--pres-na\)/);
});

test("sources: no stored alarm code, cable is non-interactive and respects reduced motion", () => {
  const secSrc = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  const css = fs.readFileSync(path.join(STATIC, "css", "style.css"), "utf8");
  const app = fs.readFileSync(path.join(STATIC, "js", "app.js"), "utf8");
  assert.doesNotMatch(secSrc, /localStorage|sessionStorage|document\.cookie/);
  assert.match(secSrc, /code\.value = ""/);
  assert.match(css, /svg\.plan-overlay \{[^}]*pointer-events: none/);
  assert.match(css, /@keyframes evse-flow \{\s*from \{ stroke-dashoffset: 24; \}\s*to \{ stroke-dashoffset: 0; \}/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.evse-cable\.charging \.evse-cable-flow \{ animation: none/);
  // Botones/escenas muestran su nombre en el plano
  assert.match(app, /type === "button" \|\| type === "custom"/);
  assert.match(app, /seguridad: \{ pane: "appSeguridad"/);
});

// ---------------------------------------------------------------------------
// 3.5.1 — editar en Seguridad y elementos fuera del plano
// ---------------------------------------------------------------------------

test("explicitly placed elements (outside true/false) skip the legacy clamp and relocation", () => {
  const { plan } = load();
  const floors = [{ id: "a", name: "PlantaBaja", order: 1 }];
  const crop = plan.cropFor(floors[0], floors, 1425, 736, OVERLAYS);
  const dia = { entity_id: "scene.dia", x: 40, y: 760, width: 60, height: 40, outside: true };
  assert.deepEqual({ ...plan.placeInCrop(dia, crop) }, { x: 40, y: 760, moved: false });
  const inside = { entity_id: "scene.dia", x: 300, y: 300, width: 60, height: 40, outside: false };
  assert.deepEqual({ ...plan.placeInCrop(inside, crop) }, { x: 300, y: 300, moved: false });
  // Sin el campo: elemento antiguo, se sigue recolocando como en 3.5.0.
  assert.equal(plan.placeInCrop({ entity_id: "scene.dia", x: 40, y: 760, width: 60, height: 40 }, crop).moved, true);
});

test("outside detection uses the centre of the rotated visual box", () => {
  const { plan } = load();
  const drawing = { x: 100, y: 100, w: 800, h: 400 };
  const box = plan.visualBox({ width: 200, height: 20, rotation: 90 }, 0, 0);
  assert.ok(Math.abs(box.w - 20) < 1e-9 && Math.abs(box.h - 200) < 1e-9);
  assert.equal(plan.isOutside({ x: 120, y: 120, w: 20, h: 20 }, drawing), false);
  assert.equal(plan.isOutside({ x: 60, y: 300, w: 30, h: 30 }, drawing), true);
  assert.equal(plan.isOutside({ x: 85, y: 300, w: 40, h: 20 }, drawing), false); // centro dentro
  assert.equal(plan.isOutside({ x: 300, y: 520, w: 40, h: 40 }, drawing), true);
});

test("clampBox keeps a box inside the visible rect with the smallest move", () => {
  const { plan } = load();
  const r = { x: 0, y: 0, w: 100, h: 50 };
  assert.deepEqual({ ...plan.clampBox({ x: -20, y: 10, w: 10, h: 10 }, r) }, { x: 0, y: 10, w: 10, h: 10 });
  assert.deepEqual({ ...plan.clampBox({ x: 95, y: 45, w: 10, h: 10 }, r) }, { x: 90, y: 40, w: 10, h: 10 });
  assert.deepEqual({ ...plan.clampBox({ x: 30, y: 20, w: 10, h: 10 }, r) }, { x: 30, y: 20, w: 10, h: 10 });
});

test("computeFit makes room for outside elements without shrinking the drawing below 85%", () => {
  const { plan } = load();
  const drawing = { x: 0, y: 0, w: 1000, h: 500 };
  // Sin extras: ajuste normal, centrado.
  let f = plan.computeFit({ aw: 1000, ah: 1000, drawing });
  assert.equal(f.scale, 1);
  assert.equal(f.oy, 250);
  // Extra debajo con sitio vertical: misma escala, el conjunto se centra.
  f = plan.computeFit({ aw: 1000, ah: 1000, drawing, extras: [{ x: 50, y: 600, w: 80, h: 60 }] });
  assert.equal(f.scale, 1);
  assert.ok(f.oy + 660 * f.scale <= 1000 && f.oy >= 0);
  // Extra a la izquierda sin sitio: se reduce, pero nunca por debajo del 85%.
  f = plan.computeFit({ aw: 1000, ah: 1000, drawing, extras: [{ x: -600, y: 100, w: 50, h: 50 }] });
  assert.ok(Math.abs(f.scale - 0.85) < 1e-9);
  // En edición (minRatio 0) cabe todo.
  f = plan.computeFit({ aw: 1000, ah: 1000, drawing, extras: [{ x: -600, y: 100, w: 50, h: 50 }], minRatio: 0 });
  assert.ok(f.ox + -600 * f.scale >= -0.5 && f.ox + 1000 * f.scale <= 1000.5);
});

test("Seguridad drop: fractions of the image plus the outside flag", () => {
  const { sec } = load();
  const drawing = { x: 68, y: 20, w: 1290, h: 690 };
  const out = sec.dropRecord(20.7, 139, 1425, 736, drawing);
  assert.equal(out.outside, true);
  assert.equal(out.x, Math.round((20.7 / 1425) * 1e5) / 1e5);
  assert.equal(sec.dropRecord(464, 395, 1425, 736, drawing).outside, false);
  assert.equal(sec.dropRecord(-100, 395, 1425, 736, drawing).x < 0, true);
});

test("sources: Seguridad pencil next to the floor chips, admin-only save, free drag", () => {
  const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const dock = html.slice(html.indexOf('id="secDock"'), html.indexOf("</div>", html.indexOf('id="secEditBtn"')));
  assert.ok(dock.indexOf('id="secFloorSwitcher"') < dock.indexOf('id="secEditBtn"'));
  assert.match(html, /id="secEditBtn"[^>]*aria-pressed="false"/);
  const css = fs.readFileSync(path.join(STATIC, "seguridad", "css", "security.css"), "utf8");
  assert.match(css, /\.sec-edit-btn\s*\{[^}]*order:\s*2/);
  const js = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  assert.match(js, /\/api\/security\/positions/);
  assert.match(js, /method:\s*"PUT"/);
  const app = fs.readFileSync(path.join(STATIC, "js", "app.js"), "utf8");
  const dragCode = app.slice(app.indexOf("function finishElementDrop"), app.indexOf("function finishElementDrop") + 4000);
  assert.ok(!/Math\.max\(0,/.test(dragCode), "drag must allow positions outside the image");
  assert.match(app, /outside:\s*/);
});

// ---------------------------------------------------------------------------
// 3.5.1 — zonas conmutables y sirena
// ---------------------------------------------------------------------------

function stubEl() {
  const cls = new Set(["hidden"]);
  const el = {
    style: {}, dataset: {}, attrs: {}, textContent: "", value: "", hidden: false, disabled: false, children: [], childElementCount: 0, innerHTML: "",
    classList: {
      add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c),
      toggle: (c, on) => { const v = on === undefined ? !cls.has(c) : !!on; if (v) cls.add(c); else cls.delete(c); return v; },
    },
    setAttribute(k, v) { el.attrs[k] = String(v); }, getAttribute(k) { return el.attrs[k]; },
    addEventListener() {}, focus() {}, contains() { return false; },
    querySelector() { return stubEl(); }, querySelectorAll() { return []; }, getBoundingClientRect() { return { bottom: 0, width: 0, height: 0 }; },
    appendChild(c) { el.children.push(c); return c; }, remove() {}, replaceChildren() {}, insertBefore(c) { return c; },
  };
  return el;
}

function loadWithDom(fetchImpl) {
  const els = {};
  const calls = [];
  const sandbox = {
    console, Intl, Date,
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() { return 1; }, clearInterval() {},
    requestAnimationFrame() { return 1; },
    fetch: async (url, opts) => { calls.push({ url, opts }); return fetchImpl(url, opts); },
    location: { pathname: "/" },
    document: {
      addEventListener() {}, activeElement: null,
      getElementById(id) { if (!els[id]) els[id] = stubEl(); return els[id]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return stubEl(); },
      createElementNS() { return stubEl(); },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "js", "plan_overlays.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8"), sandbox);
  const sec = sandbox.HADomoticsSecurity;
  const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hadomotics", "security_map.json"), "utf8"));
  MAP.presence = [];
  MAP.user = { admin: true };
  sec._setMap(MAP);
  return { sec, els, calls, MAP };
}

const PISCINA = "input_boolean.notificacion_alarma_piscina";
const SIREN = "siren.heiman_warningdevice_ef_3_0";

test("zone switch: immediate state, admin endpoint, rollback when it fails", async () => {
  let ok = true;
  const { sec, calls } = loadWithDom(async () => ({ ok, status: ok ? 200 : 403, json: async () => (ok ? { ok: true } : { error: "Administrator access required" }) }));
  sec._setStates({ [PISCINA]: { entity_id: PISCINA, state: "on" } });
  const p = sec.toggleZone(PISCINA);
  assert.equal(sec.shownState(PISCINA), "off"); // al momento
  assert.equal(await p, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/security/control");
  assert.deepEqual(JSON.parse(calls[0].opts.body), { entity_id: PISCINA, service: "turn_off" });
  // Falla (p. ej. 403 de un no administrador): vuelve al estado real.
  ok = false;
  sec._setStates({ [PISCINA]: { entity_id: PISCINA, state: "on" } });
  delete sec.pending[PISCINA];
  const q = sec.toggleZone(PISCINA);
  assert.equal(sec.shownState(PISCINA), "off");
  assert.equal(await q, false);
  assert.equal(sec.shownState(PISCINA), "on");
  assert.equal(sec.pending[PISCINA], undefined);
});

test("Probar sirena asks «Sonará la sirena real» and never fires without confirmation", async () => {
  const { sec, els, calls } = loadWithDom(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
  sec._setStates({ [SIREN]: { entity_id: SIREN, state: "off" } });
  assert.equal(sec.SIREN_TEST_TEXT, "Sonará la sirena real. ¿Probar la sirena?");
  // Cancelar: ninguna llamada.
  let p = sec.testSiren();
  assert.equal(els.secConfirmText.textContent, sec.SIREN_TEST_TEXT);
  assert.equal(els.secConfirm.classList.contains("hidden"), false);
  assert.equal(calls.length, 0);
  els.secConfirmNo.onclick();
  assert.equal(await p, false);
  assert.equal(calls.length, 0);
  // Confirmar: siren.turn_on con confirm: true (igual que el interruptor de Lovelace).
  p = sec.testSiren();
  els.secConfirmYes.onclick();
  assert.equal(await p, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].opts.body), { entity_id: SIREN, service: "turn_on", confirm: true });
  // Sonando: el mismo botón la para sin confirmación.
  sec._setStates({ [SIREN]: { entity_id: SIREN, state: "on" } });
  delete sec.pending[SIREN];
  assert.equal(await sec.testSiren(), true);
  assert.deepEqual(JSON.parse(calls[1].opts.body), { entity_id: SIREN, service: "turn_off" });
});

test("inside Home Assistant zones and siren use hass.callService as the user", async () => {
  const { sec, calls } = loadWithDom(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  // Sin HA embebido en este sandbox: comprobamos el código fuente.
  const js = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  assert.match(js, /await hass\.callService\(domain, service, data\)/);
  assert.equal(calls.length, 0);
  // La sirena solo se ofrece a administradores.
  assert.equal(sec.isAdmin(), true);
  assert.match(js, /hass\.user\.is_admin === true/);
  assert.match(js, /MAP\.user && MAP\.user\.admin/);
});

test("sources: Sirena button next to Zonas/Detecciones, hidden by default, one popover at a time", () => {
  const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const tools = html.slice(html.indexOf('class="sec-tools"'), html.indexOf('id="secCanvasWrapper"'));
  assert.ok(tools.indexOf('id="secZonesBtn"') < tools.indexOf('id="secDetBtn"'));
  assert.ok(tools.indexOf('id="secDetBtn"') < tools.indexOf('id="secSirenBtn"'));
  assert.match(tools, /id="secSirenBtn" hidden/);
  assert.match(tools, /class="sec-siren-btn sec-tool-btn"/);
  const js = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  assert.match(js, /sirena: \{ pop: "secSirenPop", btn: "secSirenBtn"/);
  // Solo testSiren llama a siren.turn_on, y siempre después de confirmDlg.
  const ons = js.match(/applyControl\(e\.siren, "turn_on"/g) || [];
  assert.equal(ons.length, 1);
  assert.ok(js.indexOf("confirmDlg(SIREN_TEST_TEXT") < js.indexOf('applyControl(e.siren, "turn_on"'));
});

// ---------------------------------------------------------------------------
// 3.5.2 — cambio de planta: una respuesta antigua no pisa la planta elegida
// ---------------------------------------------------------------------------

function deferredFetch() {
  const waiting = {};
  const impl = (url) => new Promise((resolve) => { waiting[url] = resolve; });
  const answer = (url, body) => waiting[url]({ ok: true, status: 200, json: async () => body });
  return { impl, answer, waiting };
}

const tick = () => new Promise((r) => setImmediate(r));

test("Seguridad floors: a late floor response never overwrites the floor picked last", async () => {
  const net = deferredFetch();
  const { sec, els } = loadWithDom(net.impl);
  // Arranque: PlantaBaja tarda; el usuario pulsa Planta1 antes de que llegue.
  const first = sec.selectFloor("pb");
  assert.equal(els.secCanvas.classList.contains("sec-loading"), true); // no se deja el plano anterior
  const second = sec.selectFloor("p1");
  assert.equal(sec.currentFloorId, "p1");
  net.answer("/api/floors/p1", { id: "p1", name: "Planta1", image: "p1.png", elements: [] });
  await second;
  assert.equal(els.secFloorImage.src, "/api/images/p1.png"); // sin «?t=»: reutilizable
  const p1Load = els.secFloorImage.onload;
  net.answer("/api/floors/pb", { id: "pb", name: "PlantaBaja", image: "pb.png", elements: [] });
  await first;
  await tick();
  assert.equal(els.secFloorImage.src, "/api/images/p1.png"); // la respuesta tardía se descarta
  assert.equal(els.secFloorImage.onload, p1Load);
  assert.equal(els.secEmpty.textContent, "Cargando plano…");
});

test("Seguridad floors: a late image load of the previous floor is ignored", async () => {
  const net = deferredFetch();
  const { sec, els } = loadWithDom(net.impl);
  const a = sec.selectFloor("p1");
  net.answer("/api/floors/p1", { id: "p1", name: "Planta1", image: "p1.png", elements: [] });
  await a;
  const staleLoad = els.secFloorImage.onload;
  const staleError = els.secFloorImage.onerror;
  const b = sec.selectFloor("pb");
  net.answer("/api/floors/pb", { id: "pb", name: "PlantaBaja", image: "pb.png", elements: [] });
  await b;
  els.secFloorImage.dataset.hdApplied = "1";
  staleError(); // un error tardío de Planta1 no cambia la imagen de PlantaBaja
  assert.equal(els.secFloorImage.src, "/api/images/pb.png");
  staleLoad(); // ni su carga tardía la muestra
  assert.equal(els.secCanvas.classList.contains("sec-loading"), true);
});

test("Dispositivos floors: stale responses are dropped and the last click always counts", () => {
  const app = fs.readFileSync(path.join(STATIC, "js", "app.js"), "utf8");
  const sel = app.slice(app.indexOf("async function selectFloor"), app.indexOf("function confirmDeleteFloor"));
  assert.match(sel, /const seq = \+\+floorSelectSeq;/);
  assert.match(sel, /requestedFloorId = floorId;/);
  assert.ok(sel.indexOf("if (seq !== floorSelectSeq) return;") < sel.indexOf("currentFloor = floor;"));
  assert.match(app, /const target = requestedFloorId \|\| \(currentFloor && currentFloor\.id\);/);
  const canvas = app.slice(app.indexOf("function renderFloorCanvas"), app.indexOf("function _getElementStateText"));
  assert.doesNotMatch(canvas, /\?t=\$\{Date\.now\(\)\}/);
  assert.match(canvas, /img\.onload = \(\) => \{\s*if \(!currentFloor \|\| currentFloor\.id !== floorId\) return;/);
  const secJs = fs.readFileSync(path.join(STATIC, "seguridad", "js", "security.js"), "utf8");
  assert.doesNotMatch(secJs, /api\/images\/\$\{floor\.image\}\?t=/);
});


test("gardenExtra reserves a full-width band under the drawing without moving existing boxes", () => {
  const { plan } = load();
  const drawing = { x: 80, y: 40, w: 1000, h: 500 };
  const existing = { x: -120, y: 100, w: 60, h: 48 };
  const reserve = plan.gardenReservePx(800);
  assert.ok(reserve >= 56 && reserve <= 96);
  const garden = plan.gardenExtra(drawing, 1200, 800, reserve);
  assert.ok(garden);
  assert.equal(garden.y, drawing.y + drawing.h);
  const s = Math.min(1200 / drawing.w, (800 - reserve) / drawing.h);
  assert.ok(Math.abs(garden.w - 1200 / s) < 1e-6);
  assert.ok(garden.w >= drawing.w - 1e-6, "garden is at least as wide as the drawing");
  assert.ok(Math.abs((garden.x + garden.w / 2) - (drawing.x + drawing.w / 2)) < 1e-6);
  assert.ok(Math.abs(garden.h - reserve / s) < 1e-6);
  // When height limits the scale, the band extends past the drawing sides.
  const wide = plan.gardenExtra(drawing, 1200, 500, 80);
  assert.ok(wide.w > drawing.w);
  assert.equal(wide.y, drawing.y + drawing.h);
  // Existing element stays put; it is only unioned with the garden.
  const before = { ...existing };
  const fit = plan.computeFit({
    aw: 1200, ah: 800, drawing,
    extras: [existing, garden],
    minRatio: 0.85,
  });
  assert.deepEqual(existing, before);
  assert.ok(fit.scale >= 0.85 * Math.min(1200 / 1000, 800 / 500) - 1e-9);
  const gardenBottom = (fit.oy + (garden.y + garden.h) * fit.scale);
  assert.ok(gardenBottom <= 800 + 0.5, "garden stays inside the viewport");
  const drawingBottom = fit.oy + (drawing.y + drawing.h) * fit.scale;
  assert.ok(drawingBottom <= gardenBottom + 0.5, "garden sits under the drawing");
});

test("gardenBoxFromFit spans the visible width under the drawing", () => {
  const { plan } = load();
  const drawing = { x: 0, y: 0, w: 1000, h: 500 };
  const box = plan.gardenBoxFromFit(drawing, 0.8, 40, 1200, 80);
  assert.equal(box.y, 500);
  assert.equal(box.h, 100);
  assert.equal(box.x, -50);
  assert.equal(box.w, 1500);
});
