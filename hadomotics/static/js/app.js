/* =========================================================
   HADomotics – Configuration Panel Application
   ========================================================= */

"use strict";

function panelRoot() {
  let path = window.location.pathname.replace(/\/+$/, "");
  if (path.endsWith("/index.html")) path = path.slice(0, -"/index.html".length);
  if (path.endsWith("/energia")) path = path.slice(0, -"/energia".length);
  if (path.endsWith("/seguridad")) path = path.slice(0, -"/seguridad".length);
  return path;
}

const API = panelRoot();
window.HADomotics = window.HADomotics || {};
window.HADomotics.panelRoot = panelRoot;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let floors = [];
let currentFloor = null;
let floorSelectSeq = 0;      // número del último cambio de planta pedido
let requestedFloorId = null; // planta pedida la última (aunque aún no haya llegado)
let currentElement = null;
let pendingPlacement = false;
let dragState = null;
let resizeState = null;
let viewMode = true;
let entityStates = {};
let statePollingTimer = null;
let stateEventSource = null;
let swipeTriggered = false;
// Escala actual del plano (px de pantalla por px de la imagen original).
let floorScale = 1;

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------
function setHaConnectionStatus(online) {
  ["haConnIndicatorFixed", "haConnIndicatorHeader"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.classList.toggle("online", !!online);
    el.classList.toggle("offline", !online);
    el.title = online ? "HA connected" : "HA disconnected";
  });
}

function $(id) { return document.getElementById(id); }

function show(el, display = "flex") {
  if (typeof el === "string") el = $(el);
  el.style.display = display;
}

function hide(el) {
  if (typeof el === "string") el = $(el);
  el.style.display = "none";
}

function toast(msg, type = "info", duration = 3000) {
  const container = $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="material-icons">${
    type === "success" ? "check_circle" : type === "error" ? "error" : "info"
  }</span> ${escapeHtml(msg)}`;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function apiFetch(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/** Home Assistant frontend, when this panel is shown inside ingress. */
function embeddedHass() {
  try {
    if (!window.parent || window.parent === window) return null;
    const root = window.parent.document.querySelector("home-assistant");
    if (root && root.hass) return root.hass;
  } catch (err) {
    // Not embedded, or the parent frame is not readable.
  }
  return null;
}

/**
 * Device actions go through the signed-in Home Assistant user when the panel
 * is inside ingress, so they follow that user's permissions. The add-on
 * service proxy is only the fallback (administrator ingress, or direct
 * access with a token).
 */
async function callAddonOrHass(domain, service, data) {
  const hass = embeddedHass();
  if (hass && typeof hass.callService === "function") {
    await hass.callService(domain, service, data || {});
    return;
  }
  await apiFetch(`/api/ha/services/${domain}/${service}`, {
    method: "POST",
    body: JSON.stringify(data || {}),
  });
}

// ---------------------------------------------------------------------------
// Dynamic form fields + Element properties
// ---------------------------------------------------------------------------

function updateActionFields() {
  const action = $("propTapAction").value;
  const posGroup = $("positionGroup");
  const svcGroup = $("serviceGroup");
  const dataGroup = $("serviceDataGroup");

  if (HA_APPL() && HA_APPL().isAppliance($("propType").value)) {
    [posGroup, svcGroup, dataGroup].forEach((g) => { if (g) g.style.display = "none"; });
    return;
  }
  if (posGroup) posGroup.style.display = (action === "set_position") ? "block" : "none";
  if (svcGroup) svcGroup.style.display = (action === "call-service") ? "block" : "none";
  if (dataGroup) dataGroup.style.display = (action === "call-service") ? "block" : "none";
}

function openElementProps(el) {
  currentElement = el;
  $("propElementId").value = el.id;
  $("propLabel").value = el.label || "";
  $("propType").value = el.type || "button";
  $("propEntityId").value = el.entity_id || "";
  $("propIcon").value = el.icon || "";
  if ($("propSvgIcon")) $("propSvgIcon").value = el.svg_icon || "auto";
  if ($("propIconShape")) $("propIconShape").value = (el.icon_shape === "square") ? "square" : "round";
  applianceFormFor(el);
  $("propColorOn").value = el.color_on || "#4CAF50";
  $("propColorOff").value = el.color_off || "#9E9E9E";
  $("propTapAction").value = el.tap_action || "toggle";
  $("propWidth").value = el.width || 60;
  $("propHeight").value = el.height || 30;
  $("propRotation").value = el.rotation || 0;

  if ($("propPosition")) $("propPosition").value = el.position || 50;
  if ($("propService")) $("propService").value = el.service || "";
  if ($("propServiceData")) $("propServiceData").value = el.service_data || "";
  if ($("propStatePosition")) $("propStatePosition").value = el.state_position || "bottom";

  show("propertiesPanel");
  updateActionFields();
  $("propTapAction").onchange = updateActionFields;
}

// ---------------------------------------------------------------------------
// Electrodomésticos en el formulario: entidad principal + entidades por rol
// ---------------------------------------------------------------------------

let formStates = null;
/** Estados para las listas del formulario (en edición no hay sondeo en vivo). */
async function statesForForm() {
  const hass = embeddedHass();
  if (hass && hass.states) return hass.states;
  if (Object.keys(entityStates).length) return entityStates;
  if (formStates) return formStates;
  try {
    const list = await apiFetch("/api/ha/states");
    formStates = {};
    list.forEach((s) => { formStates[s.entity_id] = s; });
  } catch (err) {
    formStates = {};
  }
  return formStates;
}

function fillEntityDatalist(id, statesMap, domain) {
  let dl = document.getElementById(id);
  if (!dl) {
    dl = document.createElement("datalist");
    dl.id = id;
    document.body.appendChild(dl);
  }
  const ids = Object.keys(statesMap || {}).filter((e) => !domain || e.startsWith(`${domain}.`)).sort();
  dl.innerHTML = ids.map((e) => `<option value="${escapeHtml(e)}"></option>`).join("");
}

/** Muestra u oculta el bloque de electrodoméstico según el tipo elegido. */
function applianceFormFor(el) {
  const group = $("applianceGroup");
  if (!group) return;
  const type = $("propType").value;
  const HA = HA_APPL();
  const k = HA ? HA.kind(type) : null;
  group.style.display = k ? "block" : "none";
  document.querySelectorAll(".non-appliance-only").forEach((g) => { g.style.display = k ? "none" : ""; });
  if (!k) {
    updateActionFields();
    return;
  }
  ["positionGroup", "serviceGroup", "serviceDataGroup"].forEach((id) => { if ($(id)) $(id).style.display = "none"; });
  $("applianceHint").textContent = k.main_hint || "";
  const current = (el && el.type === type && el.appliance_entities) || {};
  renderApplianceRoles(type, current);
  statesForForm().then((sm) => {
    fillEntityDatalist("entityOptions", sm, null);
    for (const r of Object.values(k.roles || {})) fillEntityDatalist(`entityOptions-${r.domain}`, sm, r.domain);
  });
}

function renderApplianceRoles(type, values) {
  const HA = HA_APPL();
  const k = HA ? HA.kind(type) : null;
  const box = $("applianceRoles");
  if (!k || !box) return;
  box.innerHTML = Object.entries(k.roles || {}).map(([role, r]) => `
    <label class="appl-role-row">
      <span>${escapeHtml(r.label || role)}</span>
      <input type="text" data-role="${escapeHtml(role)}" list="entityOptions-${escapeHtml(r.domain)}"
             placeholder="${escapeHtml(r.domain)}.…" value="${escapeHtml(values[role] || "")}" />
    </label>`).join("");
}

function readApplianceRoles() {
  const out = {};
  document.querySelectorAll("#applianceRoles input[data-role]").forEach((inp) => {
    const v = inp.value.trim();
    if (v) out[inp.dataset.role] = v;
  });
  return out;
}

async function detectApplianceEntities() {
  const HA = HA_APPL();
  const type = $("propType").value;
  const main = $("propEntityId").value.trim();
  if (!HA || !HA.isAppliance(type)) return;
  if (!main) {
    toast("Elige primero la entidad principal del aparato", "warn");
    return;
  }
  try {
    await statesForForm();
    const res = await HA.discover(type, main);
    const merged = Object.assign(readApplianceRoles(), res.roles);
    renderApplianceRoles(type, merged);
    const n = Object.keys(res.roles).length;
    toast(n ? `${n} entidades encontradas en el mismo dispositivo` : "No se encontraron entidades del aparato: asígnalas a mano", n ? "success" : "warn");
  } catch (err) {
    toast(`No se pudieron leer las entidades del dispositivo: ${err.message}`, "error");
  }
}

function saveElementProps(e) {
  e.preventDefault();
  if (!currentElement || !currentFloor) return;

  const data = {
    label: $("propLabel").value.trim(),
    type: $("propType").value,
    entity_id: $("propEntityId").value.trim(),
    icon: $("propIcon").value.trim(),
    svg_icon: $("propSvgIcon") ? $("propSvgIcon").value : "auto",
    icon_shape: $("propIconShape") ? $("propIconShape").value : "round",
    color_on: $("propColorOn").value,
    color_off: $("propColorOff").value,
    tap_action: $("propTapAction").value,
    width: parseInt($("propWidth").value) || 60,
    height: parseInt($("propHeight").value) || 30,
    rotation: parseFloat($("propRotation").value) || 0,
    position: parseInt($("propPosition")?.value) || 50,
    service: $("propService")?.value?.trim() || "",
    service_data: $("propServiceData")?.value?.trim() || "",
    state_position: $("propStatePosition")?.value || "bottom",
  };

  if (isApplianceEl(data)) data.appliance_entities = readApplianceRoles();

  apiFetch(`/api/floors/${currentFloor.id}/elements/${currentElement.id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  })
    .then(() => {
      toast("Element saved", "success");
      selectFloor(currentFloor.id);
    })
    .catch((err) => toast(`Error saving: ${err.message}`, "error"));
}

