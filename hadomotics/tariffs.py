"""Tarifa 2.0TD, estimación de factura e indicador de uso solar.

Cálculos puros (sin I/O de Home Assistant). Las estadísticas horarias las
inyecta el servidor por WebSocket de solo lectura.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from typing import Iterable
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Madrid")

# Precios de la factura de Naturgy (base, sin IVA ni IEE).
DEFAULT_PRICE_VALLE = 0.093991
DEFAULT_PRICE_LLANO = 0.138888
DEFAULT_PRICE_PUNTA = 0.231734
DEFAULT_COMPENSATION = 0.076312
DEFAULT_POWER_EUR_PER_DAY = 1.349962  # 5,75 kW × (P1 + P2)
# IEE 5,11269632 % × IVA 21 % = 1,2718. El total se muestra con este factor.
DEFAULT_TAX_FACTOR = 1.2718

# Festivos nacionales (mes, día). Viernes Santo se calcula aparte (móvil).
FIXED_NATIONAL_HOLIDAYS = (
    (1, 1),    # Año Nuevo
    (1, 6),    # Reyes / Epifanía
    (5, 1),    # Fiesta del Trabajo
    (8, 15),   # Asunción
    (10, 12),  # Fiesta Nacional de España
    (11, 1),   # Todos los Santos
    (12, 6),   # Día de la Constitución
    (12, 8),   # Inmaculada Concepción
    (12, 25),  # Navidad
)

# Meses cuyas cifras no deben usarse como referencia (contador reiniciado, etc.).
UNRELIABLE_MONTHS = {
    (2026, 6): "Reinicio del contador de consumo; las cifras de este mes no son fiables.",
}

# Indicador: umbrales acordados (óptimo a partir de 75).
LEVELS = (
    (40, "muy_mal", "Muy mal uso"),
    (55, "mejorable", "Mejorable"),
    (65, "aceptable", "Aceptable"),
    (75, "bueno", "Bueno"),
    (None, "optimo", "Óptimo"),
)

BANDS = ("valle", "llano", "punta")


def easter_sunday(year: int) -> date:
    """Domingo de Pascua (algoritmo de Meeus/Jones/Butcher, calendario gregoriano)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    ll = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ll) // 451
    month, day = divmod(h + ll - 7 * m + 114, 31)
    return date(year, month, day + 1)


def good_friday(year: int) -> date:
    return easter_sunday(year) - timedelta(days=2)


def national_holidays(year: int, *, include_good_friday: bool = True, extra: Iterable[date] | None = None) -> set[date]:
    days = {date(year, m, d) for m, d in FIXED_NATIONAL_HOLIDAYS}
    if include_good_friday:
        days.add(good_friday(year))
    if extra:
        days.update(extra)
    return days


def parse_holiday_md(text: str | None) -> list[tuple[int, int]]:
    """Lista de (mes, día) a partir de '01-01, 05-01, 12-25' o líneas."""
    if not text:
        return list(FIXED_NATIONAL_HOLIDAYS)
    out: list[tuple[int, int]] = []
    seen = set()
    for raw in str(text).replace(";", ",").replace("\n", ",").split(","):
        part = raw.strip()
        if not part:
            continue
        bits = part.replace("/", "-").split("-")
        if len(bits) != 2:
            raise ValueError(f"festivo no válido: {part}")
        try:
            month, day = int(bits[0]), int(bits[1])
            date(2000, month, day)  # 2000 is a leap year, so 29-02 is accepted as a date pattern
        except ValueError as exc:
            raise ValueError(f"festivo no válido: {part}") from exc
        key = (month, day)
        if key not in seen:
            seen.add(key)
            out.append(key)
    return out


def format_holiday_md(pairs: Iterable[tuple[int, int]] | None) -> str:
    pairs = list(pairs) if pairs is not None else list(FIXED_NATIONAL_HOLIDAYS)
    return ", ".join(f"{m:02d}-{d:02d}" for m, d in pairs)


def is_national_holiday(day: date, holidays: set[date] | None = None, *, include_good_friday: bool = True) -> bool:
    hols = holidays if holidays is not None else national_holidays(day.year, include_good_friday=include_good_friday)
    return day in hols


