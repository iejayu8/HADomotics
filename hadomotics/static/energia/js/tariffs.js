/* Factura por tramos 2.0TD e indicador de uso solar. Los números vienen de GET /api/energy/tariffs. */
"use strict";

window.TariffView = (function () {
  let root = null;
  let last = null;

  const FACES = {
    muy_mal: { label: "Muy mal uso", color: "#ef4444",
      d: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M8.2 9.2v.2 M15.8 9.2v.2 M8.5 16.2c1.2-1.6 2.6-2.2 3.5-2.2s2.3.6 3.5 2.2" },
    mejorable: { label: "Mejorable", color: "#f59e0b",
      d: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M8.2 9.2v.2 M15.8 9.2v.2 M8.8 15.6c1.1-1 2.2-1.4 3.2-1.4s2.1.4 3.2 1.4" },
    aceptable: { label: "Aceptable", color: "#e0af29",
      d: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M8.2 9.2v.2 M15.8 9.2v.2 M8.6 15.2h6.8" },
    bueno: { label: "Bueno", color: "#22c55e",
      d: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M8.2 9.2v.2 M15.8 9.2v.2 M8.5 14c1.2 1.6 2.6 2.3 3.5 2.3s2.3-.7 3.5-2.3" },
    optimo: { label: "Óptimo", color: "#22c55e",
      d: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z M8.2 9.2v.2 M15.8 9.2v.2 M8.2 13.6c1.4 2.2 2.9 3.2 3.8 3.2s2.4-1 3.8-3.2 M12 1.6v-0.8 M19.2 6.2l0.7-.7 M4.8 6.2l-.7-.7" },
  };
  const LEVEL_ORDER = ["muy_mal", "mejorable", "aceptable", "bueno", "optimo"];
  const PARTS = [
    ["autarky", "Autarquía"],
    ["valle_share", "Cuota de valle"],
    ["pv_used", "Autoconsumo FV"],
    ["missed", "Turno perdido"],
  ];

  function panelRoot() {
    try {
      const w = window;
      for (const k of Object.keys(w)) {
        if (w[k] && typeof w[k].panelRoot === "function") {
          const r = w[k].panelRoot();
          if (typeof r === "string") return r;
        }
      }
    } catch (err) { /* ignore */ }
    return "";
  }

  function euro(n) {
    if (n == null || Number.isNaN(Number(n))) return "—";
    const v = Number(n);
    const sign = v < 0 ? "−" : "";
    return sign + Math.abs(v).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  }

  function kwh(n) {
    if (n == null || Number.isNaN(Number(n))) return "—";
    return Number(n).toLocaleString("es-ES", { maximumFractionDigits: 1 }) + " kWh";
  }

  function pct(n) {
    if (n == null || Number.isNaN(Number(n))) return "—";
    return Number(n).toLocaleString("es-ES", { maximumFractionDigits: 0 }) + " %";
  }

  function faceSvg(key, big) {
    const f = FACES[key] || FACES.aceptable;
    const size = big ? 56 : 36;
    return '<svg class="bill-face" viewBox="0 0 24 24" width="' + size + '" height="' + size + '" aria-hidden="true">'
      + '<path d="' + f.d + '" fill="none" stroke="' + f.color + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
      + "</svg>";
  }

  function mount(container) {
    container.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "bill";
    wrap.id = "energyBill";
    wrap.innerHTML = '<div class="bill-loading">Cargando el desglose de la factura…</div>';
    container.appendChild(wrap);
    root = wrap;
  }

  function render(data) {
    if (!root) return;
    last = data;
    if (!data || data.ok === false) {
      root.innerHTML = '<div class="bill-error">' + (data && data.error ? data.error : "No se pudo calcular la factura.") + "</div>";
      return;
    }
    const months = data.months || [];
    const sel = months.map((m) => {
      const v = m.year + "-" + String(m.month).padStart(2, "0");
      const cur = (m.year === data.year && m.month === data.month) ? " selected" : "";
      const tag = m.unreliable ? " (datos no fiables)" : (m.current ? " (en curso)" : "");
      return '<option value="' + v + '"' + cur + ">" + m.label + tag + "</option>";
    }).join("");
    const bands = data.bands || {};
    const bandCards = ["valle", "llano", "punta"].map((b) => {
      const row = bands[b] || {};
      const title = b.charAt(0).toUpperCase() + b.slice(1);
      return '<article class="bill-band bill-band-' + b + '">'
        + "<h3>" + title + "</h3>"
        + '<div class="bill-kwh">' + kwh(row.kwh_import) + "</div>"
        + '<div class="bill-eur">' + euro(row.eur) + "</div>"
        + (row.kwh_export ? '<div class="bill-sub">vertido ' + kwh(row.kwh_export) + "</div>" : "")
        + "</article>";
    }).join("");
    const e = data.eur || {};
    const k = data.kwh || {};
    const score = data.score || {};
    const parts = score.parts || {};
    const level = score.level || "aceptable";
    const faces = LEVEL_ORDER.map((key) => {
      const f = FACES[key];
      const on = key === level ? " on" : "";
      return '<div class="bill-level' + on + '" data-level="' + key + '">'
        + faceSvg(key, key === level)
        + "<span>" + f.label + "</span></div>";
    }).join("");
    const partRows = PARTS.map(([key, label]) => {
      const v = parts[key] == null ? 0 : Number(parts[key]);
      const invert = key === "missed";
      const bar = invert ? Math.max(0, 100 - v) : v;
      return '<div class="bill-part"><span>' + label + "</span>"
        + '<span class="bill-part-val">' + pct(v) + "</span>"
        + '<div class="bill-bar"><i style="width:' + Math.max(0, Math.min(100, bar)) + '%"></i></div></div>';
    }).join("");
    const warn = data.unreliable
      ? '<div class="bill-warn" role="status">' + (data.unreliable_reason || "Los datos de este mes no son fiables.") + "</div>"
      : "";
    const proj = data.current && e.projected != null
      ? '<div class="bill-row bill-proj"><span>Proyección a fin de mes (ritmo de este mes)</span><strong>' + euro(e.projected) + "</strong></div>"
        + '<p class="bill-note">Si sigues al ritmo actual, el mes se iría a esa cifra. Es una estimación, no una factura cerrada.</p>'
      : "";
    const cov = data.coverage != null ? Math.round(data.coverage * 100) : null;
    const covLine = cov != null ? '<p class="bill-note">Cobertura de datos: ' + cov + " % de las horas del periodo.</p>" : "";

    root.innerHTML = '<header class="bill-head">'
      + "<div><h2>" + (data.label || "Factura") + "</h2>"
      + (data.current ? '<span class="bill-badge">Mes en curso</span>' : "")
      + "</div>"
      + '<label class="bill-month">Mes <select id="billMonth">' + sel + "</select></label>"
      + "</header>"
      + warn
      + '<div class="bill-layout">'
      + '<div class="bill-main">'
      + '<div class="bill-bands">' + bandCards + "</div>"
      + '<section class="bill-close">'
      + '<div class="bill-row"><span>Energía importada</span><span>' + euro(e.import) + "</span></div>"
      + '<div class="bill-row"><span>Compensación de excedentes (sin tope)</span><span>− ' + euro(e.compensation).replace("−", "") + "</span></div>"
      + '<div class="bill-row"><span>Término de energía</span><span>' + euro(e.energy) + "</span></div>"
      + '<div class="bill-row"><span>Término de potencia</span><span>' + euro(e.power) + "</span></div>"
      + '<div class="bill-row"><span>Subtotal sin impuestos</span><span>' + euro(e.pretax) + "</span></div>"
      + '<div class="bill-row"><span>IVA e impuesto eléctrico (× ' + String(data.tax_factor || 1.2718).replace(".", ",") + ")</span><span>" + euro(e.tax) + "</span></div>"
      + '<div class="bill-row bill-total"><span>Estimación total</span><strong>' + euro(e.total) + "</strong></div>"
      + proj
      + '<p class="bill-note">' + (data.note || "") + "</p>"
      + covLine
      + '<p class="bill-note muted">Consumo casa ' + kwh(k.load) + " · producción " + kwh(k.pv) + " · importado " + kwh(k.import) + " · vertido " + kwh(k.export) + "</p>"
      + "</section></div>"
      + '<aside class="bill-score" aria-label="Uso solar para la factura">'
      + "<h3>Uso solar para la factura</h3>"
      + '<div class="bill-score-now">' + faceSvg(level, true)
      + '<div><div class="bill-score-label">' + (score.label || "") + "</div>"
      + '<div class="bill-score-num">' + (score.value != null ? score.value.toLocaleString("es-ES", { maximumFractionDigits: 1 }) : "—") + " / 100</div></div></div>"
      + '<div class="bill-levels">' + faces + "</div>"
      + '<h4>Desglose de la puntuación</h4>'
      + partRows
      + "</aside></div>";

    const select = root.querySelector("#billMonth");
    if (select) {
      select.addEventListener("change", function () {
        const [y, m] = select.value.split("-");
        load(Number(y), Number(m));
      });
    }
  }

  async function load(year, month) {
    if (!root) return;
    root.classList.add("is-loading");
    const q = (year && month) ? ("?year=" + year + "&month=" + month) : "";
    try {
      const r = await fetch(panelRoot() + "/api/energy/tariffs" + q, { cache: "no-store" });
      const data = await r.json().catch(function () { return {}; });
      if (!r.ok) {
        render({ ok: false, error: data.error || "No se pudo leer el desglose." });
        return;
      }
      render(data);
    } catch (err) {
      render({ ok: false, error: "No se pudo leer el desglose de la factura." });
    } finally {
      if (root) root.classList.remove("is-loading");
    }
  }

  return { mount: mount, load: load, render: render };
})();