async function applyBulkColors(scope) {
  const colorOn = $("bulkColorOn")?.value;
  const colorOff = $("bulkColorOff")?.value;
  if (!colorOn || !colorOff) return;

  if (scope === "floor") {
    if (!currentFloor) {
      toast("Selecciona una planta primero", "warn");
      return;
    }
    const n = (currentFloor.elements || []).length;
    if (n === 0) {
      toast("Esta planta no tiene elementos", "warn");
      return;
    }
    if (!confirm(`¿Aplicar estos colores a los ${n} elementos de "${currentFloor.name}"?`)) return;
  } else {
    if (!confirm("¿Aplicar estos colores a TODOS los elementos de todas las plantas?")) return;
  }

  try {
    const result = await apiFetch("/api/elements/colors", {
      method: "PUT",
      body: JSON.stringify({
        color_on: colorOn,
        color_off: colorOff,
        scope,
        floor_id: currentFloor ? currentFloor.id : undefined,
      }),
    });
    if (currentFloor) {
      await selectFloor(currentFloor.id);
    }
    if (currentElement) {
      $("propColorOn").value = colorOn;
      $("propColorOff").value = colorOff;
      currentElement.color_on = colorOn;
      currentElement.color_off = colorOff;
    }
    toast(`Colores aplicados a ${result.updated} elemento(s)`, "success");
  } catch (err) {
    toast(`Error applying colors: ${err.message}`, "error");
  }
}

// ---------------------------------------------------------------------------
// Floor list rendering
// ---------------------------------------------------------------------------

/** Icono SVG del elemento (element_icons.js), con su estado actual. */
function elementIconSvg(el) {
  const I = window.HADomoticsIcons;
  if (!I) return "";
  return I.forElement(el, el && el.entity_id ? entityStates[el.entity_id] : null, entityStates);
}

const HA_APPL = () => window.HADomoticsAppliances;
function isApplianceEl(el) {
  return !!(el && HA_APPL() && HA_APPL().isAppliance(el.type));
}

const APPLIANCE_BADGE = { fridge: "#7dd3fc", dishwasher: "#a78bfa", vacuum: "#34d399" };

function iconShapeOf(el) {
  const I = window.HADomoticsIcons;
  if (I && typeof I.shape === "function") return I.shape(el) === "square" ? "square" : "round";
  return el && el.icon_shape === "square" ? "square" : "round";
}

function badgeSizeOf(el) {
  const w = Number(el && el.width) || 48;
  const h = Number(el && el.height) || 48;
  const side = Math.min(w, h);
  if (side >= 40) return Math.round(Math.min(64, Math.max(40, side)));
  return 44;
}

function badgeColorOf(el) {
  if (isApplianceEl(el)) return APPLIANCE_BADGE[el.type] || "#38bdf8";
  const classes = elementStateClasses(el);
  const on = classes.includes("el-on") || classes.includes("running");
  return on ? (el.color_on || "#4CAF50") : (el.color_off || "#9E9E9E");
}

/** Aro, fondo y contraste del icono unificado (redondo o cuadrado). */
function applyElementBadge(div, el) {
  if (!div || !el) return;
  div.classList.remove("icon-shape-round", "icon-shape-square");
  div.classList.add("icon-shape-" + iconShapeOf(el));
  const color = badgeColorOf(el);
  const classes = elementStateClasses(el);
  const filled = (!isApplianceEl(el) && classes.includes("el-on")) || classes.includes("running");
  div.style.setProperty("--badge-color", color);
  div.style.setProperty("--badge-size", badgeSizeOf(el) + "px");
  div.style.background = "transparent";
  div.style.setProperty("--el-fg", filled ? _iconColorFor(color) : color);
  const iconEl = div.querySelector(".el-icon");
  const rotation = parseFloat(el.rotation) || 0;
  if (iconEl) iconEl.style.transform = rotation ? `rotate(${-rotation}deg)` : "";
}


/** Clases de estado del elemento: el-on / el-off / el-unavailable y, en
 *  electrodomésticos, running / alert. */
function elementStateClasses(el) {
  const I = window.HADomoticsIcons;
  const out = [];
  const sc = I ? I.stateClass(el, el && el.entity_id ? entityStates[el.entity_id] : null) : "";
  if (sc) out.push(`el-${sc}`);
  if (isApplianceEl(el)) out.push(...HA_APPL().stateClasses(el));
  return out;
}

function typeIcon(type) {
  const map = {
    button: "toggle_on",
    light: "lightbulb",
    sensor: "sensors",
    indicator: "fiber_manual_record",
    climate: "thermostat",
    cover: "curtains",
    camera: "videocam",
    custom: "widgets",
  };
  return map[type] || "widgets";
}

function renderFloorList() {
  const ul = $("floorList");
  ul.innerHTML = "";
  const sorted = [...floors].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  sorted.forEach((f) => {
    const li = document.createElement("li");
    li.dataset.id = f.id;
    if (currentFloor && currentFloor.id === f.id) li.classList.add("active");
    li.innerHTML = `
      <span class="material-icons">${f.has_image ? "map" : "crop_landscape"}</span>
      <span class="floor-name">${escapeHtml(f.name)}</span>
      <span class="item-actions">
        <button class="icon-btn btn-delete-floor" data-id="${f.id}" title="Delete floor">
          <span class="material-icons">delete</span>
        </button>
      </span>`;
    li.addEventListener("click", (e) => {
      if (!e.target.closest(".btn-delete-floor")) selectFloor(f.id);
    });
    li.querySelector(".btn-delete-floor").addEventListener("click", (e) => {
      e.stopPropagation();
      confirmDeleteFloor(f.id, f.name);
    });
    ul.appendChild(li);
  });
  renderFloorSwitcher();
}

function renderFloorSwitcher() {
  const container = $("floorSwitcher");
  if (!container) return;

  container.innerHTML = "";

  if (!floors || floors.length === 0) {
    container.style.display = "none";
    return;
  }

  const sorted = [...floors].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  sorted.forEach((f) => {
    const btn = document.createElement("button");
    btn.className = "floor-btn" + (currentFloor && currentFloor.id === f.id ? " active" : "");
    btn.textContent = f.name;
    btn.title = `Ir a ${f.name}`;
    btn.addEventListener("click", () => {
      // Se compara con la última planta pedida, no con la que ya está
      // cargada: si no, volver a la planta anterior mientras la otra aún
      // carga no hacía nada y acababa apareciendo la otra.
      const target = requestedFloorId || (currentFloor && currentFloor.id);
      if (target !== f.id) {
        selectFloor(f.id);
      }
    });
    container.appendChild(btn);
  });
}

// ---------------------------------------------------------------------------
// Element list rendering
// ---------------------------------------------------------------------------