def band_for(dt: datetime, holidays: set[date] | None = None, *, include_good_friday: bool = True) -> str:
    """Tramo 2.0TD de la hora que empieza en ``dt`` (peninsular, Europe/Madrid)."""
    local = dt.astimezone(TZ) if dt.tzinfo else dt.replace(tzinfo=TZ)
    day = local.date()
    if local.weekday() >= 5 or is_national_holiday(day, holidays, include_good_friday=include_good_friday):
        return "valle"
    hour = local.hour
    if hour < 8:
        return "valle"
    if 10 <= hour < 14 or 18 <= hour < 22:
        return "punta"
    return "llano"


def _num(value, default=None) -> float | None:
    if value is None or value == "":
        return default
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    if n != n:  # NaN
        return default
    return n


def clamp01(value: float | None) -> float:
    if value is None:
        return 0.0
    return max(0.0, min(1.0, float(value)))


def level_for(score: float | None) -> tuple[str, str]:
    if score is None:
        return "aceptable", "Aceptable"
    s = float(score)
    for upper, key, label in LEVELS:
        if upper is None or s < upper:
            return key, label
    return "optimo", "Óptimo"


def usage_score(load: float, pv: float, imp: float, exp: float,
                imp_valle: float, imp_punta: float, exp_valle: float, exp_llano: float) -> dict:
    """Puntuación 0–100 del aprovechamiento solar y de los tramos para la factura."""
    autarky = clamp01(1.0 - (imp / load)) if load and load > 0 else 0.0
    valle_share = clamp01(imp_valle / imp) if imp and imp > 0 else 1.0
    pv_used = clamp01((pv - exp) / pv) if pv and pv > 0 else 0.0
    missed_raw = min(max(exp_valle, 0) + max(exp_llano, 0), max(imp_punta, 0)) / pv if pv and pv > 0 else 0.0
    missed = clamp01(missed_raw)
    score = 100.0 * (0.45 * autarky + 0.25 * valle_share + 0.20 * pv_used + 0.10 * (1.0 - missed))
    key, label = level_for(score)
    return {
        "value": round(score, 1),
        "level": key,
        "label": label,
        "parts": {
            "autarky": round(autarky * 100, 1),
            "valle_share": round(valle_share * 100, 1),
            "pv_used": round(pv_used * 100, 1),
            "missed": round(missed * 100, 1),
        },
    }


def project_at_pace(accrued: float, elapsed_hours: float, month_hours: float) -> float | None:
    """Proyección a fin de mes al ritmo del mes en curso (no usa el año pasado)."""
    if elapsed_hours is None or elapsed_hours <= 0 or month_hours is None or month_hours <= 0:
        return None
    return accrued * (month_hours / elapsed_hours)


def month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    last = monthrange(year, month)[1]
    start = datetime(year, month, 1, tzinfo=TZ)
    end = datetime(year, month, last, 23, 59, 59, tzinfo=TZ)
    return start, end


def parse_hour_start(point: dict) -> datetime | None:
    raw = point.get("start")
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        ms = float(raw)
        if ms > 1e12:
            ms /= 1000.0
        return datetime.fromtimestamp(ms, tz=timezone.utc).astimezone(TZ)
    text = str(raw)
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    return dt.astimezone(TZ)


def point_change(point: dict, previous: dict | None = None) -> float | None:
    """kWh de la hora: ``change`` si existe; si no, diferencia de ``sum`` o ``state``."""
    ch = _num(point.get("change"))
    if ch is not None:
        return ch
    if previous:
        for key in ("sum", "state"):
            cur, prev = _num(point.get(key)), _num(previous.get(key))
            if cur is not None and prev is not None:
                return cur - prev
    return None


def statistics_to_hours(raw: dict, ids: dict) -> list[dict]:
    """Convierte el resultado de ``recorder/statistics_during_period`` en horas locales.

    ``ids`` mapea 'imp'|'exp'|'pv'|'load' al statistic_id.
    """
    by_start: dict[int, dict] = {}
    for key, sid in ids.items():
        series = (raw or {}).get(sid) or []
        prev = None
        for pt in series:
            start = parse_hour_start(pt)
            if start is None:
                continue
            delta = point_change(pt, prev)
            prev = pt
            if delta is None:
                continue
            stamp = int(start.timestamp())
            rec = by_start.setdefault(stamp, {"start": start, "imp": 0.0, "exp": 0.0, "pv": 0.0, "load": 0.0})
            rec[key] = rec.get(key, 0.0) + float(delta)
    return [by_start[k] for k in sorted(by_start)]


