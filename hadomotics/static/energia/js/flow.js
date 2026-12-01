/* Live power-flow view. Numbers come from GET /api/energy/flow (energy.py). */
"use strict";

window.FlowView = (function () {
  const NS = "http://www.w3.org/2000/svg";
  let root = null;

  function el(name, attrs) {
    const n = document.createElementNS(NS, name);
    Object.keys(attrs || {}).forEach((k) => {
      if (k === "text") n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    return n;
  }

  function text(parent, x, y, cls, id, value, anchor) {
    const t = el("text", { x: x, y: y, class: cls, "text-anchor": anchor || "middle" });
    if (id) t.setAttribute("id", id);
    t.textContent = value == null ? "" : value;
    parent.appendChild(t);
    return t;
  }

  function fmtW(w) {
    if (w == null || Number.isNaN(Number(w))) return null;
    const n = Number(w);
    const abs = Math.abs(n);
    if (abs >= 1000) return (n / 1000).toFixed(2) + " kW";
    if (abs >= 100 || Number.isInteger(n)) return Math.round(n).toString() + " W";
    return n.toFixed(2) + " W";
  }

  function fmtKwh(v) {
    if (v == null || Number.isNaN(Number(v))) return null;
    return Number(v).toFixed(1) + " kWh";
  }

  function fmtEta(seconds) {
    if (seconds == null || !Number.isFinite(Number(seconds)) || Number(seconds) < 0) return null;
    const s = Number(seconds);
    if (s === 0) return "0 min";
    if (s < 60) return "< 1 min";
    const m = Math.round(s / 60);
    if (m < 60) return m + " min";
    const h = Math.floor(m / 60);
    const rm = m % 60;
    if (h >= 48) return Math.round(h / 24) + " d";
    return rm ? (h + " h " + rm + " min") : (h + " h");
  }

  function setText(id, value, unavailable) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = value == null ? "" : value;
    node.classList.toggle("unavail", !!unavailable);
  }

  function paintLine(id, on, colour, reverse, watts) {
    const node = document.getElementById(id);
    if (!node) return;
    node.classList.toggle("on", !!on);
    node.classList.toggle("reverse", !!reverse);
    const width = on ? Math.max(2, Math.min(6, 2 + 4 * Math.min(1, Math.abs(watts || 0) / 4000))) : 1.8;
    node.setAttribute("stroke-width", String(width));
    node.setAttribute("stroke", on ? colour : "#334155");
  }

  function solarPanel(parent, x, y, w, h, lit) {
    const g = el("g", { class: "solar-panel", transform: "translate(" + x + "," + y + ")" });
    // Frame with a slight tilt: parallelogram.
    const skew = w * 0.12;
    const frame = el("polygon", {
      points: [skew, 0, w, 0, w - skew, h, 0, h].join(" "),
      class: lit ? "panel-frame lit" : "panel-frame",
    });
    g.appendChild(frame);
    const inset = 5;
    const cols = 5, rows = 4;
    const innerW = w - skew * 2 - inset * 2;
    const innerH = h - inset * 2;
    const gap = 1.6;
    const cw = (innerW - gap * (cols - 1)) / cols;
    const ch = (innerH - gap * (rows - 1)) / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = inset + skew * 0.55 + c * (cw + gap) - (r / rows) * skew * 0.35;
        const py = inset + r * (ch + gap);
        g.appendChild(el("rect", {
          x: px, y: py, width: cw, height: ch, rx: 1.2,
          class: lit ? "panel-cell lit" : "panel-cell",
        }));
      }
    }
    // Glass sheen
    g.appendChild(el("polygon", {
      points: [skew + 8, 4, w * 0.42, 4, w * 0.28, h - 6, skew - 2, h - 6].join(" "),
      class: "panel-sheen",
    }));
    parent.appendChild(g);
    return g;
  }

  function drawInverter(parent, x, y) {
    const g = el("g", { id: "glyph-inv", transform: "translate(" + x + "," + y + ")" });
    g.appendChild(el("rect", { x: 18, y: 8, width: 164, height: 118, rx: 10, class: "inv-body" }));
    // Heat-sink fins
    for (let i = 0; i < 7; i++) {
      g.appendChild(el("rect", { x: 8, y: 16 + i * 14, width: 12, height: 10, rx: 1, class: "inv-fin" }));
      g.appendChild(el("rect", { x: 180, y: 16 + i * 14, width: 12, height: 10, rx: 1, class: "inv-fin" }));
    }
    g.appendChild(el("rect", { x: 40, y: 22, width: 120, height: 44, rx: 5, class: "inv-screen" }));
    text(g, 100, 50, "node-val", "flow-inv-w", "…");
    text(g, 100, 148, "node-title", null, "Inversor");
    parent.appendChild(g);
    return g;
  }

  function drawBattery(parent, x, y) {
    const g = el("g", { id: "glyph-bat", transform: "translate(" + x + "," + y + ")" });
    const defs = parent.closest("svg").querySelector("defs");
    const clip = el("clipPath", { id: "batFillClip" });
    clip.appendChild(el("rect", { id: "batFillRect", x: 62, y: 28, width: 96, height: 0, rx: 8 }));
    defs.appendChild(clip);
    // Terminals
    g.appendChild(el("rect", { x: 86, y: 10, width: 18, height: 10, rx: 2, class: "bat-cap" }));
    g.appendChild(el("rect", { x: 116, y: 10, width: 18, height: 10, rx: 2, class: "bat-cap" }));
    g.appendChild(el("rect", { x: 60, y: 18, width: 100, height: 124, rx: 14, class: "bat-body" }));
    const fill = el("rect", { x: 62, y: 20, width: 96, height: 120, rx: 12, class: "bat-fill", "clip-path": "url(#batFillClip)" });
    g.appendChild(fill);
    text(g, 110, 88, "node-val bat-kwh", "flow-bat-left", "");
    text(g, 110, 162, "node-val", "flow-bat-w", "…");
    text(g, 110, 186, "node-sub", "flow-bat-eta", "");
    // Flow arrow beside the cell (direction flipped in render)
    const arrow = el("g", { id: "bat-arrow" });
    arrow.appendChild(el("path", {
      id: "bat-arrow-path",
      d: "M168 78 L196 78 L196 64 L222 90 L196 116 L196 102 L168 102 Z",
      class: "flow-arrow",
    }));
    g.appendChild(arrow);
    parent.appendChild(g);
    return g;
  }

  function drawGrid(parent, x, y) {
    const g = el("g", { id: "glyph-grid", transform: "translate(" + x + "," + y + ")" });
    const tower = el("g", { id: "grid-tower", class: "grid-tower" });
    // Transmission tower
    tower.appendChild(el("path", {
      d: "M100 18 L108 18 L132 150 L68 150 L92 18 Z",
      class: "grid-leg",
    }));
    tower.appendChild(el("path", {
      d: "M70 48 H130 M62 78 H138 M56 110 H144 M100 18 V150",
      class: "grid-beam",
    }));
    tower.appendChild(el("circle", { cx: 62, cy: 48, r: 5, class: "grid-insulator" }));
    tower.appendChild(el("circle", { cx: 138, cy: 48, r: 5, class: "grid-insulator" }));
    tower.appendChild(el("path", { d: "M4 36 C 28 20, 44 52, 62 48", class: "grid-wire" }));
    tower.appendChild(el("path", { d: "M196 36 C 172 20, 156 52, 138 48", class: "grid-wire" }));
    g.appendChild(tower);
    const xmark = el("g", { id: "grid-absent", class: "grid-absent", visibility: "hidden" });
    xmark.appendChild(el("line", { x1: 40, y1: 20, x2: 160, y2: 150, class: "grid-x" }));
    xmark.appendChild(el("line", { x1: 160, y1: 20, x2: 40, y2: 150, class: "grid-x" }));
    g.appendChild(xmark);
    text(g, 100, 176, "node-val", "flow-grid-w", "…");
    text(g, 100, 200, "node-sub", "flow-grid-daily", "");
    parent.appendChild(g);
    return g;
  }

  function drawHouse(parent, x, y) {
    const g = el("g", { id: "glyph-house", transform: "translate(" + x + "," + y + ")" });
    g.appendChild(el("path", {
      d: "M100 12 L176 72 H156 V148 H44 V72 H24 Z",
      class: "house-body",
    }));
    g.appendChild(el("rect", { x: 82, y: 100, width: 36, height: 48, rx: 2, class: "house-door" }));
    g.appendChild(el("rect", { x: 56, y: 86, width: 22, height: 18, rx: 2, class: "house-window" }));
    g.appendChild(el("rect", { x: 122, y: 86, width: 22, height: 18, rx: 2, class: "house-window" }));
    text(g, 100, 176, "node-val", "flow-house-w", "…");
    text(g, 100, 200, "node-sub", "flow-house-daily", "");
    parent.appendChild(g);
    return g;
  }

  function drawCar(parent, x, y) {
    const g = el("g", { id: "glyph-car", transform: "translate(" + x + "," + y + ")" });
    g.appendChild(el("path", {
      d: "M36 108 C36 96 44 90 58 88 L78 58 H148 L176 88 H196 C206 88 210 96 210 108 V124 H36 Z",
      class: "car-body",
    }));
    g.appendChild(el("path", { d: "M82 62 L92 88 H146 L168 88 L146 62 Z", class: "car-window" }));
    g.appendChild(el("circle", { cx: 70, cy: 124, r: 16, class: "car-wheel" }));
    g.appendChild(el("circle", { cx: 70, cy: 124, r: 7, class: "car-hub" }));
    g.appendChild(el("circle", { cx: 176, cy: 124, r: 16, class: "car-wheel" }));
    g.appendChild(el("circle", { cx: 176, cy: 124, r: 7, class: "car-hub" }));
    // Incoming charge cable (left side, from inverter)
    g.appendChild(el("path", {
      id: "car-cable",
      d: "M8 40 C 8 80, 20 100, 36 108",
      class: "car-cable",
    }));
    text(g, 120, 176, "node-val", "flow-aux-w", "…");
    text(g, 120, 200, "node-sub", "flow-aux-daily", "");
    parent.appendChild(g);
    return g;
  }

  function mount(container) {
    container.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "flow";
    wrap.id = "powerFlow";
    const svg = el("svg", {
      viewBox: "0 0 1000 700",
      role: "img",
      "aria-label": "Flujo de energía",
      preserveAspectRatio: "xMidYMid meet",
    });
    const defs = el("defs", {});
    defs.appendChild(el("linearGradient", { id: "panelGrad", x1: "0", y1: "0", x2: "0", y2: "1" }));
    svg.appendChild(defs);

    const lines = el("g", { id: "flowLines" });
    svg.appendChild(lines);
    function line(id, d) {
      const p = el("path", { id: id, d: d, class: "flow-line", "stroke-width": 2, stroke: "#334155", fill: "none" });
      lines.appendChild(p);
    }
    line("line-solar", "M500 230 V250");
    line("line-bat", "M250 370 H390");
    line("line-grid", "M610 370 H750");
    line("line-house", "M460 430 C460 500 300 500 300 520");
    line("line-aux", "M540 430 C540 500 700 500 700 520");

    // Production block: one group, three panels
    const prod = el("g", { id: "node-solar-block" });
    prod.appendChild(el("rect", { x: 40, y: 16, width: 920, height: 214, rx: 18, class: "node-plate" }));
    text(prod, 200, 42, "node-title", null, "Producción", "start");
    text(prod, 500, 42, "node-val", "flow-solar-w", "…");
    text(prod, 920, 42, "node-sub", "flow-solar-daily", "", "end");
    const panelW = 200, panelH = 96;
    const starts = [90, 400, 710];
    starts.forEach((sx, i) => {
      const pg = el("g", { id: "node-pv" + (i + 1) });
      solarPanel(pg, sx, 56, panelW, panelH, false);
      text(pg, sx + panelW / 2, 176, "node-val", "flow-pv" + (i + 1), "…");
      prod.appendChild(pg);
    });
    svg.appendChild(prod);

    const mid = el("g", { id: "node-mid" });
    mid.appendChild(el("rect", { x: 40, y: 250, width: 280, height: 210, rx: 18, class: "node-plate", id: "plate-bat" }));
    mid.appendChild(el("rect", { x: 360, y: 250, width: 280, height: 210, rx: 18, class: "node-plate", id: "plate-inv" }));
    mid.appendChild(el("rect", { x: 680, y: 250, width: 280, height: 210, rx: 18, class: "node-plate", id: "plate-grid" }));
    svg.appendChild(mid);
    drawBattery(mid, 40, 250);
    drawInverter(mid, 360, 250);
    drawGrid(mid, 680, 250);

    const low = el("g", { id: "node-low" });
    const houseWrap = el("g", { id: "node-house" });
    houseWrap.appendChild(el("rect", { x: 160, y: 490, width: 280, height: 190, rx: 18, class: "node-plate", id: "plate-house" }));
    drawHouse(houseWrap, 200, 498);
    low.appendChild(houseWrap);
    const auxWrap = el("g", { id: "node-aux" });
    auxWrap.appendChild(el("rect", { x: 560, y: 490, width: 320, height: 190, rx: 18, class: "node-plate", id: "plate-aux" }));
    drawCar(auxWrap, 610, 498);
    low.appendChild(auxWrap);
    svg.appendChild(low);

    wrap.appendChild(svg);
    container.appendChild(wrap);
    root = wrap;
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(function () {
        layout(root && root.classList.contains("car-visible"));
      });
      ro.observe(wrap);
    } else if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("resize", function () {
        layout(root && root.classList.contains("car-visible"));
      });
    }
  }

  function setBatteryFill(soc, direction, colours) {
    const rect = document.getElementById("batFillRect");
    const fill = document.querySelector(".bat-fill");
    const bodyTop = 20, bodyH = 120;
    const pct = soc == null ? 0 : Math.max(0, Math.min(100, Number(soc)));
    const h = bodyH * (pct / 100);
    if (rect) {
      rect.setAttribute("y", String(bodyTop + (bodyH - h)));
      rect.setAttribute("height", String(h));
    }
    if (fill) {
      const col = direction === "charge"
        ? (colours.battery_charge || "#2d8721")
        : direction === "discharge"
          ? (colours.battery_discharge || "#9b2c2c")
          : "#38bdf8";
      fill.setAttribute("fill", col);
      fill.style.opacity = soc == null ? "0.25" : "0.95";
    }
    const arrow = document.getElementById("bat-arrow");
    if (arrow) {
      const on = direction === "charge" || direction === "discharge";
      arrow.setAttribute("visibility", on ? "visible" : "hidden");
      // Default path points right (toward the inverter = discharge).
      // Charge flips in place so the arrow points into the cell.
      arrow.setAttribute("transform", direction === "charge" ? "translate(390,0) scale(-1,1)" : "");
      const path = document.getElementById("bat-arrow-path");
      if (path) {
        path.setAttribute("fill", direction === "charge"
          ? (colours.battery_charge || "#2d8721")
          : (colours.battery_discharge || "#9b2c2c"));
      }
    }
  }

  function isPortrait() {
    if (!root) return false;
    const w = root.clientWidth || 0;
    const h = root.clientHeight || 0;
    if (!w || !h) return false;
    return h > w * 1.08 && w < 820;
  }

  function setLine(id, d) {
    const n = document.getElementById(id);
    if (n && d) n.setAttribute("d", d);
  }

  function layout(carVisible) {
    const aux = document.getElementById("node-aux");
    const lineAux = document.getElementById("line-aux");
    if (aux) aux.setAttribute("visibility", carVisible ? "visible" : "hidden");
    if (lineAux) lineAux.setAttribute("visibility", carVisible ? "visible" : "hidden");
    const svg = root && root.querySelector("svg");
    const portrait = isPortrait();
    if (root) root.classList.toggle("portrait", portrait);
    if (!svg) return;
    const house = document.getElementById("node-house");
    const mid = document.getElementById("node-mid");
    const low = document.getElementById("node-low");
    const prod = document.getElementById("node-solar-block");
    const grid = document.getElementById("glyph-grid");
    const plateGrid = document.getElementById("plate-grid");
    if (!portrait) {
      svg.setAttribute("viewBox", "0 0 1000 700");
      if (prod) prod.setAttribute("transform", "");
      if (mid) mid.setAttribute("transform", "");
      if (low) low.setAttribute("transform", "");
      if (plateGrid) plateGrid.setAttribute("transform", "");
      if (grid) grid.setAttribute("transform", "translate(680, 250)");
      if (house) house.setAttribute("transform", carVisible ? "" : "translate(200,0)");
      if (aux) aux.setAttribute("transform", "");
      setLine("line-solar", "M500 230 V250");
      setLine("line-bat", "M250 370 H390");
      setLine("line-grid", "M610 370 H750");
      setLine("line-house", carVisible ? "M460 430 C460 500 300 500 300 520" : "M500 430 V520");
      setLine("line-aux", "M540 430 C540 500 700 500 700 520");
      return;
    }
    // Portrait: tall viewBox so the stack fills a phone screen (no tiny letterboxed diagram).
    svg.setAttribute("viewBox", "0 0 1000 1750");
    if (prod) prod.setAttribute("transform", "translate(0, 40)");
    if (mid) mid.setAttribute("transform", "translate(80, 80)");
    // Grid under the battery, house under the inverter (2×2). The car, if any, on a third row.
    if (plateGrid) plateGrid.setAttribute("transform", "translate(-640, 450)");
    if (grid) grid.setAttribute("transform", "translate(40, 700)");
    if (low) low.setAttribute("transform", "");
    if (house) house.setAttribute("transform", "translate(200, 210)");
    if (aux) aux.setAttribute("transform", "translate(-40, 620)");
    setLine("line-solar", "M500 284 V330");
    setLine("line-bat", "M330 450 H470");
    setLine("line-grid", "M220 540 V700");
    setLine("line-house", "M580 540 V700");
    setLine("line-aux", "M580 910 C580 1020 700 1100 700 1160");
  }

  function layoutCar(visible) {
    layout(visible);
  }

  function render(flow) {
    if (!flow) return;
    const c = flow.colours || {};
    const solar = c.solar || "#e0af29";
    const charge = c.battery_charge || "#2d8721";
    const discharge = c.battery_discharge || "#9b2c2c";
    const gridC = c.grid || "#5c5757";
    const exp = c.grid_export || "#11af0e";
    const houseC = c.house || "#b7b3b3";
    const houseOff = c.house_off || "#808080";
    const auxC = c.aux || "#00b54b";
    const dir = flow.directions || {};

    (flow.pv || []).forEach((pv, i) => {
      const n = i + 1;
      const w = fmtW(pv.power_w);
      setText("flow-pv" + n, w || "no disponible", !w);
      const panel = document.querySelector("#node-pv" + n + " .solar-panel");
      if (panel) {
        const lit = pv.power_w != null && pv.power_w > 5;
        panel.querySelectorAll(".panel-frame, .panel-cell").forEach((node) => {
          node.classList.toggle("lit", lit);
        });
      }
    });
    const sw = fmtW(flow.solar_w);
    setText("flow-solar-w", sw ? ("Total " + sw) : "Total no disponible", !sw);
    const sd = fmtKwh(flow.solar_daily_kwh);
    setText("flow-solar-daily", sd ? ("Hoy " + sd) : "Hoy no disponible", !sd);

    const bw = fmtW(flow.battery_w == null ? null : Math.abs(flow.battery_w));
    setText("flow-bat-w", bw || "no disponible", !bw);
    const left = flow.battery_remaining_wh == null ? null : (flow.battery_remaining_wh / 1000).toFixed(1) + " kWh";
    setText("flow-bat-left", left || "", !left);
    setBatteryFill(flow.battery_soc, dir.battery, c);
    let eta = null;
    if (dir.battery === "discharge" && flow.battery_soc_min != null) {
      const label = fmtEta(flow.battery_eta_seconds);
      if (label) {
        const min = Number(flow.battery_soc_min).toFixed(0);
        eta = label === "0 min" ? ("en el mínimo (" + min + " %)") : (label + " hasta " + min + " %");
      }
    } else if (dir.battery === "charge" && flow.battery_soc_max != null) {
      const label = fmtEta(flow.battery_eta_seconds);
      if (label) {
        const max = Number(flow.battery_soc_max).toFixed(0);
        eta = label === "0 min" ? ("en el máximo (" + max + " %)") : (label + " hasta " + max + " %");
      }
    }
    setText("flow-bat-eta", eta || "", false);

    const iw = fmtW(flow.inverter_w);
    setText("flow-inv-w", iw || "no disponible", !iw);

    const gw = fmtW(flow.grid_w == null ? null : Math.abs(flow.grid_w));
    setText("flow-grid-w", gw || "no disponible", !gw);
    const gi = fmtKwh(flow.grid_daily_import_kwh);
    const ge = fmtKwh(flow.grid_daily_export_kwh);
    const dailyBits = [];
    if (gi) dailyBits.push("imp " + gi);
    if (ge) dailyBits.push("exp " + ge);
    setText("flow-grid-daily", dailyBits.length ? ("Hoy " + dailyBits.join(" · ")) : "Hoy no disponible", !dailyBits.length);
    const absent = document.getElementById("grid-absent");
    if (absent) absent.setAttribute("visibility", flow.grid_connected === false ? "visible" : "hidden");
    const tower = document.getElementById("grid-tower");
    if (tower) tower.classList.toggle("absent", flow.grid_connected === false);

    const hw = fmtW(flow.house_w);
    setText("flow-house-w", hw || "no disponible", !hw);
    const ld = fmtKwh(flow.load_daily_kwh);
    setText("flow-house-daily", ld ? ("Hoy " + ld) : "Hoy no disponible", !ld);

    const carOn = flow.aux_vehicle_connected === true;
    layoutCar(carOn);
    if (carOn) {
      const aw = fmtW(flow.aux_w);
      setText("flow-aux-w", aw || "no disponible", !aw);
      const ad = fmtKwh(flow.aux_daily_kwh);
      setText("flow-aux-daily", ad ? ("Hoy " + ad) : "Hoy no disponible", !ad);
      const cable = document.getElementById("car-cable");
      if (cable) cable.classList.toggle("on", !!(dir.inverter_to_aux));
    }

    paintLine("line-solar", dir.solar_to_inverter, solar, false, flow.solar_w);
    const batOn = dir.battery === "charge" || dir.battery === "discharge";
    paintLine("line-bat", batOn, dir.battery === "charge" ? charge : discharge, dir.battery === "charge", flow.battery_w);
    const gridOn = dir.grid === "import" || dir.grid === "export";
    paintLine("line-grid", gridOn, dir.grid === "export" ? exp : gridC, dir.grid === "import", flow.grid_w);
    paintLine("line-house", dir.inverter_to_house, dir.inverter_to_house ? houseC : houseOff, false, flow.house_w);
    paintLine("line-aux", carOn && dir.inverter_to_aux, auxC, false, flow.aux_w);

    const raws = {
      "flow-solar-w": flow.solar_w,
      "flow-bat-w": flow.battery_w,
      "flow-grid-w": flow.grid_w,
      "flow-inv-w": flow.inverter_w,
      "flow-house-w": flow.house_w,
      "flow-aux-w": flow.aux_w,
    };
    Object.keys(raws).forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.setAttribute("data-raw", raws[id] == null ? "" : String(raws[id]));
    });

    const batPlate = document.getElementById("plate-bat");
    if (batPlate) {
      batPlate.setAttribute("stroke", dir.battery === "charge" ? charge : dir.battery === "discharge" ? discharge : "#22304a");
    }
    const gridPlate = document.getElementById("plate-grid");
    if (gridPlate) {
      const stroke = flow.grid_connected === false ? (c.grid_off || "#ef4444") : dir.grid === "export" ? exp : dir.grid === "import" ? gridC : "#22304a";
      gridPlate.setAttribute("stroke", stroke);
    }
    const auxPlate = document.getElementById("plate-aux");
    if (auxPlate) auxPlate.setAttribute("stroke", dir.inverter_to_aux ? auxC : "#22304a");
    if (root) {
      root.classList.toggle("car-visible", carOn);
      root.classList.toggle("grid-absent", flow.grid_connected === false);
      root.classList.toggle("bat-charge", dir.battery === "charge");
      root.classList.toggle("bat-discharge", dir.battery === "discharge");
    }
  }

  return { mount: mount, render: render, fmtW: fmtW, fmtKwh: fmtKwh, fmtEta: fmtEta };
})();