function renderElementList(elements) {
  const ul = $("elementList");
  ul.innerHTML = "";
  if (!elements || elements.length === 0) {
    ul.innerHTML = '<li style="padding:8px 16px;color:var(--text-secondary);font-style:italic;font-size:.82rem">No elements yet</li>';
    return;
  }
  elements.forEach((el) => {
    const li = document.createElement("li");
    li.dataset.id = el.id;
    if (currentElement && currentElement.id === el.id) li.classList.add("active");
    li.innerHTML = `
      <span class="el-list-icon">${elementIconSvg(el)}</span>
      <span>${escapeHtml(el.label || el.entity_id || "Unnamed")}</span>
      <span class="item-actions">
        <button class="icon-btn btn-delete-el" data-id="${el.id}" title="Delete">
          <span class="material-icons">delete</span>
        </button>
      </span>`;
    li.addEventListener("click", (e) => {
      if (!e.target.closest(".btn-delete-el")) openElementProps(el);
    });
    li.querySelector(".btn-delete-el").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteElement(el.id);
    });
    ul.appendChild(li);
  });
}

// ---------------------------------------------------------------------------
// Floor canvas rendering
// ---------------------------------------------------------------------------

function renderFloorCanvas(floor) {
  const fc = $("floorCanvas");
  const ep = $("imagePlaceholder");
  const cc = $("canvasContainer");
  const img = $("floorImage");

  show("floorCanvas", "block");
  hide("emptyState");

  if (!floor.image) {
    show(ep, "flex");
    hide(cc);
  } else {
    hide(ep);
    show(cc, "inline-block");
    delete img.dataset.baseWidth;
    delete img.dataset.baseHeight;
    delete img.dataset.hdApplied;
    // La URL ya es única por imagen (nombre uuid): sin «?t=» el navegador la
    // reutiliza en vez de descargarla entera en cada cambio de planta.
    const originalSrc = `${API}/api/images/${floor.image}`;
    const floorId = floor.id;
    img.onerror = () => {
      if (!currentFloor || currentFloor.id !== floorId) return;
      // Si la versión HD no carga, volver a la imagen original.
      if (img.dataset.hdApplied === "1") {
        delete img.dataset.baseWidth;
        delete img.dataset.baseHeight;
        img.dataset.hdApplied = "failed";
        img.src = originalSrc;
      }
    };
    img.src = originalSrc;
    img.onload = () => {
      if (!currentFloor || currentFloor.id !== floorId) return;
      // Planta con versión HD de la misma imagen: se carga conservando las
      // medidas originales como coordenadas de los elementos.
      if (window.HADomoticsPlan && window.HADomoticsPlan.maybeUseHd(img, floor, floors)) return;
      renderElements(floor.elements || []);
      // Ajustar cuando la imagen ya tiene tamaño: antes solo se hacía 50 ms
      // después de pedirla y, con la red del coche, aún no había cargado.
      fitFloorPlan();
    };
    setTimeout(fitFloorPlan, 50);
  }
}

/** Returns a short display string for sensor / climate / cover state */
function _getElementStateText(el) {
  if (isApplianceEl(el)) return HA_APPL().badgeText(el);
  if ((el.type === "button" || el.type === "custom") && (!el.entity_id || !entityStates[el.entity_id])) {
    return _labelWithOnOff(el, null);
  }
  if (!el.entity_id || !entityStates[el.entity_id]) return "";
  const s = entityStates[el.entity_id];
  const state = s.state;
  const unit = (s.attributes && s.attributes.unit_of_measurement) || "";
  const type = el.type || "";

  // Numeric sensors and climate
  if (type === "sensor" || type === "climate" || type === "indicator") {
    if (state === "unavailable" || state === "unknown") return "";
    return unit ? `${state} ${unit}` : String(state);
  }

  // Botones y escenas: sin nombre visible el plano solo mostraba un icono.
  // Se muestra el nombre y, si la entidad es de encendido/apagado, su estado.
  if (type === "button" || type === "custom") {
    return _labelWithOnOff(el, s);
  }

  // Covers: show percentage if available, otherwise open/closed
  if (type === "cover") {
    const pos = s.attributes && s.attributes.current_position;
    if (typeof pos === "number") return `${pos}%`;
    return String(state);
  }

  return "";
}

const ON_OFF_DOMAINS = new Set(["switch", "input_boolean", "light", "fan", "automation", "binary_sensor", "siren", "lock"]);

/** "Nombre · ON/OFF" para interruptores; solo el nombre para escenas/scripts. */
function _labelWithOnOff(el, s) {
  const label = String(el.label || "").trim();
  const domain = String(el.entity_id || "").split(".")[0];
  const state = s ? String(s.state) : "";
  if (ON_OFF_DOMAINS.has(domain) && (state === "on" || state === "off")) {
    const onOff = state === "on" ? "ON" : "OFF";
    return label ? `${label} · ${onOff}` : onOff;
  }
  return label;
}

function renderElements(elements) {
  const cc = $("canvasContainer");
  // Los electrodomésticos leen su propio estado: dárselo antes de pintar.
  if (window.HADomoticsAppliances) window.HADomoticsAppliances.update(entityStates);
  cc.querySelectorAll(".element-overlay").forEach((e) => e.remove());

  cc.classList.toggle("view-mode", viewMode);
  const crop = currentPlanCrop();

  elements.forEach((el) => {
    const div = document.createElement("div");
    const statePos = el.state_position || "bottom";
    

    div.className = "element-overlay icon-badge" + (viewMode ? " view-mode" : "") +
      (statePos !== "none" ? ` state-pos-${statePos}` : "") +
      " icon-shape-" + iconShapeOf(el) +
      (isApplianceEl(el) ? ` appliance-el appliance-${el.type}` : "");
    elementStateClasses(el).forEach((c) => div.classList.add(c));
    div.dataset.id = el.id;

    const rotation = parseFloat(el.rotation) || 0;
    const stateText = _getElementStateText(el);

    // Con el plano recortado (modo vista) los elementos que caen fuera del
    // dibujo se muestran en el punto más cercano dentro; no se guarda nada.
    const pos = window.HADomoticsPlan ? window.HADomoticsPlan.placeInCrop(el, crop) : { x: el.x, y: el.y, moved: false };
    if (pos.moved) div.classList.add("crop-moved");
    if (el.outside === true) div.classList.add("outside-plan");
    div.style.left = `${pos.x}px`;
    div.style.top = `${pos.y}px`;
    div.style.width = `${el.width}px`;
    div.style.height = `${el.height}px`;
    div.style.background = "transparent";
    div.style.transform = `rotate(${rotation}deg)`;
    div.style.transformOrigin = "center center";
    div.style.position = "absolute";

    if (!viewMode && currentElement && currentElement.id === el.id) {
      div.classList.add("selected");
    }

    div.innerHTML = `
      <span class="el-icon">${elementIconSvg(el)}</span>
      <span class="el-label">${escapeHtml(el.label || "")}</span>
      ${stateText && statePos !== "none" ? `<span class="el-state">${escapeHtml(stateText)}</span>` : ""}
      ${!viewMode ? '<div class="resize-handle"></div>' : ""}
    `;
    applyElementBadge(div, el);

    if (!viewMode) {
      // Eventos de puntero (ratón, dedo y lápiz). Con solo «mouse*», en pantallas
      // táctiles (tablet, WebView de Android) el navegador nunca envía mousemove
      // mientras se arrastra con el dedo y el elemento no se movía.
      div.addEventListener("pointerdown", (e) => {
        if (e.target.classList.contains("resize-handle")) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        dragState = {
          pointerId: e.pointerId,
          elemId: el.id,
          startX: e.clientX,
          startY: e.clientY,
          // Posición actual en pantalla (no la del último render): tras soltar
          // el elemento no se vuelve a dibujar y «pos» quedaba desfasada, así
          // que el segundo arrastre saltaba desde la posición antigua.
          origX: Number.isFinite(parseFloat(div.style.left)) ? parseFloat(div.style.left) : pos.x,
          origY: Number.isFinite(parseFloat(div.style.top)) ? parseFloat(div.style.top) : pos.y,
          moved: false,
        };
        // Las propiedades se abren al soltar: abrir el panel ahora reajusta el
        // plano bajo el dedo y el elemento «salta» al empezar a arrastrar.
      });

      const resizeHandle = div.querySelector(".resize-handle");
      if (resizeHandle) {
        resizeHandle.addEventListener("pointerdown", (e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          resizeState = {
            pointerId: e.pointerId,
            elemId: el.id,
            startX: e.clientX,
            startY: e.clientY,
            origW: el.width,
            origH: el.height,
          };
        });
      }
    } else {
      div.addEventListener("click", (ev) => {
        if (swipeTriggered) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        handleElementTap(el, div);
      });
    }

    cc.appendChild(div);
  });
  renderDrawingOutline(crop);
  renderPlanOverlay();
  if (viewMode) keepOutsideElementsVisible();
}