def default_tariff() -> dict:
    return {
        "price_valle": DEFAULT_PRICE_VALLE,
        "price_llano": DEFAULT_PRICE_LLANO,
        "price_punta": DEFAULT_PRICE_PUNTA,
        "compensation": DEFAULT_COMPENSATION,
        "power_eur_per_day": DEFAULT_POWER_EUR_PER_DAY,
        "tax_factor": DEFAULT_TAX_FACTOR,
        "include_good_friday": True,
        "holidays_md": list(FIXED_NATIONAL_HOLIDAYS),
    }


def _clean_price(value, *, lo=0.0, hi=10.0):
    n = _num(value)
    if n is None or n < lo or n > hi:
        raise ValueError("precio fuera de rango")
    return n


def sanitize_tariff_overrides(data: dict) -> dict:
    """Valida los campos de tarifa de Ajustes. ``None`` borra el override."""
    out = {}
    mapping = {
        "tariff_price_valle": ("price_valle", 0.0, 5.0),
        "tariff_price_llano": ("price_llano", 0.0, 5.0),
        "tariff_price_punta": ("price_punta", 0.0, 5.0),
        "tariff_compensation": ("compensation", 0.0, 5.0),
        "tariff_power_eur_per_day": ("power_eur_per_day", 0.0, 50.0),
        "tariff_tax_factor": ("tax_factor", 0.5, 3.0),
    }
    for src, (dest, lo, hi) in mapping.items():
        if src not in data and dest not in data:
            continue
        raw = data[src] if src in data else data[dest]
        if raw is None or raw == "" or str(raw).strip().lower() == "auto":
            out[src] = None  # signal delete
            continue
        out[src] = _clean_price(raw, lo=lo, hi=hi)
    if "tariff_good_friday" in data:
        out["tariff_good_friday"] = bool(data["tariff_good_friday"])
    if "tariff_holidays" in data:
        raw = data["tariff_holidays"]
        if raw is None or raw == "" or raw == "auto":
            out["tariff_holidays"] = None
        elif isinstance(raw, (list, tuple)):
            text = ", ".join(str(x) for x in raw)
            out["tariff_holidays"] = format_holiday_md(parse_holiday_md(text))
        else:
            out["tariff_holidays"] = format_holiday_md(parse_holiday_md(str(raw)))
    return out


def resolve_tariff(ui: dict | None, states: dict | None, entities: dict | None) -> dict:
    """Prioridad: override de Ajustes → sensor de HA (si existe y es válido) → factura.

    El factor de impuestos no toma el 1 de HA (los precios de la factura van
    sin impuesto); por defecto se aplica 1,2718 salvo que el usuario lo cambie
    o HA exponga un factor distinto de 1.
    """
    ui = ui or {}
    states = states or {}
    entities = entities or {}
    base = default_tariff()
    sources = {k: "default" for k in ("price_valle", "price_llano", "price_punta", "compensation", "power_eur_per_day", "tax_factor")}

    def from_state(eid):
        if not eid:
            return None
        st = states.get(eid)
        if not st:
            return None
        raw = st.get("state") if isinstance(st, dict) else st
        n = _num(raw)
        if n is None:
            return None
        return n

    ha_map = {
        "price_valle": entities.get("price_valle") or "input_number.precio_kwh_valle",
        "price_llano": entities.get("price_llano") or "input_number.precio_kwh_llano",
        "price_punta": entities.get("price_punta") or "input_number.precio_kwh_punta",
        "compensation": entities.get("compensation") or "input_number.precio_kwh_compensacion",
        "power_eur_per_day": entities.get("power_per_day") or "sensor.coste_potencia_diario",
        "tax_factor": entities.get("tax_factor") or "input_number.factor_impuestos_energia",
    }
    for key, eid in ha_map.items():
        n = from_state(eid)
        if n is None:
            continue
        if key == "tax_factor" and abs(n - 1.0) < 1e-9:
            # HA lo deja en 1 porque los precios son la base; no lo usamos.
            continue
        if n < 0:
            continue
        base[key] = n
        sources[key] = "ha"

    ui_map = {
        "price_valle": "tariff_price_valle",
        "price_llano": "tariff_price_llano",
        "price_punta": "tariff_price_punta",
        "compensation": "tariff_compensation",
        "power_eur_per_day": "tariff_power_eur_per_day",
        "tax_factor": "tariff_tax_factor",
    }
    for key, uk in ui_map.items():
        if uk not in ui or ui[uk] is None or ui[uk] == "":
            continue
        n = _num(ui[uk])
        if n is None:
            continue
        base[key] = n
        sources[key] = "ui"

    if "tariff_good_friday" in ui and ui["tariff_good_friday"] is not None:
        base["include_good_friday"] = bool(ui["tariff_good_friday"])
        sources["holidays"] = "ui"
    if ui.get("tariff_holidays"):
        try:
            base["holidays_md"] = parse_holiday_md(ui["tariff_holidays"])
            sources["holidays"] = "ui"
        except ValueError:
            pass
    if "holidays" not in sources:
        sources["holidays"] = "default"

    base["sources"] = sources
    return base


