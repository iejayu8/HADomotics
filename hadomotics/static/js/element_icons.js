/* HADomotics — iconos de los elementos del plano (SVG propios, sin dependencias).
 *
 * Todos con el mismo estilo: rejilla 24×24, trazo 1,8 redondeado, sin relleno,
 * color = currentColor. Algunos cambian con el estado (persiana según su
 * posición, luz con rayos al encenderse, puertas abiertas/cerradas, split
 * en frío/calor/ventilador).
 *
 * - resolve(el, stateObj, statesMap) elige el icono: el del formulario
 *   (campo svg_icon) o, en «Automático», según el tipo, el dominio, la
 *   device_class, los modos de clima y el nombre/entidad.
 * - svg(key, info) devuelve el <svg>.
 * - stateClass(el, stateObj) → "on" | "off" | "unavailable" | "" para el estilo.
 * - shape(el) → "round" | "square" (campo icon_shape; por defecto redondo).
 */
"use strict";

(function () {
  const ON_STATES = new Set([
    "on", "open", "opening", "home", "active", "heating", "cooling", "heat", "cool", "auto", "dry", "fan_only",
    "heat_cool", "true", "playing", "cleaning", "returning", "run", "delayedstart", "unlocked", "armed_home",
    "armed_away", "armed_night", "armed_vacation", "armed_custom_bypass", "triggered", "detected",
  ]);
  const OFF_STATES = new Set([
    "off", "closed", "closing", "not_home", "idle", "false", "paused", "standby", "docked", "locked", "disarmed",
    "ready", "inactive", "finished", "clear",
  ]);

  const ICONS = {
    persiana: (i) => {
      const closed = i.pos == null ? 0.6 : Math.max(0, Math.min(1, (100 - i.pos) / 100));
      const n = Math.round(closed * 5);
      let s = '<rect x="4.5" y="3" width="15" height="18" rx="1.5"/><path d="M4.5 6.5h15"/>';
      for (let k = 0; k < n; k++) s += `<path d="M7 ${9 + k * 2.4}h10"/>`;
      if (n === 0) s += '<path d="M12 9.5v3.5"/><circle cx="12" cy="14.2" r=".8"/>';
      return s;
    },
    persiana_doble: (i) => {
      const closed = i.pos == null ? 0.6 : Math.max(0, Math.min(1, (100 - i.pos) / 100));
      const n = Math.round(closed * 4);
      let s = '<rect x="2.5" y="3.5" width="19" height="17" rx="1.5"/><path d="M12 3.5v17"/><path d="M2.5 7h19"/>';
      for (let k = 0; k < n; k++) {
        const y = 9.2 + k * 2.4;
        s += `<path d="M5 ${y}h5.5M13.5 ${y}h5.5"/>`;
      }
      if (n === 0) s += '<path d="M7.8 10v3"/><path d="M16.2 10v3"/>';
      return s;
    },
    garaje_interior: (i) =>
      '<path d="M2.5 10.5 12 3.5l9.5 7"/><path d="M5 8.8V20.5M19 8.8V20.5"/><path d="M5 20.5h14"/>' +
      (i.on
        ? '<path d="M7.5 11.2h9v2.4h-9z"/><path d="M12 19.6v-4M10.2 17.5 12 15.7l1.8 1.8"/>'
        : '<path d="M7.5 11.2h9V20.5h-9z"/><path d="M7.5 14.3h9M7.5 17.4h9"/>'),
    puerta_exterior: (i) =>
      '<path d="M3.5 4.5v16M20.5 4.5v16"/><path d="M2.5 20.5h19"/>' +
      (i.on
        ? '<path d="M3.5 7.5h5M3.5 17.5h5M6.5 7.5v10"/><path d="M11 13h8M16.2 10.4 18.8 13l-2.6 2.6"/>'
        : '<path d="M3.5 7.5h17M3.5 17.5h17"/><path d="M7 6v11.5M10.7 6v11.5M14.3 6v11.5M18 6v11.5"/>'),
    puerta: (i) =>
      i.on
        ? '<path d="M3.5 20.5h17"/><path d="M6 20.5V3.8h8.5"/><path d="M14.5 3.8l-5.5 2.2v14.5"/><circle cx="12.2" cy="12.4" r=".8"/>'
        : '<path d="M3.5 20.5h17"/><path d="M6.5 20.5V4.2a.8.8 0 0 1 .8-.8h9.4a.8.8 0 0 1 .8.8v16.3"/><circle cx="14.6" cy="12.4" r=".8"/>',
    ventana: () =>
      '<rect x="3.5" y="3.5" width="17" height="17" rx="1.5"/><path d="M12 3.5v17M3.5 12h17"/><path d="M3.5 6.5h17"/>',
    luz: (i) =>
      '<path d="M12 5.2a4.6 4.6 0 0 0-2.8 8.2c.55.45.9 1 .9 1.7v.5h3.8v-.5c0-.7.35-1.25.9-1.7A4.6 4.6 0 0 0 12 5.2z"/>' +
      '<path d="M9.8 18.8h4.4M10.3 21h3.4"/>' +
      (i.on ? '<path d="M12 2v1.4M5.2 5.2l1 .9M18.8 5.2l-1 .9M2.8 11h1.4M19.8 11h1.4"/>' : ""),
    modo_dia: () =>
      '<circle cx="12" cy="12" r="3.8"/><path d="M12 2.8v1.8M12 19.4v1.8M2.8 12h1.8M19.4 12h1.8M5.5 5.5l1.3 1.3M17.2 17.2l1.3 1.3M5.5 18.5l1.3-1.3M17.2 6.8l1.3-1.3"/>',
    modo_noche: () =>
      '<path d="M19.2 14.3A7.6 7.6 0 1 1 9.7 4.8a6 6 0 0 0 9.5 9.5z"/><path d="M16.8 3.2v2.4M15.6 4.4h2.4"/>',
    escena: () =>
      '<path d="M10.5 3.5l1.6 4 4 .16-3.2 2.7 1.2 4.2-3.6-2.4-3.6 2.4 1.2-4.2-3.2-2.7 4-.16z"/>' +
      '<path d="M18 14.2l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
    aerotermia: () =>
      // Unidad exterior de bomba de calor: caja, ventilador y rejilla.
      '<rect x="2.5" y="5" width="19" height="13.5" rx="2"/><circle cx="9.2" cy="11.7" r="4"/>' +
      '<path d="M9.2 9.5v4.4M7 11.7h4.4"/><path d="M15.4 8.2h4M15.4 11.7h4M15.4 15.2h4"/><path d="M6 18.5v2.2M18 18.5v2.2"/>',
    bomba_aire: (i) => {
      // Split de pared: cuerpo, lamas y glifo de modo (frío / calor / ventilador).
      const mode = String(i.mode || (i.on ? "cool" : "")).toLowerCase();
      let s = '<rect x="2.5" y="7.5" width="19" height="9" rx="2"/><path d="M5.5 10.4h13M5.5 13.6h13"/><circle cx="5.2" cy="8.8" r=".7"/>';
      if (mode === "heat" || mode === "heating") {
        s += '<circle cx="12" cy="4.2" r="1.3"/><path d="M12 1.8v.7M9.9 3.2l.5.5M14.1 3.2l-.5.5"/>';
      } else if (mode === "cool" || mode === "cooling" || mode === "dry") {
        s += '<path d="M12 2.2v2.4M10.6 2.8l1.4 1 1.4-1M10.6 4l1.4-.8 1.4.8"/>';
      } else if (mode === "fan_only" || mode === "fan" || mode === "auto") {
        s += '<circle cx="12" cy="3.6" r=".7"/><path d="M12 2.2c1.6 0 2.2 1 1.5 1.7M12 5c-1.6 0-2.2-1-1.5-1.7"/>';
      }
      s += '<path d="M6 16.5v2M18 16.5v2"/>';
      return s;
    },
    suelo_radiante: () =>
      // Losa con el serpentín y ondas de calor.
      '<path d="M3 18.5h18"/><path d="M4.5 18.5c0-3 3-3 3-6s3-3 3 0 3 3 3 0 3-3 3 0 3 3 3 6"/>' +
      '<path d="M7 6.5c1.1-1.3 2.2-1.3 3.3 0M12.4 4.8c1.2-1.4 2.4-1.4 3.6 0"/>',
    clima: () =>
      // Clima genérico: termostato, distinto de aerotermia, split y suelo.
      '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2"/>',
    termometro: () => '<path d="M10 4.8a2 2 0 0 1 4 0v8.5a4 4 0 1 1-4 0z"/><path d="M12 9.8v6.4"/><circle cx="12" cy="17.2" r="1"/>',
    humedad: () => '<path d="M12 3.2s-6.2 6.8-6.2 10.7a6.2 6.2 0 0 0 12.4 0c0-3.9-6.2-10.7-6.2-10.7z"/><path d="M9.4 14.6a2.6 2.6 0 0 0 2.6 2.6"/>',
    energia: () => '<path d="M13 2.5 5.5 13.2H12l-1 8.3 7.5-10.7H12z"/>',
    depuradora: () =>
      '<path d="M7.5 3v11M16.5 3v11M7.5 6.8h9M7.5 10.4h9"/><path d="M4.5 3v4"/>' +
      '<path d="M2.5 16.8c1.6 1.2 3.2 1.2 4.8 0s3.2-1.2 4.7 0 3.2 1.2 4.7 0 3.2-1.2 4.8 0"/>' +
      '<path d="M2.5 20.4c1.6 1.2 3.2 1.2 4.8 0s3.2-1.2 4.7 0 3.2 1.2 4.7 0 3.2-1.2 4.8 0"/>',
    interruptor: () => '<path d="M12 3v8"/><path d="M7.1 6.4a7 7 0 1 0 9.8 0"/>',
    enchufe: () =>
      '<circle cx="12" cy="12" r="8.5"/><circle cx="9" cy="11.5" r="1.15"/><circle cx="15" cy="11.5" r="1.15"/><path d="M12 3.5v2M12 18.5v2"/>',
    sensor: () => '<path d="M4.5 16.8a8 8 0 1 1 15 0"/><path d="M12 16.8l3.6-4.8"/><circle cx="12" cy="16.8" r="1.1"/>',
    movimiento: () =>
      '<circle cx="12" cy="14.2" r="1.6"/><path d="M8.4 10.4a5 5 0 0 1 7.2 0M5.8 7.8a8.6 8.6 0 0 1 12.4 0"/><path d="M12 15.8v5"/>',
    camara: () =>
      '<path d="M3 8.2a2 2 0 0 1 2-2h9.2a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M16.2 10.6l5-2.8v8.4l-5-2.8"/>',
    alarma: () => '<path d="M12 3l7.5 3v5.6c0 4.4-3.2 7.9-7.5 9.4-4.3-1.5-7.5-5-7.5-9.4V6z"/><path d="M9 12.2l2 2 4.2-4.2"/>',
    sirena: () =>
      '<path d="M7 16.8V12a5 5 0 0 1 10 0v4.8"/><path d="M5 16.8h14v3.5H5z"/><path d="M12 2.6v1.6M4.2 6.2l1.1 1.1M19.8 6.2l-1.1 1.1"/>',
    cargador: () =>
      '<path d="M5.5 20.5V5.2a2 2 0 0 1 2-2h6.2a2 2 0 0 1 2 2v15.3"/><path d="M3.8 20.5h13.4"/>' +
      '<path d="M15.7 8.8h1.8a2 2 0 0 1 2 2v4.2a1.5 1.5 0 0 0 3 0V8.2L20 5.6"/><path d="M10.7 6.4 8.6 10.2h3.1L9.6 14"/>',
    ventilador: () =>
      '<circle cx="12" cy="12" r="1.5"/><path d="M12 10.5C12 6 9 4 7 6s0 4.5 3.7 5.3"/><path d="M13.5 12c4.5 0 6.5-3 4.5-5s-4.5 0-5.3 3.7"/>' +
      '<path d="M12 13.5c0 4.5 3 6.5 5 4.5s0-4.5-3.7-5.3"/><path d="M10.5 12C6 12 4 15 6 17s4.5 0 5.3-3.7"/>',
    valvula: () =>
      // Válvula de 1 vía: tubería y un volante.
      '<path d="M2.5 12h5.5M16 12h5.5"/><circle cx="12" cy="12" r="3.4"/>' +
      '<path d="M12 8.6V4.5M9.8 4.5h4.4"/><path d="M12 8.6v6.8M10.2 12h3.6"/>',
    valvula_2_vias: () =>
      // Colector de 2 vías: una entrada y dos salidas, cada una con volante.
      '<path d="M2.5 12h4.2"/><path d="M12 12h2.2M14.2 7.5h7.3M14.2 16.5h7.3"/><path d="M12 12 14.2 7.5M12 12 14.2 16.5"/>' +
      '<circle cx="9.4" cy="12" r="2.5"/><path d="M9.4 9.5V6.6M7.8 6.6h3.2"/>' +
      '<path d="M14.2 7.5v-2M14.2 16.5v2"/>',
    cerradura: (i) =>
      '<rect x="5.5" y="11" width="13" height="9.5" rx="1.5"/>' +
      (i.on ? '<path d="M8.5 11V8a3.5 3.5 0 0 1 6.8-1.2"/>' : '<path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>') +
      '<path d="M12 15v2"/>',
    altavoz: () => '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    indicador: () => '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/>',
    generico: () =>
      '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/>' +
      '<rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    nevera: () =>
      '<rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M6 9.5h12"/><path d="M9 5v2.5M9 12v4"/>',
    lavavajillas: () =>
      '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 7.5h16"/>' +
      '<circle cx="7.5" cy="5.25" r=".7"/><circle cx="10.5" cy="5.25" r=".7"/>' +
      '<path d="M8 12.5c1.2-1 2.8-1 4 0s2.8 1 4 0"/><path d="M8 16.5c1.2-1 2.8-1 4 0s2.8 1 4 0"/>',
    robot: () =>
      '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2"/><path d="M5.6 7.6a8 8 0 0 1 12.8 0"/><circle cx="12" cy="5.4" r=".8"/>',
  };

  const LABELS = {
    persiana: "Persiana",
    persiana_doble: "Persiana doble",
    garaje_interior: "Puerta de garaje (interior)",
    puerta_exterior: "Puerta exterior / cancela",
    puerta: "Puerta",
    ventana: "Ventana",
    luz: "Luz",
    modo_dia: "Modo día",
    modo_noche: "Modo noche",
    escena: "Escena",
    aerotermia: "Aerotermia",
    bomba_aire: "Bomba de aire / split",
    suelo_radiante: "Suelo radiante",
    clima: "Clima",
    termometro: "Temperatura",
    humedad: "Humedad",
    energia: "Energía",
    depuradora: "Depuradora de piscina",
    interruptor: "Interruptor",
    enchufe: "Enchufe",
    sensor: "Sensor",
    movimiento: "Movimiento",
    camara: "Cámara",
    alarma: "Alarma",
    sirena: "Sirena",
    cargador: "Cargador del coche",
    ventilador: "Ventilador",
    valvula: "Válvula de 1 vía",
    valvula_2_vias: "Válvula de 2 vías",
    cerradura: "Cerradura",
    altavoz: "Altavoz",
    indicador: "Indicador",
    generico: "Genérico",
    nevera: "Nevera",
    lavavajillas: "Lavavajillas",
    robot: "Robot aspirador / friegasuelos",
  };

  const APPLIANCE_ICON = { fridge: "nevera", dishwasher: "lavavajillas", vacuum: "robot" };
  const SHAPES = { round: "round", square: "square" };

  function norm(s) {
    return " " + String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ").trim() + " ";
  }
  const has = (text, words) => words.some((w) => text.includes(` ${w} `) || (w.endsWith("*") && text.includes(` ${w.slice(0, -1)}`)));

  /** Válvulas del mismo aparato: mismo prefijo de entity_id en el mapa de estados. */
  function sisterValveCount(eid, states) {
    const id = String(eid || "");
    if (!id.startsWith("valve.")) return 0;
    const keys = Object.keys(states || {}).filter((e) => e.startsWith("valve."));
    const parts = id.slice("valve.".length).split("_");
    for (let n = parts.length - 1; n >= 2; n--) {
      const prefix = "valve." + parts.slice(0, n).join("_") + "_";
      if (prefix.length < 14) continue;
      const found = keys.filter((e) => e.startsWith(prefix)).length;
      if (found >= 2) return found;
    }
    return 0;
  }

  function hvacModes(s) {
    const raw = (s && s.attributes && s.attributes.hvac_modes) || [];
    return new Set((Array.isArray(raw) ? raw : []).map((m) => String(m).toLowerCase()));
  }

  function climateMode(s) {
    const attrs = (s && s.attributes) || {};
    const action = String(attrs.hvac_action || "").toLowerCase();
    if (action && action !== "idle" && action !== "off") return action;
    const st = String((s && s.state) || "").toLowerCase();
    if (st && st !== "off" && st !== "unavailable" && st !== "unknown") return st;
    return "";
  }

  function autoKey(el, s, states) {
    const type = (el && el.type) || "";
    if (APPLIANCE_ICON[type]) return APPLIANCE_ICON[type];
    const eid = String((el && el.entity_id) || "");
    const domain = eid.split(".")[0];
    const dc = String((s && s.attributes && s.attributes.device_class) || "");
    const t = norm(`${(el && el.label) || ""} ${eid.replace(/[._]/g, " ")}`);
    const exterior = has(t, ["exterior", "calle", "cancela", "verja", "portal", "gate"]);
    const modes = hvacModes(s);

    if (has(t, ["depuradora", "piscina", "pool"])) return "depuradora";
    if (has(t, ["noche", "night"])) return "modo_noche";
    if (has(t, ["dia", "day", "manana"]) && ["scene", "script", "automation", "input_boolean", ""].includes(domain)) return "modo_dia";
    if (domain === "valve" || has(t, ["valvula", "valve"])) {
      if (has(t, ["2 vias", "2 via", "dos vias", "dos via", "two way", "2way", "doble via", "doble vias"])
          || sisterValveCount(eid, states) >= 2) {
        return "valvula_2_vias";
      }
      return "valvula";
    }
    if (has(t, ["garaje", "garage"]) || dc === "garage") {
      if (domain === "light" && !has(t, ["puerta"])) return "luz";
      return exterior ? "puerta_exterior" : "garaje_interior";
    }
    if (dc === "gate" || (has(t, ["puerta", "door"]) && exterior) || has(t, ["cancela", "verja"])) return "puerta_exterior";
    if (type === "cover" || domain === "cover") {
      if (dc === "door") return "puerta";
      if (dc === "window") return "ventana";
      if (has(t, ["doble", "double", "dual"])) return "persiana_doble";
      return "persiana";
    }
    if (domain === "vacuum") return "robot";
    if (type === "light" || domain === "light" || has(t, ["luz", "luces", "lampara", "light", "foco", "aplique"])) return "luz";
    if (has(t, ["suelo radiante", "radiante"]) || (has(t, ["suelo"]) && (modes.has("heat") && !modes.has("cool") && !modes.has("fan_only")))) {
      return "suelo_radiante";
    }
    if (has(t, ["aerotermia", "aerotermico"])) return "aerotermia";
    if (has(t, ["aire", "split", "acondicionador", "acondicionado"]) || modes.has("cool") || modes.has("fan_only")) {
      if (type === "climate" || domain === "climate" || has(t, ["aire", "split", "acondicionador", "acondicionado"])) {
        return "bomba_aire";
      }
    }
    if (type === "climate" || domain === "climate" || domain === "water_heater") return "clima";
    if (domain === "alarm_control_panel" || has(t, ["alarma", "alarmo"])) return "alarma";
    if (domain === "siren" || has(t, ["sirena"])) return "sirena";
    if (domain === "lock") return "cerradura";
    if (domain === "fan" || has(t, ["ventilador"])) return "ventilador";
    if (domain === "media_player") return "altavoz";
    if (type === "camera" || domain === "camera") return "camara";
    if (has(t, ["cargador", "charger", "evse", "wallbox"])) return "cargador";
    if (has(t, ["enchufe", "plug", "socket"])) return "enchufe";
    if (["sensor", "binary_sensor"].includes(domain) || type === "sensor" || type === "indicator") {
      if (dc === "temperature") return "termometro";
      if (dc === "humidity" || dc === "moisture") return "humedad";
      if (["power", "energy", "current", "voltage", "apparent_power"].includes(dc)) return "energia";
      if (["motion", "occupancy", "presence"].includes(dc)) return "movimiento";
      if (["door", "garage_door", "opening"].includes(dc)) return "puerta";
      if (dc === "window") return "ventana";
      return type === "indicator" ? "indicador" : "sensor";
    }
    if (domain === "scene" || domain === "script") return "escena";
    if (["switch", "input_boolean", "button", "input_button", "automation"].includes(domain)) return "interruptor";
    if (type === "button") return "interruptor";
    if (type === "indicator") return "indicador";
    return "generico";
  }

  function resolve(el, s, states) {
    const chosen = el && el.svg_icon;
    if (chosen && chosen !== "auto" && ICONS[chosen]) return chosen;
    return autoKey(el, s, states);
  }

  function shape(el) {
    return (el && el.icon_shape === "square") ? "square" : "round";
  }

  function stateClass(el, s) {
    if (!el || !el.entity_id || !s) return "";
    const st = String(s.state || "").toLowerCase();
    if (st === "unavailable") return "unavailable";
    if (ON_STATES.has(st)) return "on";
    if (OFF_STATES.has(st)) return "off";
    return "";
  }

  function infoFor(el, s) {
    const st = String((s && s.state) || "").toLowerCase();
    const pos = s && s.attributes && typeof s.attributes.current_position === "number"
      ? s.attributes.current_position
      : st === "open" ? 100 : st === "closed" ? 0 : null;
    return { on: ON_STATES.has(st), pos, mode: climateMode(s) };
  }

  function svg(key, info) {
    const draw = ICONS[key] || ICONS.generico;
    return '<svg class="el-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + draw(info || {}) + "</svg>";
  }

  function forElement(el, s, states) {
    return svg(resolve(el, s, states), infoFor(el, s));
  }

  window.HADomoticsIcons = {
    ICONS, LABELS, SHAPES, keys: Object.keys(LABELS),
    autoKey, resolve, shape, stateClass, svg, forElement, infoFor, sisterValveCount,
  };
})();