/** En edición, contorno discontinuo del dibujo: lo de fuera es el fondo. */
function renderDrawingOutline(crop) {
  const cc = $("canvasContainer");
  const img = $("floorImage");
  if (!cc) return;
  cc.querySelectorAll(":scope > .plan-drawing-outline").forEach((e) => e.remove());
  if (viewMode || !img) return;
  const w = parseFloat(img.dataset.baseWidth) || img.naturalWidth;
  const h = parseFloat(img.dataset.baseHeight) || img.naturalHeight;
  const d = crop || { x: 0, y: 0, w, h };
  const o = document.createElement("div");
  o.className = "plan-drawing-outline";
  o.style.left = `${d.x}px`;
  o.style.top = `${d.y}px`;
  o.style.width = `${d.w}px`;
  o.style.height = `${d.h}px`;
  o.title = "Dibujo del plano: fuera de esta línea, el elemento queda en el fondo";
  cc.appendChild(o);
}

/** Franja bajo el dibujo (jardín) donde se colocan elementos fuera del plano.
 *  No modifica las coordenadas guardadas de los elementos existentes. */
function renderGardenZone(garden) {
  const cc = $("canvasContainer");
  if (!cc) return;
  cc.querySelectorAll(":scope > .plan-garden-zone").forEach((e) => e.remove());
  if (!garden || !(garden.h > 0) || !(garden.w > 0)) return;
  const z = document.createElement("div");
  z.className = "plan-garden-zone" + (viewMode ? " is-view" : " is-edit");
  z.style.left = `${garden.x}px`;
  z.style.top = `${garden.y}px`;
  z.style.width = `${garden.w}px`;
  z.style.height = `${garden.h}px`;
  z.title = "Jardín: zona fuera del plano de la casa";
  if (!viewMode) {
    const lab = document.createElement("span");
    lab.className = "plan-garden-label";
    lab.textContent = "Jardín";
    z.appendChild(lab);
  }
  cc.insertBefore(z, cc.firstChild);
}

/** Recorte de bordes blancos del plano actual (vista y edición: en edición
 *  se ve lo mismo que en vista, y alrededor queda fondo libre). */
const CROP_LABEL_MARGIN = 18;
// En edición, margen libre alrededor del dibujo (fracción) para soltar
// elementos en el fondo, fuera del plano.
const EDIT_OUTSIDE_MARGIN = 0.12;
let floorVisibleRect = null;
let floorDrawingRect = null;
function currentPlanCrop() {
  const img = $("floorImage");
  if (!img || !currentFloor || !window.HADomoticsPlan) return null;
  const w = parseFloat(img.dataset.baseWidth) || img.naturalWidth;
  const h = parseFloat(img.dataset.baseHeight) || img.naturalHeight;
  if (!w || !h) return null;
  return window.HADomoticsPlan.cropFor(currentFloor, floors, w, h);
}

/** Capa de dibujo fija del plano (Tesla, cable del cargador). */
function renderPlanOverlay() {
  const cc = $("canvasContainer");
  const img = $("floorImage");
  if (!cc || !img || !currentFloor || !window.HADomoticsPlan) return;
  const w = parseFloat(img.dataset.baseWidth) || img.naturalWidth;
  const h = parseFloat(img.dataset.baseHeight) || img.naturalHeight;
  if (!w || !h) return;
  window.HADomoticsPlan.render(cc, currentFloor, floors, w, h);
  window.HADomoticsPlan.update(cc, currentFloor, floors, entityStates);
}

// ---------------------------------------------------------------------------
// View / Interact mode helpers
// ---------------------------------------------------------------------------

/** Color del icono legible sobre el fondo del elemento (claro → icono oscuro). */
function _iconColorFor(bg) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(bg || "").trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.45 ? "#0f172a" : "#ffffff";
}

function _getElementBackground(el) {
  if (isApplianceEl(el)) return "transparent";
  if (el.entity_id && entityStates[el.entity_id]) {
    const state = entityStates[el.entity_id].state;
    const isOn = ["on", "open", "home", "active", "heating", "cooling", "true"].includes(
      state.toLowerCase()
    );
    return isOn ? (el.color_on || "#4CAF50") : (el.color_off || "#9E9E9E");
  }
  return el.color_off || "#9E9E9E";
}

function updateElementStates() {
  // Antes del guard: si los estados llegan antes que la planta, el panel ya los tiene.
  if (window.HADomoticsAppliances) window.HADomoticsAppliances.update(entityStates);
  if (!currentFloor || !$("canvasContainer")) return;
  if (window.HADomoticsPlan) {
    window.HADomoticsPlan.update($("canvasContainer"), currentFloor, floors, entityStates);
  }
  (currentFloor.elements || []).forEach((el) => {
    const overlay = $("canvasContainer").querySelector(`[data-id="${el.id}"]`);
    if (!overlay) return;

    overlay.style.background = "transparent";
    overlay.classList.remove("el-on", "el-off", "el-unavailable", "running", "alert", "unavailable");
    elementStateClasses(el).forEach((c) => overlay.classList.add(c));
    const iconEl = overlay.querySelector(".el-icon");
    if (iconEl) {
      const svg = elementIconSvg(el);
      if (iconEl.innerHTML !== svg) iconEl.innerHTML = svg;
    }
    applyElementBadge(overlay, el);

    // Update live state text
    const statePos = el.state_position || "bottom";
    const stateText = _getElementStateText(el);
    // actualizar clase de posición
    overlay.classList.remove("state-pos-top", "state-pos-bottom", "state-pos-left", "state-pos-right");
    if (statePos !== "none") overlay.classList.add(`state-pos-${statePos}`);

    let stateEl = overlay.querySelector(".el-state");
    if (stateText && statePos !== "none") {
      if (!stateEl) {
        stateEl = document.createElement("span");
        stateEl.className = "el-state";
        overlay.appendChild(stateEl);
      }
      stateEl.textContent = stateText;
    } else if (stateEl) {
      stateEl.remove();
    }
  });
}

async function fetchEntityStates() {
  try {
    const states = await apiFetch("/api/ha/states");
    entityStates = {};
    states.forEach((s) => { entityStates[s.entity_id] = s; });
    updateElementStates();
  } catch (err) {
    console.debug("HADomotics: could not fetch HA states", err);
  }
}

function pullParentStates() {
  const hass = embeddedHass();
  if (!hass || !hass.states) {
    setHaConnectionStatus(false);
    return;
  }
  entityStates = hass.states;
  updateElementStates();
  setHaConnectionStatus(hass.connected !== false);
}

function startStatePolling() {
  stopStatePolling();
  // Inside ingress the frontend already holds live entity state for this user.
  if (embeddedHass()) {
    pullParentStates();
    statePollingTimer = setInterval(pullParentStates, 1000);
    return;
  }
  fetchEntityStates();

  try {
    stateEventSource = new EventSource(`${API}/api/ha/stream`);
    stateEventSource.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "connected") {
          setHaConnectionStatus(!!msg.ha_ws);
        } else if (msg.type === "states" && Array.isArray(msg.states)) {
          entityStates = {};
          msg.states.forEach((s) => { entityStates[s.entity_id] = s; });
          updateElementStates();
          setHaConnectionStatus(true);
        } else if (msg.type === "state_changed" && msg.state) {
          entityStates[msg.state.entity_id] = msg.state;
          updateElementStates();
          setHaConnectionStatus(true);
        }
      } catch (e) {
        console.debug("HADomotics SSE parse error", e);
      }
    };
    stateEventSource.onerror = () => {
      setHaConnectionStatus(false);
      if (!statePollingTimer) {
        statePollingTimer = setInterval(fetchEntityStates, 15000);
      }
    };
  } catch (e) {
    setHaConnectionStatus(false);
    statePollingTimer = setInterval(fetchEntityStates, 5000);
  }
}

function stopStatePolling() {
  if (stateEventSource) {
    stateEventSource.close();
    stateEventSource = null;
  }
  if (statePollingTimer) {
    clearInterval(statePollingTimer);
    statePollingTimer = null;
  }
  entityStates = {};
}