def summarize_month(hours: list[dict], year: int, month: int, tariff: dict | None = None,
                    now: datetime | None = None) -> dict:
    """Desglose de un mes: kWh y € por tramo, potencia, compensación, impuestos, score y proyección."""
    tariff = {**default_tariff(), **(tariff or {})}
    start, end = month_bounds(year, month)
    now = now.astimezone(TZ) if now and now.tzinfo else (now.replace(tzinfo=TZ) if now else datetime.now(TZ))
    current = (now.year, now.month) == (year, month)
    days_in_month = monthrange(year, month)[1]
    month_hours = days_in_month * 24.0

    include_gf = tariff.get("include_good_friday", True)
    holidays = set()
    for m, d in (tariff.get("holidays_md") or FIXED_NATIONAL_HOLIDAYS):
        try:
            holidays.add(date(year, m, d))
        except ValueError:
            continue
    if include_gf:
        holidays.add(good_friday(year))

    prices = {
        "valle": float(tariff["price_valle"]),
        "llano": float(tariff["price_llano"]),
        "punta": float(tariff["price_punta"]),
    }
    comp_price = float(tariff["compensation"])
    power_day = float(tariff["power_eur_per_day"])
    tax = float(tariff["tax_factor"])

    bands = {b: {"kwh_import": 0.0, "kwh_export": 0.0, "eur": 0.0} for b in BANDS}
    totals = {"import": 0.0, "export": 0.0, "pv": 0.0, "load": 0.0}
    used_hours = 0
    first_ts = None
    last_ts = None

    for rec in hours or []:
        st = rec["start"] if isinstance(rec.get("start"), datetime) else parse_hour_start(rec)
        if st is None:
            continue
        st = st.astimezone(TZ) if st.tzinfo else st.replace(tzinfo=TZ)
        if st < start or st > end:
            continue
        if current and st > now:
            continue
        band = band_for(st, holidays, include_good_friday=include_gf)
        imp = float(rec.get("imp") or 0)
        exp = float(rec.get("exp") or 0)
        pv = float(rec.get("pv") or 0)
        load = float(rec.get("load") or 0)
        bands[band]["kwh_import"] += imp
        bands[band]["kwh_export"] += exp
        bands[band]["eur"] += imp * prices[band]
        totals["import"] += imp
        totals["export"] += exp
        totals["pv"] += pv
        totals["load"] += load
        used_hours += 1
        first_ts = st if first_ts is None else min(first_ts, st)
        last_ts = st if last_ts is None else max(last_ts, st)

    eur_import = sum(bands[b]["eur"] for b in BANDS)
    for b in BANDS:
        bands[b]["kwh_import"] = round(bands[b]["kwh_import"], 3)
        bands[b]["kwh_export"] = round(bands[b]["kwh_export"], 3)
        bands[b]["eur"] = round(bands[b]["eur"], 2)
    # Compensación SIN tope (puede superar el coste de importación).
    eur_comp = totals["export"] * comp_price
    eur_energy = eur_import - eur_comp

    if current:
        elapsed_hours = max((now - start).total_seconds() / 3600.0, 0.0)
        # La potencia se cobra cada día natural, incluido el de hoy.
        power_days = min(now.day, days_in_month)
        expected_hours = elapsed_hours
    else:
        elapsed_hours = month_hours
        power_days = days_in_month
        expected_hours = month_hours

    eur_power = power_day * power_days
    eur_pretax = eur_energy + eur_power
    eur_total = eur_pretax * tax
    eur_tax = eur_total - eur_pretax

    energy_proj = project_at_pace(eur_energy, elapsed_hours, month_hours) if current else eur_energy
    power_proj = power_day * days_in_month
    pretax_proj = (energy_proj + power_proj) if energy_proj is not None else None
    total_proj = (pretax_proj * tax) if pretax_proj is not None else None

    coverage = (used_hours / expected_hours) if expected_hours else 0.0
    unreliable = (year, month) in UNRELIABLE_MONTHS
    reason = UNRELIABLE_MONTHS.get((year, month))
    if totals["load"] < -1:
        unreliable = True
        reason = reason or "El consumo del mes es negativo (posible reinicio del contador)."

    score = usage_score(
        totals["load"], totals["pv"], totals["import"], totals["export"],
        bands["valle"]["kwh_import"], bands["punta"]["kwh_import"],
        bands["valle"]["kwh_export"], bands["llano"]["kwh_export"],
    )

    months_es = ("", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
                 "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre")
    label = f"{months_es[month]} {year}"

    def r2(v):
        return None if v is None else round(float(v), 2)

    def r3(v):
        return None if v is None else round(float(v), 3)

    return {
        "year": year,
        "month": month,
        "label": label,
        "current": current,
        "unreliable": unreliable,
        "unreliable_reason": reason,
        "coverage": round(coverage, 4),
        "hours": used_hours,
        "days_in_month": days_in_month,
        "elapsed_hours": round(elapsed_hours, 2),
        "bands": bands,
        "kwh": {k: r3(v) for k, v in totals.items()},
        "eur": {
            "import": r2(eur_import),
            "compensation": r2(eur_comp),
            "energy": r2(eur_energy),
            "power": r2(eur_power),
            "pretax": r2(eur_pretax),
            "tax": r2(eur_tax),
            "total": r2(eur_total),
            "projected_energy": r2(energy_proj) if current else None,
            "projected_power": r2(power_proj) if current else None,
            "projected_pretax": r2(pretax_proj) if current else None,
            "projected": r2(total_proj) if current else None,
        },
        "tax_factor": tax,
        "note": (
            "Estimación. El total incluye IVA e impuesto eléctrico "
            f"(factor {format(tax, '.4f').replace('.', ',')}). No incluye alquiler del contador."
        ),
        "score": score,
        "tariff": {
            "price_valle": prices["valle"],
            "price_llano": prices["llano"],
            "price_punta": prices["punta"],
            "compensation": comp_price,
            "power_eur_per_day": power_day,
            "tax_factor": tax,
            "sources": tariff.get("sources") or {},
        },
    }


def available_months(hours: list[dict], now: datetime | None = None) -> list[dict]:
    now = now.astimezone(TZ) if now and now.tzinfo else (now.replace(tzinfo=TZ) if now else datetime.now(TZ))
    months = set()
    for rec in hours or []:
        st = rec["start"] if isinstance(rec.get("start"), datetime) else parse_hour_start(rec)
        if st is None:
            continue
        st = st.astimezone(TZ)
        months.add((st.year, st.month))
    months.add((now.year, now.month))
    months_es = ("", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
                 "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre")
    out = []
    for year, month in sorted(months, reverse=True):
        out.append({
            "year": year,
            "month": month,
            "label": f"{months_es[month]} {year}",
            "current": (year, month) == (now.year, now.month),
            "unreliable": (year, month) in UNRELIABLE_MONTHS,
        })
    return out