// ---------------------------------------------------------------------------
// Quick Position Modal
// ---------------------------------------------------------------------------
function showQuickPositionModal(el) {
  const modal = $("quickPositionModal");
  const grid = $("quickPositionGrid");
  const title = $("quickPositionTitle");

  title.textContent = `Select position for ${el.label || el.entity_id}`;
  grid.innerHTML = "";

  const positions = [100, 75, 50, 25, 0];

  positions.forEach((pos) => {
    const btn = document.createElement("button");
    btn.className = "btn btn-secondary quick-pos-btn";
    btn.textContent = `${pos}%`;
    btn.onclick = async () => {
      hide(modal);
      try {
        await callAddonOrHass("cover", "set_cover_position", {
          entity_id: el.entity_id,
          position: pos,
        });
        await fetchEntityStates();
        toast(`Cover set to ${pos}%`, "success");
      } catch (err) {
        toast(`Failed to set position: ${err.message}`, "error");
      }
    };
    grid.appendChild(btn);
  });

  show(modal, "flex");
}

// ---------------------------------------------------------------------------
// Handle tap in View Mode
// ---------------------------------------------------------------------------
async function handleElementTap(el, overlayEl) {
  // Electrodomésticos: su ventana de estado y acciones.
  if (isApplianceEl(el)) {
    HA_APPL().open(el);
    return;
  }
  const action = el.tap_action || "toggle";

  if (action === "none") return;

  if (!el.entity_id && action !== "call-service") {
    toast("No entity configured for this element", "warn");
    return;
  }

  if (action === "more-info") {
    const stateObj = entityStates[el.entity_id];
    const stateStr = stateObj ? stateObj.state : "unknown";
    const friendly = (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) || el.label || el.entity_id;
    toast(`${friendly}: ${stateStr}`, "info", 4000);
    return;
  }

  if (action === "navigate") {
    toast(`Navigate: ${el.navigate_path || "(no path configured)"}`, "info", 3000);
    return;
  }

  overlayEl.style.opacity = "0.5";
  overlayEl.style.pointerEvents = "none";

  try {
    if (action === "set_position") {
      const position = parseInt(el.position) || 50;
      await callAddonOrHass("cover", "set_cover_position", {
        entity_id: el.entity_id,
        position,
      });
    }
    else if (action === "quick-position") {
      showQuickPositionModal(el);
      overlayEl.style.opacity = "";
      overlayEl.style.pointerEvents = "";
      return;
    }
    else if (action === "call-service") {
      if (!el.service) {
        toast("No service configured", "error");
        return;
      }
      const [domain, serviceName] = el.service.split(".");
      let data = {};
      try {
        data = el.service_data ? JSON.parse(el.service_data) : {};
      } catch (e) {
        toast("Invalid JSON in Service Data", "error");
        return;
      }
      if (!data.entity_id && el.entity_id) {
        data.entity_id = el.entity_id;
      }
      await callAddonOrHass(domain, serviceName, data);
    }
    else {
      const [domain] = el.entity_id.split(".");
      await callAddonOrHass(domain, "toggle", { entity_id: el.entity_id });
    }

    await fetchEntityStates();
    toast("Action executed successfully", "success", 1500);
  } catch (err) {
    console.error("HADomotics action failed:", err);
    toast(`Action failed: ${err.message}`, "error");
  } finally {
    if (action !== "quick-position") {
      overlayEl.style.opacity = "";
      overlayEl.style.pointerEvents = "";
    }
  }
}

// ---------------------------------------------------------------------------
// Mode switching
// ---------------------------------------------------------------------------

function setViewMode(enabled) {
  viewMode = enabled;
  document.body.classList.toggle("view-mode-active", enabled);
  const btn = $("btnToggleMode");
  const sidebar = $("sidebar");
  const toggleBtn = $("btnToggleSidebar");
  const floorSwitcher = $("floorSwitcher");

  if (floorSwitcher) {
    if (enabled) {
      floorSwitcher.style.display = "flex";
      renderFloorSwitcher();
    } else {
      floorSwitcher.style.display = "none";
    }
  }

  if (sidebar) {
    if (enabled) {
      sidebar.classList.add("collapsed");
      if (toggleBtn) {
        const icon = toggleBtn.querySelector(".material-icons");
        if (icon) icon.textContent = "chevron_right";
        toggleBtn.title = "Show Sidebar";
      }
    } else {
      sidebar.classList.remove("collapsed");
      if (toggleBtn) {
        const icon = toggleBtn.querySelector(".material-icons");
        if (icon) icon.textContent = "chevron_left";
        toggleBtn.title = "Hide Sidebar";
      }
    }
  }

  const backupSection = $("backupSection");
  if (backupSection) {
    backupSection.style.display = enabled ? "none" : "block";
  }
  const bulkColorsSection = $("bulkColorsSection");
  if (bulkColorsSection) {
    bulkColorsSection.style.display = enabled ? "none" : "block";
  }

  if (enabled) {
    if (pendingPlacement) {
      pendingPlacement = false;
      if ($("canvasContainer")) $("canvasContainer").style.cursor = "";
    }
    hide("propertiesPanel");
    currentElement = null;
    btn.innerHTML = '<span class="material-icons">edit</span> Edit Mode';
    btn.classList.add("active");
    btn.title = "Switch to Edit Mode";
    document.querySelectorAll(".edit-only").forEach((el) => hide(el));
    $("btnAddElement").disabled = true;
    startStatePolling();
  } else {
    btn.innerHTML = '<span class="material-icons">visibility</span> View Mode';
    btn.classList.remove("active");
    btn.title = "Switch to View Mode";
    document.querySelectorAll(".edit-only").forEach((el) => {
      if (el.tagName === "LABEL" || el.tagName === "BUTTON") {
        show(el, "inline-flex");
      } else {
        show(el, "inline");
      }
    });
    $("btnAddElement").disabled = false;
    stopStatePolling();
  }

  if (currentFloor && currentFloor.image) {
    renderElements(currentFloor.elements || []);
  }
  setTimeout(fitFloorPlan, 50);
}

// ---------------------------------------------------------------------------
// Otras funciones
// ---------------------------------------------------------------------------

// Cada cambio de planta tiene su número: si el usuario cambia otra vez antes
// de que llegue la respuesta, la respuesta antigua se descarta (antes la que
// llegaba la última ganaba, aunque no fuera la planta pulsada la última).
async function selectFloor(floorId) {
  const seq = ++floorSelectSeq;
  requestedFloorId = floorId;
  try {
    const floor = await apiFetch(`/api/floors/${floorId}`);
    if (seq !== floorSelectSeq) return;
    currentFloor = floor;
    currentElement = null;
    document.querySelectorAll("#floorList li").forEach((li) => {
      li.classList.toggle("active", li.dataset.id === floorId);
    });
    show("elementSection");
    show("editorToolbar");
    renderElementList(currentFloor.elements || []);
    renderFloorCanvas(currentFloor);
    hide("propertiesPanel");
    renderFloorSwitcher();
    setTimeout(fitFloorPlan, 50);
  } catch (err) {
    if (seq !== floorSelectSeq) return;
    requestedFloorId = currentFloor ? currentFloor.id : null; // se puede volver a pulsar
    toast(`Error loading floor: ${err.message}`, "error");
  }
}

function confirmDeleteFloor(id, name) {
  if (!confirm(`Delete floor "${name}" and all its elements?`)) return;
  deleteFloor(id);
}

async function deleteFloor(id) {
  try {
    await apiFetch(`/api/floors/${id}`, { method: "DELETE" });
    floors = floors.filter((f) => f.id !== id);
    if (currentFloor && currentFloor.id === id) {
      currentFloor = null;
      hide("elementSection");
      hide("editorToolbar");
      hide("floorCanvas");
      show("emptyState", "flex");
      hide("propertiesPanel");
    }
    renderFloorList();
    toast("Floor deleted", "success");
  } catch (err) {
    toast(`Error deleting floor: ${err.message}`, "error");
  }
}

async function uploadImage(file) {
  if (!currentFloor) return;
  const formData = new FormData();
  formData.append("image", file);
  try {
    const res = await fetch(`${API}/api/floors/${currentFloor.id}/image`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    await selectFloor(currentFloor.id);
    await loadFloors();
    toast("Image uploaded", "success");
  } catch (err) {
    toast(`Upload failed: ${err.message}`, "error");
  }
}

function startPlacement() {
  pendingPlacement = true;
  $("toolbarHint").textContent = "👆 Click on the floor plan to place the element";
  $("canvasContainer").style.cursor = "crosshair";
}

async function placeElementAt(x, y) {
  pendingPlacement = false;
  $("toolbarHint").textContent = "Click on the image to place an element";
  $("canvasContainer").style.cursor = "default";

  try {
    const body = { x, y, type: "button", label: "New Element" };
    const HP = window.HADomoticsPlan;
    if (HP && HP.isOutside && floorDrawingRect) {
      const box = HP.visualBox ? HP.visualBox({ width: 60, height: 30 }, x, y) : { x, y, w: 60, h: 30 };
      body.outside = HP.isOutside(box, floorDrawingRect);
    }
    const el = await apiFetch(`/api/floors/${currentFloor.id}/elements`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    currentFloor.elements = currentFloor.elements || [];
    currentFloor.elements.push(el);
    renderElements(currentFloor.elements);
    renderElementList(currentFloor.elements);
    openElementProps(el);
    toast("Element added – configure it in the panel", "success");
  } catch (err) {
    toast(`Error adding element: ${err.message}`, "error");
  }
}

async function deleteElement(elemId) {
  if (!currentFloor) return;
  if (!confirm("Delete this element?")) return;
  try {
    await apiFetch(`/api/floors/${currentFloor.id}/elements/${elemId}`, { method: "DELETE" });
    currentFloor.elements = currentFloor.elements.filter((e) => e.id !== elemId);
    if (currentElement && currentElement.id === elemId) {
      currentElement = null;
      hide("propertiesPanel");
    }
    renderElements(currentFloor.elements);
    renderElementList(currentFloor.elements);
    toast("Element deleted", "success");
  } catch (err) {
    toast(`Error deleting element: ${err.message}`, "error");
  }
}

// ---------------------------------------------------------------------------
// Drag / resize
// ---------------------------------------------------------------------------

/** Solo el puntero que empezó el gesto (un segundo dedo no lo interrumpe). */
function samePointer(state, e) {
  return !!state && (state.pointerId == null || e.pointerId == null || state.pointerId === e.pointerId);
}

document.addEventListener("pointermove", async (e) => {
  if (dragState && !samePointer(dragState, e)) return;
  if (resizeState && !samePointer(resizeState, e)) return;
  if (dragState || resizeState) e.preventDefault();
  if (dragState) {
    const dx = (e.clientX - dragState.startX) / floorScale;
    const dy = (e.clientY - dragState.startY) / floorScale;
    // Sin límite: se puede arrastrar fuera del dibujo, al fondo.
    const newX = dragState.origX + dx;
    const newY = dragState.origY + dy;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) dragState.moved = true;
    const el = currentFloor.elements.find((x) => x.id === dragState.elemId);
    if (el) {
      el.x = newX;
      el.y = newY;
      const overlay = $("canvasContainer").querySelector(`[data-id="${el.id}"]`);
      if (overlay) {
        overlay.style.left = `${newX}px`;
        overlay.style.top = `${newY}px`;
      }
      if (currentElement && currentElement.id === el.id) {
        currentElement.x = newX;
        currentElement.y = newY;
      }
    }
  }

  if (resizeState) {
    const dx = (e.clientX - resizeState.startX) / floorScale;
    const dy = (e.clientY - resizeState.startY) / floorScale;
    const el = currentFloor.elements.find((x) => x.id === resizeState.elemId);
    if (el) {
      el.width = Math.max(20, resizeState.origW + dx);
      el.height = Math.max(20, resizeState.origH + dy);
      const overlay = $("canvasContainer").querySelector(`[data-id="${el.id}"]`);
      if (overlay) {
        overlay.style.width = `${el.width}px`;
        overlay.style.height = `${el.height}px`;
      }
      if (currentElement && currentElement.id === el.id) {
        $("propWidth").value = Math.round(el.width);
        $("propHeight").value = Math.round(el.height);
      }
    }
  }
});

async function endElementGesture(e) {
  if (e && dragState && !samePointer(dragState, e)) return;
  if (e && resizeState && !samePointer(resizeState, e)) return;
  if (dragState) {
    const st = dragState;
    dragState = null;
    const el = currentFloor.elements.find((x) => x.id === st.elemId);
    // Un clic sin arrastrar (para abrir propiedades) no cambia nada guardado.
    if (el && st.moved) {
      const placed = finishElementDrop(el);
      await apiFetch(`/api/floors/${currentFloor.id}/elements/${el.id}`, {
        method: "PUT",
        body: JSON.stringify({ x: placed.x, y: placed.y, outside: placed.outside }),
      }).catch(() => {});
    }
    if (el) openElementProps(el);
  }
  if (resizeState) {
    const el = currentFloor.elements.find((x) => x.id === resizeState.elemId);
    if (el) {
      await apiFetch(`/api/floors/${currentFloor.id}/elements/${el.id}`, {
        method: "PUT",
        body: JSON.stringify({ width: el.width, height: el.height }),
      }).catch(() => {});
    }
    resizeState = null;
  }
}
document.addEventListener("pointerup", endElementGesture);
// El sistema puede cancelar el gesto (p. ej. una notificación): se guarda lo movido.
document.addEventListener("pointercancel", endElementGesture);

/** Al soltar: queda dentro de la zona visible y se marca si está fuera del
 *  dibujo (fondo). Un elemento marcado «fuera» nunca se recoloca dentro. */
function finishElementDrop(el) {
  const HP = window.HADomoticsPlan;
  let x = Number(el.x) || 0, y = Number(el.y) || 0;
  let outside = false;
  if (HP && HP.visualBox) {
    const box = HP.visualBox(el, x, y);
    if (floorVisibleRect) {
      const c = HP.clampBox(box, floorVisibleRect);
      x += c.x - box.x;
      y += c.y - box.y;
    }
    outside = HP.isOutside(HP.visualBox(el, x, y), floorDrawingRect);
  }
  x = Math.round(x * 10) / 10;
  y = Math.round(y * 10) / 10;
  el.x = x;
  el.y = y;
  el.outside = outside;
  const overlay = $("canvasContainer").querySelector(`[data-id="${el.id}"]`);
  if (overlay) {
    overlay.style.left = `${x}px`;
    overlay.style.top = `${y}px`;
    overlay.classList.toggle("outside-plan", outside);
  }
  if (currentElement && currentElement.id === el.id) {
    currentElement.x = x;
    currentElement.y = y;
    currentElement.outside = outside;
  }
  return { x, y, outside };
}

// ---------------------------------------------------------------------------
// Load floors
// ---------------------------------------------------------------------------

async function loadFloors() {
  try {
    floors = await apiFetch("/api/floors");
    renderFloorList();
  } catch (err) {
    toast(`Could not load floors: ${err.message}`, "error");
  }
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

// Módulos activos (HDModules, ver modules.js). Sin él, todo activo.
function moduleEnabled(key) {
  return !window.HDModules || window.HDModules.isEnabled(key);
}


document.addEventListener("DOMContentLoaded", async () => {
  if (window.HDModules && window.HDModules.ready) await window.HDModules.ready;
  // Dispositivos desactivado: ni planos, ni sondeo de estados, ni gestos.
  const devicesOn = moduleEnabled("dispositivos");
  if (devicesOn) {
    if (window.HADomoticsPlan) await window.HADomoticsPlan.load();
    if (window.HADomoticsAppliances) await window.HADomoticsAppliances.load();
    await loadFloors();
    setViewMode(true);

    if (floors.length > 0) {
      const sorted = [...floors].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      await selectFloor(sorted[0].id);
    }
  }

  const duplicateBtn = $("btnDuplicateElement");
  if (duplicateBtn) {
    duplicateBtn.addEventListener("click", async () => {
      if (!currentElement || !currentFloor) return;

      try {
        const copy = { ...currentElement };
        delete copy.id;
        copy.label = (currentElement.label || "") + " (copy)";

        const newEl = await apiFetch(`/api/floors/${currentFloor.id}/elements`, {
          method: "POST",
          body: JSON.stringify(copy),
        });

        currentFloor.elements = currentFloor.elements || [];
        currentFloor.elements.push(newEl);
        renderElements(currentFloor.elements);
        renderElementList(currentFloor.elements);
        openElementProps(newEl);
        toast("Element duplicated", "success");
      } catch (err) {
        toast(`Error duplicating: ${err.message}`, "error");
      }
    });
  }

  const btnApplyColorsFloor = $("btnApplyColorsFloor");
  if (btnApplyColorsFloor) {
    btnApplyColorsFloor.addEventListener("click", () => applyBulkColors("floor"));
  }
  const btnApplyColorsAll = $("btnApplyColorsAll");
  if (btnApplyColorsAll) {
    btnApplyColorsAll.addEventListener("click", () => applyBulkColors("all"));
  }

  const exportBtn = $("btnExportConfig");
  if (exportBtn) exportBtn.addEventListener("click", exportConfiguration);

  const importBtn = $("btnImportConfig");
  if (importBtn) importBtn.addEventListener("click", () => $("importFileInput").click());

  const importInput = $("importFileInput");
  if (importInput) importInput.addEventListener("change", (e) => {
    if (e.target.files[0]) importConfiguration(e.target.files[0]);
    e.target.value = "";
  });

  $("btnAddFloor").addEventListener("click", () => {
    $("newFloorName").value = "";
    show("addFloorModal");
    $("newFloorName").focus();
  });

  $("btnConfirmAddFloor").addEventListener("click", async () => {
    const name = $("newFloorName").value.trim();
    if (!name) { toast("Please enter a floor name", "warn"); return; }
    try {
      const floor = await apiFetch("/api/floors", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      floors.push({ id: floor.id, name: floor.name, order: floor.order, has_image: false });
      renderFloorList();
      hide("addFloorModal");
      selectFloor(floor.id);
      toast(`Floor "${name}" created`, "success");
    } catch (err) {
      toast(`Error: ${err.message}`, "error");
    }
  });

  $("btnCancelAddFloor").addEventListener("click", () => hide("addFloorModal"));

  $("newFloorName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btnConfirmAddFloor").click();
    if (e.key === "Escape") $("btnCancelAddFloor").click();
  });

  $("imageUpload").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) uploadImage(file);
    e.target.value = "";
  });

  document.querySelector(".toolbar-label").addEventListener("click", () => {
    $("imageUpload").click();
  });

  $("btnUploadFromPlaceholder").addEventListener("click", () => $("imageUpload").click());

  $("btnDeleteImage").addEventListener("click", async () => {
    if (!currentFloor || !currentFloor.image) return;
    if (!confirm("Remove the floor plan image?")) return;
    try {
      await apiFetch(`/api/floors/${currentFloor.id}/image`, { method: "DELETE" });
      await selectFloor(currentFloor.id);
      await loadFloors();
      toast("Image removed", "success");
    } catch (err) {
      toast(`Error: ${err.message}`, "error");
    }
  });

  $("btnAddElement").addEventListener("click", () => {
    if (!currentFloor) { toast("Select a floor first", "warn"); return; }
    if (!currentFloor.image) {
      toast("Upload a floor plan image first", "warn");
      return;
    }
    startPlacement();
  });

  $("canvasContainer").addEventListener("click", (e) => {
    if (viewMode) return;
    if (!pendingPlacement) return;
    const rect = $("canvasContainer").getBoundingClientRect();
    const x = (e.clientX - rect.left) / floorScale;
    const y = (e.clientY - rect.top) / floorScale;
    placeElementAt(x, y);
  });

  $("btnToggleMode").addEventListener("click", () => setViewMode(!viewMode));

  $("elementForm").addEventListener("submit", saveElementProps);
  $("propType").addEventListener("change", () => {
    const type = $("propType").value;
    // Un electrodoméstico nuevo se ve como un icono redondo: tamaño cuadrado.
    if (HA_APPL() && HA_APPL().isAppliance(type)) {
      if ((parseInt($("propWidth").value) || 60) === 60 && (parseInt($("propHeight").value) || 30) === 30) {
        $("propWidth").value = 48;
        $("propHeight").value = 48;
      }
    }
    applianceFormFor(currentElement);
  });
  if ($("btnDetectAppliance")) $("btnDetectAppliance").addEventListener("click", detectApplianceEntities);
  if (HA_APPL()) {
    HA_APPL().configure({
      call: callAddonOrHass,
      toast: (msg, type) => toast(msg, type),
      fetchJson: (path) => apiFetch(path),
      hass: embeddedHass,
    });
  }
  if ($("propSvgIcon") && window.HADomoticsIcons) {
    const I = window.HADomoticsIcons;
    $("propSvgIcon").innerHTML = '<option value="auto">Automático (según tipo y nombre)</option>' +
      I.keys.map((k) => `<option value="${k}">${escapeHtml(I.LABELS[k])}</option>`).join("");
  }

  $("btnCloseProps").addEventListener("click", () => {
    currentElement = null;
    hide("propertiesPanel");
    document.querySelectorAll(".element-overlay").forEach((d) => d.classList.remove("selected"));
    document.querySelectorAll("#elementList li").forEach((li) => li.classList.remove("active"));
  });

  $("btnDeleteElement").addEventListener("click", () => {
    if (currentElement) deleteElement(currentElement.id);
  });

  $("addFloorModal").addEventListener("click", (e) => {
    if (e.target === $("addFloorModal")) hide("addFloorModal");
  });

  const quickModal = $("quickPositionModal");
  if (quickModal) {
    quickModal.addEventListener("click", (e) => {
      if (e.target === quickModal) hide(quickModal);
    });
  }

  const cancelQuickBtn = $("btnCancelQuickPosition");
  if (cancelQuickBtn) {
    cancelQuickBtn.addEventListener("click", () => hide($("quickPositionModal")));
  }

  window.addEventListener("resize", scheduleFitFloorPlan);
  window.addEventListener("orientationchange", () => setTimeout(fitFloorPlan, 250));
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleFitFloorPlan);
  }
  // El área del plano también cambia sin "resize" (cabecera que se oculta con
  // transición al entrar en modo vista, barra lateral, panel de propiedades).
  if (window.ResizeObserver && $("canvasWrapper")) {
    new ResizeObserver(scheduleFitFloorPlan).observe($("canvasWrapper"));
  }

  const navDispositivos = $("navDispositivos");
  const navEnergia = $("navEnergia");
  if (navDispositivos) navDispositivos.addEventListener("click", () => showApp("dispositivos"));
  if (navEnergia) navEnergia.addEventListener("click", () => showApp("energia"));
  const navSeguridad = $("navSeguridad");
  if (navSeguridad) navSeguridad.addEventListener("click", () => showApp("seguridad"));
  const openPath = window.location.pathname.replace(/\/+$/, "");
  if (openPath.endsWith("/energia") || window.location.hash === "#energia") {
    showApp("energia");
  } else if (openPath.endsWith("/seguridad") || window.location.hash === "#seguridad") {
    showApp("seguridad");
  } else {
    showApp("dispositivos");
  }

  if (devicesOn) installFloorSwipe();
});

const SUB_APPS = {
  dispositivos: { pane: "appDispositivos", nav: "navDispositivos", title: "Dispositivos" },
  energia: { pane: "appEnergia", nav: "navEnergia", title: "Energía" },
  seguridad: { pane: "appSeguridad", nav: "navSeguridad", title: "Seguridad" },
};

function showApp(which) {
  if (!SUB_APPS[which]) which = "dispositivos";
  // Un módulo desactivado no se puede abrir: se va al primero activo.
  if (!moduleEnabled(which)) {
    which = window.HDModules ? window.HDModules.firstEnabled(window.HDModules.current, which) : "dispositivos";
  }
  Object.keys(SUB_APPS).forEach((key) => {
    const cfg = SUB_APPS[key];
    const active = key === which;
    const pane = $(cfg.pane);
    if (pane) pane.hidden = !active;
    const nav = $(cfg.nav);
    if (nav) nav.classList.toggle("active", active);
    document.body.classList.toggle(`app-${key}`, active);
  });
  const sub = $("headerSubtitle");
  if (sub) sub.textContent = SUB_APPS[which].title;
  document.title = `HADomotics · ${SUB_APPS[which].title}`;
  if (window.history && window.history.replaceState) {
    let nextPath = window.location.pathname.replace(/\/+$/, "");
    nextPath = nextPath.replace(/\/(energia|seguridad)$/, "");
    if (!nextPath) nextPath = "/";
    window.history.replaceState(null, "", nextPath + "#" + which);
  }
  if (which === "energia" && window.HADomoticsEnergy && window.HADomoticsEnergy.ensureStarted) {
    window.HADomoticsEnergy.ensureStarted();
  }
  if (which === "seguridad" && window.HADomoticsSecurity && window.HADomoticsSecurity.ensureStarted) {
    window.HADomoticsSecurity.ensureStarted();
  }
  if (which === "dispositivos") setTimeout(fitFloorPlan, 50);
}

window.HADomotics.showApp = showApp;

function installFloorSwipe() {
  let startX = null;
  let startY = null;
  let pointerId = null;
  const SWIPE_MIN = 60;

  function centerZone(x, y) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    return x >= w * 0.15 && x <= w * 0.85 && y >= h * 0.15 && y <= h * 0.85;
  }

  function blocked(target) {
    return target && target.closest && target.closest(
      "button, a, input, textarea, select, .app-nav, .editor-toolbar, .modal-overlay, .properties-panel, .sidebar, .energy-tabs, .sheet, .quick-position-grid"
    );
  }

  function switchFloorByDelta(delta) {
    if (!viewMode || !floors.length || document.body.classList.contains("app-energia")) return;
    const sorted = [...floors].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const idx = sorted.findIndex((f) => currentFloor && f.id === currentFloor.id);
    if (idx < 0) return;
    const next = idx + delta;
    if (next < 0 || next >= sorted.length) return;
    selectFloor(sorted[next].id);
  }

  document.addEventListener("pointerdown", (e) => {
    if (!viewMode || document.body.classList.contains("app-energia")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (blocked(e.target) || !centerZone(e.clientX, e.clientY)) {
      startY = null;
      return;
    }
    startX = e.clientX;
    startY = e.clientY;
    pointerId = e.pointerId;
  });

  document.addEventListener("pointerup", (e) => {
    if (startY == null || e.pointerId !== pointerId) return;
    const dy = e.clientY - startY;
    const dx = Math.abs(e.clientX - startX);
    startY = null;
    startX = null;
    if (!viewMode || document.body.classList.contains("app-energia")) return;
    if (Math.abs(dy) < SWIPE_MIN || Math.abs(dy) < dx) return;
    swipeTriggered = true;
    setTimeout(() => { swipeTriggered = false; }, 400);
    switchFloorByDelta(dy < 0 ? 1 : -1);
  });

  document.addEventListener("pointercancel", () => {
    startY = null;
    startX = null;
  });
}

// ---------------------------------------------------------------------------
// Imagen del floor plan: ajuste automático al contenedor
// ---------------------------------------------------------------------------
function fitFloorPlan() {
  const wrapper = $("canvasWrapper");
  const container = $("canvasContainer");
  const img = $("floorImage");

  if (!wrapper || !container || !img || !img.naturalWidth) return;

  // Área útil real del contenedor (sin su padding). El dock de plantas y
  // editar flota por encima; la franja inferior es el jardín, no un margen vacío.
  const cs = window.getComputedStyle(wrapper);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padR = parseFloat(cs.paddingRight) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const padB = parseFloat(cs.paddingBottom) || 0;
  // Con el plano recortado al dibujo, un margen lateral deja ver las
  // etiquetas de los elementos pegados a las paredes exteriores.
  const cropMargin = currentPlanCrop() ? CROP_LABEL_MARGIN : 0;
  const contentW = wrapper.clientWidth - padL - padR;
  const contentH = wrapper.clientHeight - padT - padB;
  const availableWidth = contentW - 2 * cropMargin;
  const availableHeight = contentH;

  if (availableWidth <= 0 || availableHeight <= 0) return;

  // Tamaño de la imagen original: los elementos se guardan en esos píxeles,
  // así que escalar el contenedor completo los mantiene alineados.
  const baseWidth = parseFloat(img.dataset.baseWidth) || img.naturalWidth;
  const baseHeight = parseFloat(img.dataset.baseHeight) || img.naturalHeight;
  img.style.width = `${baseWidth}px`;
  img.style.height = `${baseHeight}px`;

  // Recorte de los bordes blancos: se ajusta el dibujo y no la imagen
  // entera. Los elementos siguen en píxeles de la imagen original.
  const crop = currentPlanCrop();
  const drawing = crop || { x: 0, y: 0, w: baseWidth, h: baseHeight };
  img.style.clipPath = crop ? window.HADomoticsPlan.clipInset(crop) : "";

  // "contain" del dibujo. Los elementos colocados fuera del dibujo también
  // entran en el ajuste (sin encoger el dibujo más de un 15 %). En edición se
  // deja además un margen alrededor para poder soltar elementos en el fondo.
  const HP = window.HADomoticsPlan;
  const extras = outsideElementBoxes();
  const reserve = HP && HP.gardenReservePx ? HP.gardenReservePx(contentH) : 0;
  const gardenForFit = HP && HP.gardenExtra ? HP.gardenExtra(drawing, contentW, contentH, reserve) : null;
  if (gardenForFit) extras.push(gardenForFit);
  if (!viewMode) {
    const m = EDIT_OUTSIDE_MARGIN;
    extras.push({ x: drawing.x - drawing.w * m, y: drawing.y - drawing.h * m, w: drawing.w * (1 + 2 * m), h: drawing.h * (1 + 2 * m) });
  }
  const fit = HP && HP.computeFit
    ? HP.computeFit({ aw: availableWidth, ah: availableHeight, drawing, extras, minRatio: viewMode ? 0.85 : 0, padPx: viewMode ? 12 : 0 })
    : (() => {
      const sc = Math.min(availableWidth / drawing.w, availableHeight / drawing.h);
      return { scale: sc, ox: (availableWidth - drawing.w * sc) / 2 - drawing.x * sc, oy: (availableHeight - drawing.h * sc) / 2 - drawing.y * sc };
    })();
  const scale = fit.scale;
  floorScale = scale;
  // Las etiquetas de estado mantienen un tamaño legible al reducir el plano.
  container.style.setProperty("--fp-inv", String(Math.min(3, Math.max(1, 1 / scale))));

  const offsetX = cropMargin + fit.ox;
  const offsetY = fit.oy;

  container.style.transformOrigin = "top left";
  container.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;

  // Zona visible del contenedor en coordenadas del plano (sin el dock).
  const inset = 6;
  floorVisibleRect = {
    x: (-padL + inset - offsetX) / scale,
    y: (-padT + inset - offsetY) / scale,
    w: (wrapper.clientWidth - 2 * inset) / scale,
    h: (padT + availableHeight - 2 * inset) / scale,
  };
  floorDrawingRect = drawing;
  if (viewMode) keepOutsideElementsVisible();
  const garden = HP && HP.gardenBoxFromFit
    ? HP.gardenBoxFromFit(drawing, scale, offsetX, contentW, reserve)
    : gardenForFit;
  renderGardenZone(garden);
}

/** Cajas de los elementos colocados fuera del dibujo (en px de la imagen). */
function outsideElementBoxes() {
  const HP = window.HADomoticsPlan;
  if (!currentFloor || !HP || !HP.visualBox) return [];
  return (currentFloor.elements || [])
    .filter((el) => el.outside === true)
    .map((el) => HP.visualBox(el, Number(el.x) || 0, Number(el.y) || 0));
}

/** En modo vista, un elemento fuera del dibujo se mantiene en su zona pero
 *  siempre dentro de la parte visible de la pantalla. */
function keepOutsideElementsVisible() {
  const HP = window.HADomoticsPlan;
  const cc = $("canvasContainer");
  if (!currentFloor || !HP || !cc || !floorVisibleRect) return;
  (currentFloor.elements || []).forEach((el) => {
    if (el.outside !== true) return;
    const overlay = cc.querySelector(`[data-id="${el.id}"]`);
    if (!overlay) return;
    const x = Number(el.x) || 0, y = Number(el.y) || 0;
    const box = HP.visualBox(el, x, y);
    const c = HP.clampBox(box, floorVisibleRect);
    overlay.style.left = `${x + (c.x - box.x)}px`;
    overlay.style.top = `${y + (c.y - box.y)}px`;
  });
}

let fitFloorPlanFrame = 0;
function scheduleFitFloorPlan() {
  if (fitFloorPlanFrame) return;
  fitFloorPlanFrame = window.requestAnimationFrame(() => {
    fitFloorPlanFrame = 0;
    fitFloorPlan();
  });
}

// ---------------------------------------------------------------------------
// Export / Import Configuration
// ---------------------------------------------------------------------------

async function exportConfiguration() {
  try {
    const res = await fetch(`${API}/api/backup`);
    if (!res.ok) throw new Error("Failed to export");

    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `hadomotics_backup_${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toast("Configuration exported successfully", "success");
  } catch (err) {
    toast(`Export failed: ${err.message}`, "error");
  }
}

async function importConfiguration(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const data = JSON.parse(e.target.result);

      const res = await fetch(`${API}/api/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Restore failed");
      }

      toast("Configuration imported successfully! Reloading...", "success");
      setTimeout(() => location.reload(), 1500);
    } catch (err) {
      toast(`Import failed: ${err.message}`, "error");
    }
  };
  reader.readAsText(file);
}
