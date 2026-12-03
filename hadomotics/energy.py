"""HADomotics — Energía (Carga, Solar/Inversor, Batería y flujo).

Cliente fino de Home Assistant: este módulo no guarda ni calcula históricos.
- GET  /energia            panel (el mismo index, abre la sub-app Energía)
- GET  /api/energy/map     mapa de pantallas y entidades
- GET  /api/energy/state   estados solo de las entidades del mapa
- GET  /api/energy/flow    instantánea del flujo (W, kWh, autarquía, dirección)
- GET  /api/energy/options capacidad de batería y parámetros de la tarifa 2.0TD
- PUT  /api/energy/options guarda capacidad y tarifa (solo administradores)
- GET  /api/energy/tariffs desglose valle/llano/punta, factura e indicador (caché + WS solo lectura)
- POST /api/energy/control control deliberado del mapa, con dry_run

Las llamadas reales las hace el servidor con el token de la petición
(get_ha_token / token del usuario), nunca con un HA_TOKEN capturado al importar.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from flask import Blueprint, jsonify, request, send_from_directory

import tariffs

log = logging.getLogger("hadomotics.energy")

MAP_FILE = Path(__file__).resolve().parent / "energy_map.json"

# Servicios permitidos por tipo de control (dominio.servicio).
_ALLOWED = {
    "toggle": {
        "input_boolean.turn_on",
        "input_boolean.turn_off",
        "automation.turn_on",
        "automation.turn_off",
    },
    "number": {"input_number.set_value"},
    "select": {"input_select.select_option"},
}

_KW_UNITS = {"kw", "kilowatt", "kilowatts"}
_W_UNITS = {"w", "watt", "watts"}
FLOW_DEADBAND_W = 1.0
DEFAULT_BATTERY_CAPACITY_WH = 8200.0
DEFAULT_CHARGE_SOC_MAX = 100.0
ADDON_OPTIONS_FILE = Path(os.environ.get("DATA_DIR", "/data")) / "options.json"
UI_OPTIONS_FILE = Path(os.environ.get("DATA_DIR", "/data")) / "energy_options.json"
TARIFF_CACHE_FILE = Path(os.environ.get("DATA_DIR", "/data")) / "energy_tariff_cache.json"
TARIFF_CACHE_TTL_SEC = 15 * 60
_TARIFF_CACHE_LOCK = threading.Lock()
DEFAULT_STAT_IDS = {
    "imp": "sensor.inverter_total_energy_import",
    "exp": "sensor.inverter_total_energy_export",
    "pv": "sensor.inverter_total_production",
    "load": "sensor.inverter_total_load_consumption",
}
KNOWN_CAPACITY_WH = "sensor.battery_capacity_wh"
KNOWN_CAPACITY_KWH = "sensor.inverter_battery_capacity"
# Grid CT values without a unit, at or under this, are kW (the Lovelace card
# auto-converts sensor.inverter_external_consumption, whose unit is kW).
_GRID_BARE_KW_MAX = 100.0


def load_map(path: Path = MAP_FILE) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _walk_items(energy_map: dict):
    for sc in energy_map.get("screens", []):
        for se in sc.get("sections", []):
            for it in se.get("items", []):
                yield it


def mapped_entities(energy_map: dict) -> list[str]:
    out: list[str] = []
    for it in _walk_items(energy_map):
        if it.get("entity") and it["entity"] not in out:
            out.append(it["entity"])
    for eid in flow_entity_ids(energy_map):
        if eid not in out:
            out.append(eid)
    return out


def flow_entity_ids(energy_map: dict) -> list[str]:
    ents = (energy_map.get("flow") or {}).get("entities") or {}
    out: list[str] = []
    for eid in ents.values():
        if isinstance(eid, str) and eid not in out:
            out.append(eid)
    return out


def controls(energy_map: dict) -> dict[str, str]:
    """entity_id -> tipo de control, solo para los controles deliberados."""
    out: dict[str, str] = {}
    for it in _walk_items(energy_map):
        if it.get("control") in _ALLOWED and it.get("entity"):
            out[it["entity"]] = it["control"]
    return out


def validate_control(energy_map: dict, body: dict, current_state: dict | None):
    """Devuelve (domain, service, service_data) o lanza ValueError con el motivo."""
    entity_id = str(body.get("entity_id") or "")
    service_full = str(body.get("service") or "")
    data = body.get("data") or {}
    if not isinstance(data, dict):
        raise ValueError("data debe ser un objeto")
    ctl = controls(energy_map).get(entity_id)
    if not ctl:
        raise ValueError(f"{entity_id or '(vacío)'} no es un control editable")
    if "." not in entity_id or service_full not in _ALLOWED[ctl] or service_full.split(".")[0] != entity_id.split(".")[0]:
        raise ValueError(f"servicio {service_full} no permitido para {entity_id}")
    domain, service = service_full.split(".", 1)
    attrs = (current_state or {}).get("attributes") or {}

    if ctl == "toggle":
        if data:
            raise ValueError("turn_on/turn_off no admite datos")
        return domain, service, {}

    if ctl == "number":
        if set(data) != {"value"}:
            raise ValueError("set_value requiere solo 'value'")
        try:
            value = float(data["value"])
        except (TypeError, ValueError):
            raise ValueError("value no es numérico")
        if current_state is None:
            raise ValueError("estado actual no disponible: no se puede validar el rango")
        lo, hi = attrs.get("min"), attrs.get("max")
        if (lo is not None and value < float(lo)) or (hi is not None and value > float(hi)):
            raise ValueError(f"value fuera de rango [{lo}, {hi}]")
        return domain, service, {"value": value}

    if ctl == "select":
        if set(data) != {"option"}:
            raise ValueError("select_option requiere solo 'option'")
        if current_state is None:
            raise ValueError("estado actual no disponible: no se pueden validar las opciones")
        if data["option"] not in (attrs.get("options") or []):
            raise ValueError(f"opción no válida: {data['option']}")
        return domain, service, {"option": data["option"]}

    raise ValueError("tipo de control desconocido")


def _unit(state: dict | None) -> str:
    if not state:
        return ""
    attrs = state.get("attributes") or {}
    raw = attrs.get("unit_of_measurement") or state.get("unit_of_measurement") or ""
    return str(raw).strip().lower()


def state_number(state: dict | None) -> float | None:
    if not state:
        return None
    raw = state.get("state")
    if raw is None or raw in ("", "unknown", "unavailable", "none", "None"):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    if value != value:  # NaN
        return None
    return value


def power_watts(state: dict | None, *, kw_if_small: bool = False) -> float | None:
    """Watts from a Home Assistant power state.

    ``kW`` is multiplied by 1000. ``sensor.inverter_external_consumption`` is
    published in kW; pass ``kw_if_small`` so a bare small reading (no unit)
    is treated as kW the same way the sunsynk card auto-converts that sensor.
    """
    value = state_number(state)
    if value is None:
        return None
    unit = _unit(state)
    if unit in _KW_UNITS:
        return value * 1000.0
    if unit in _W_UNITS or unit == "":
        if kw_if_small and unit == "" and abs(value) <= _GRID_BARE_KW_MAX:
            return value * 1000.0
        return value
    if unit in {"mw"}:
        return value * 1_000_000.0
    return value


def energy_kwh(state: dict | None) -> float | None:
    value = state_number(state)
    if value is None:
        return None
    unit = _unit(state)
    if unit == "wh":
        return value / 1000.0
    if unit == "mwh":
        return value * 1000.0
    return value


def autarky_percent(load_kwh: float | None, import_kwh: float | None) -> float | None:
    """Daily self-sufficiency, the sunsynk ``autarky: energy`` figure.

    (consumo diario − importación diaria) / consumo diario, clamped to 0–100.
    """
    if load_kwh is None or import_kwh is None or load_kwh <= 0:
        return None
    pct = (load_kwh - import_kwh) / load_kwh * 100.0
    return max(0.0, min(100.0, pct))


def house_watts(inverter_w: float | None, aux_w: float | None) -> float | None:
    """Casa, derived like the card: inverter L1 output minus the AUX car.

    The Lovelace card does not configure an essential-power entity. If the
    car power is unavailable, the house figure is the inverter output rather
    than a subtraction of a missing number.
    """
    if inverter_w is None:
        return None
    if aux_w is None:
        return inverter_w
    return max(0.0, inverter_w - aux_w)


def _text_state(state: dict | None) -> str | None:
    if not state:
        return None
    raw = state.get("state")
    if raw is None or raw in ("", "unknown", "unavailable", "none", "None"):
        return None
    return str(raw)


def _bool_state(state: dict | None) -> bool | None:
    raw = _text_state(state)
    if raw is None:
        return None
    if raw in ("on", "true", "True", "home"):
        return True
    if raw in ("off", "false", "False"):
        return False
    return None


# Estados OCPP/Deye en los que hay un vehículo en el cargador.
# "Available" es el único estado de "sin sesión". Faulted se trata como
# sesión presente porque el coche puede seguir enchufado durante un fallo.
AUX_VEHICLE_STATES = frozenset({
    "preparing",
    "charging",
    "suspendedev",
    "suspendedevse",
    "finishing",
    "faulted",
})


def vehicle_connected(status: str | None, aux_w: float | None) -> bool:
    """True only when the charger reports a vehicle session.

    binary_sensor.evse_connection is the charger being online, not a plug.
    sensor.evse_charging_operational_state: Available = no vehicle.
    If the status entity is missing, infer connected only from charging power
    (do not invent a connection from evse_connection).
    """
    if status:
        st = status.strip().lower().replace(" ", "").replace("_", "")
        if st == "available":
            return False
        return st in AUX_VEHICLE_STATES
    return bool(aux_w is not None and aux_w > FLOW_DEADBAND_W)



def _read_json_dict(path: Path) -> dict:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def load_addon_options(path: Path | None = None) -> dict:
    return _read_json_dict(path or ADDON_OPTIONS_FILE)


def load_ui_energy_options(path: Path | None = None) -> dict:
    return _read_json_dict(path or UI_OPTIONS_FILE)


def save_ui_energy_options(data: dict, path: Path | None = None) -> dict:
    dest = Path(path or UI_OPTIONS_FILE)
    dest.parent.mkdir(parents=True, exist_ok=True)
    cleaned = load_ui_energy_options(dest)
    if "battery_capacity_wh" in data:
        try:
            val = float(data["battery_capacity_wh"])
        except (TypeError, ValueError) as exc:
            raise ValueError("battery_capacity_wh must be a number") from exc
        if val < 0 or val > 200000:
            raise ValueError("battery_capacity_wh out of range")
        cleaned["battery_capacity_wh"] = int(val) if val == int(val) else val
    overrides = tariffs.sanitize_tariff_overrides(data)
    for key, val in overrides.items():
        if val is None:
            cleaned.pop(key, None)
        else:
            cleaned[key] = val
    dest.write_text(json.dumps(cleaned, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return cleaned


def tariff_stat_ids(energy_map: dict | None = None) -> dict:
    conf = ((energy_map or {}).get("tariff") or {})
    return {
        "imp": conf.get("stat_import") or DEFAULT_STAT_IDS["imp"],
        "exp": conf.get("stat_export") or DEFAULT_STAT_IDS["exp"],
        "pv": conf.get("stat_pv") or DEFAULT_STAT_IDS["pv"],
        "load": conf.get("stat_load") or DEFAULT_STAT_IDS["load"],
    }


def _hours_from_rows(rows: list) -> list[dict]:
    out = []
    for row in rows or []:
        if not row:
            continue
        epoch, imp, exp, pv, load = (list(row) + [0, 0, 0, 0, 0])[:5]
        st = datetime.fromtimestamp(int(epoch), tz=timezone.utc).astimezone(tariffs.TZ)
        out.append({"start": st, "imp": float(imp or 0), "exp": float(exp or 0), "pv": float(pv or 0), "load": float(load or 0)})
    return out


def _hours_to_rows(hours: list[dict]) -> list:
    rows = []
    for rec in hours or []:
        st = rec.get("start")
        if isinstance(st, datetime):
            epoch = int(st.timestamp())
        else:
            parsed = tariffs.parse_hour_start(rec)
            if parsed is None:
                continue
            epoch = int(parsed.timestamp())
        rows.append([epoch, float(rec.get("imp") or 0), float(rec.get("exp") or 0),
                     float(rec.get("pv") or 0), float(rec.get("load") or 0)])
    rows.sort(key=lambda r: r[0])
    return rows


def load_tariff_cache(path: Path | None = None) -> dict:
    data = _read_json_dict(path or TARIFF_CACHE_FILE)
    if data.get("version") != 1:
        return {"version": 1, "hours": []}
    return data


def save_tariff_cache(data: dict, path: Path | None = None) -> None:
    dest = Path(path or TARIFF_CACHE_FILE)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")


def merge_hour_rows(old: list, new: list) -> list:
    by = {int(r[0]): r for r in old or []}
    for r in new or []:
        by[int(r[0])] = r
    return [by[k] for k in sorted(by)]


def refresh_tariff_hours(
    query_statistics: Callable | None,
    energy_map: dict | None,
    *,
    now: datetime | None = None,
    cache_path: Path | None = None,
    force: bool = False,
) -> tuple[list[dict], dict]:
    """Carga horas desde la caché y, si hace falta, pide las estadísticas a HA (solo lectura)."""
    now = now or datetime.now(tariffs.TZ)
    if now.tzinfo is None:
        now = now.replace(tzinfo=tariffs.TZ)
    now = now.astimezone(tariffs.TZ)
    path = Path(cache_path or TARIFF_CACHE_FILE)
    meta = {"from_cache": True, "fetched": False, "error": None, "stale": False}
    with _TARIFF_CACHE_LOCK:
        cache = load_tariff_cache(path)
        rows = cache.get("hours") or []
        updated = cache.get("updated_at")
        fresh = False
        if updated and not force:
            try:
                ts = datetime.fromisoformat(str(updated).replace("Z", "+00:00"))
                if ts.tzinfo is None:
                    ts = ts.replace(tzinfo=timezone.utc)
                fresh = (now - ts.astimezone(tariffs.TZ)).total_seconds() < TARIFF_CACHE_TTL_SEC
            except ValueError:
                fresh = False
        if query_statistics and not fresh:
            ids = tariff_stat_ids(energy_map)
            # Desde el último punto (con 2 h de solape) o desde agosto 2025.
            if rows:
                start_epoch = int(rows[-1][0]) - 2 * 3600
                start = datetime.fromtimestamp(start_epoch, tz=timezone.utc)
            else:
                start = datetime(2025, 8, 1, tzinfo=tariffs.TZ)
            try:
                raw = query_statistics(list(ids.values()), start, now, "hour") or {}
                fresh_hours = tariffs.statistics_to_hours(raw, ids)
                rows = merge_hour_rows(rows, _hours_to_rows(fresh_hours))
                cache = {
                    "version": 1,
                    "updated_at": now.isoformat(),
                    "hours": rows,
                    "ids": ids,
                }
                save_tariff_cache(cache, path)
                meta["fetched"] = True
                meta["from_cache"] = bool(fresh_hours) or bool(rows)
            except Exception as exc:
                log.warning("Could not refresh tariff statistics: %s", exc)
                meta["error"] = str(exc)
                meta["stale"] = bool(rows)
        hours = _hours_from_rows(rows)
        if not rows:
            meta["from_cache"] = False
        return hours, meta


def _positive_capacity(value) -> float | None:
    """A configured Wh value. 0 means “automatic” (not a capacity)."""
    if value is None or value == "":
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n < 0:
        return None
    return n


def sensor_capacity_wh(states: dict, energy_map: dict | None = None) -> float | None:
    """Live capacity from HA, if the entity exists and is a sensible number."""
    m = energy_map or {}
    ents = (m.get("flow") or {}).get("entities") or {}
    states = states or {}

    def read(eid: str, scale: float) -> float | None:
        if not eid:
            return None
        raw = state_number(states.get(eid) if eid in states else None)
        if raw is None or raw <= 0:
            return None
        return raw * scale

    # Mapped entities first, then the known sensors in this installation.
    for key, scale in (("battery_capacity_sensor_wh", 1.0), ("battery_capacity_sensor_kwh", 1000.0)):
        got = read(ents.get(key) or "", scale)
        if got:
            return got
    wh = read(KNOWN_CAPACITY_WH, 1.0)
    if wh:
        # sensor.battery_capacity_wh is in Wh (8200). Reject tiny figures.
        return wh if wh >= 100 else wh * 1000.0
    kwh = read(KNOWN_CAPACITY_KWH, 1.0)
    if kwh:
        # sensor.inverter_battery_capacity is 8.2 kWh; a value already in Wh would be large.
        return kwh * 1000.0 if kwh < 200 else kwh
    return None


def resolve_battery_capacity(
    states: dict | None = None,
    energy_map: dict | None = None,
    *,
    ui_options: dict | None = None,
    addon_options: dict | None = None,
) -> tuple[float, str]:
    """Wh used for remaining energy and time-to-limit.

    Priority: value saved in Energía settings, then the add-on option
    (default 8200; 0 = automatic), then a live HA sensor, then the packaged
    map default, then 8200 Wh.
    """
    ui = ui_options if ui_options is not None else load_ui_energy_options()
    ui_val = _positive_capacity((ui or {}).get("battery_capacity_wh"))
    if ui_val is not None and ui_val > 0:
        return ui_val, "ui"
    addon = addon_options if addon_options is not None else load_addon_options()
    addon_val = _positive_capacity((addon or {}).get("battery_capacity_wh"))
    # An explicit 0 in Energía settings means “automatic” and skips the add-on value.
    if ui_val != 0.0 and addon_val is not None and addon_val > 0:
        return addon_val, "addon"
    # 0 (auto) or unset → sensor, then map, then default
    sens = sensor_capacity_wh(states or {}, energy_map)
    if sens:
        return sens, "sensor"
    try:
        mapped = float(((energy_map or {}).get("flow") or {}).get("battery_capacity_wh") or 0)
    except (TypeError, ValueError):
        mapped = 0.0
    if mapped > 0:
        return mapped, "map"
    return DEFAULT_BATTERY_CAPACITY_WH, "default"


def battery_eta_seconds(
    soc: float | None,
    power_w: float | None,
    direction: str,
    capacity_wh: float,
    soc_min: float | None,
    soc_max: float | None,
) -> float | None:
    """Seconds to the SoC target in the current direction, using |power_w|.

    Charge uses the mapped max SoC when present, otherwise 100 % (there is
    no max-SoC entity on this inverter; charging efficiency is not a SoC
    cap). Discharge uses the mapped min SoC when present.
    """
    if soc is None or power_w is None or not capacity_wh:
        return None
    if abs(power_w) < FLOW_DEADBAND_W:
        return None
    if direction == "charge":
        target = DEFAULT_CHARGE_SOC_MAX if soc_max is None else soc_max
        if soc >= target:
            return 0.0
        delta_pct = target - soc
    elif direction == "discharge":
        if soc_min is None:
            return None
        target = soc_min
        if soc <= target:
            return 0.0
        delta_pct = soc - target
    else:
        return None
    return (delta_pct / 100.0) * capacity_wh / abs(power_w) * 3600.0


def build_flow(states: dict, energy_map: dict | None = None) -> dict:
    """Live power-flow snapshot. Missing or unavailable inputs stay None."""
    m = energy_map or load_map()
    flow = m.get("flow") or {}
    ents = flow.get("entities") or {}
    capacity, capacity_source = resolve_battery_capacity(states, m)

    def st(key: str):
        eid = ents.get(key)
        if not eid:
            return None
        return states.get(eid)

    solar = power_watts(st("pv_power"))
    pvs = []
    for i in (1, 2, 3):
        pvs.append({
            "power_w": power_watts(st(f"pv{i}_power")),
            "voltage_v": state_number(st(f"pv{i}_voltage")),
            "current_a": state_number(st(f"pv{i}_current")),
        })
    battery_w = power_watts(st("battery_power"))
    battery_soc = state_number(st("battery_soc"))
    grid_w = power_watts(st("grid_power"), kw_if_small=True)
    inverter_w = power_watts(st("inverter_power"))
    aux_w = power_watts(st("aux_power"))
    load_kwh = energy_kwh(st("load_daily"))
    import_kwh = energy_kwh(st("grid_import_daily"))
    grid_connected = _bool_state(st("grid_connected"))
    directions = _directions(solar, battery_w, grid_w, inverter_w, aux_w, grid_connected)
    remaining = None if battery_soc is None else max(0.0, battery_soc) / 100.0 * capacity
    battery_soc_min = state_number(st("battery_soc_min"))
    battery_soc_max = state_number(st("battery_soc_max"))
    aux_status = _text_state(st("aux_status"))
    aux_vehicle = vehicle_connected(aux_status, aux_w)
    return {
        "solar_w": solar,
        "pv": pvs,
        "solar_daily_kwh": energy_kwh(st("pv_daily")),
        "battery_w": battery_w,
        "battery_soc": battery_soc,
        "battery_soc_min": battery_soc_min,
        "battery_soc_max": battery_soc_max,
        "battery_eta_seconds": battery_eta_seconds(
            battery_soc, battery_w, directions["battery"], capacity,
            battery_soc_min, battery_soc_max,
        ),
        "battery_state": _text_state(st("battery_state")),
        "battery_voltage_v": state_number(st("battery_voltage")),
        "battery_current_a": state_number(st("battery_current")),
        "battery_temp_c": state_number(st("battery_temp")),
        "battery_daily_charge_kwh": energy_kwh(st("battery_charge_daily")),
        "battery_daily_discharge_kwh": energy_kwh(st("battery_discharge_daily")),
        "battery_remaining_wh": remaining,
        "battery_capacity_wh": capacity,
        "battery_capacity_source": capacity_source,
        "grid_w": grid_w,
        "grid_connected": grid_connected,
        "grid_daily_import_kwh": import_kwh,
        "grid_daily_export_kwh": energy_kwh(st("grid_export_daily")),
        "inverter_w": inverter_w,
        "inverter_v": state_number(st("inverter_voltage")),
        "inverter_hz": state_number(st("inverter_frequency")),
        "inverter_temp_c": state_number(st("inverter_temp")),
        "inverter_dc_temp_c": state_number(st("inverter_dc_temp")),
        "inverter_state": _text_state(st("inverter_state")),
        "inverter_program": _text_state(st("inverter_program")),
        "inverter_pattern": _text_state(st("inverter_pattern")),
        "aux_w": aux_w,
        "aux_connected": _bool_state(st("aux_connected")),
        "aux_status": aux_status,
        "aux_vehicle_connected": aux_vehicle,
        "aux_daily_kwh": energy_kwh(st("aux_daily")),
        "house_w": house_watts(inverter_w, aux_w),
        "load_daily_kwh": load_kwh,
        "autarky_pct": autarky_percent(load_kwh, import_kwh),
        "directions": directions,
        "colours": dict(flow.get("colours") or {}),
    }


def _directions(solar, battery_w, grid_w, inverter_w, aux_w, grid_connected) -> dict:
    house = house_watts(inverter_w, aux_w)
    if grid_connected is False:
        grid_dir = "idle"
    elif grid_w is None:
        grid_dir = "idle"
    elif grid_w > FLOW_DEADBAND_W:
        grid_dir = "import"
    elif grid_w < -FLOW_DEADBAND_W:
        grid_dir = "export"
    else:
        grid_dir = "idle"
    if battery_w is None:
        battery_dir = "idle"
    elif battery_w > FLOW_DEADBAND_W:
        battery_dir = "discharge"
    elif battery_w < -FLOW_DEADBAND_W:
        battery_dir = "charge"
    else:
        battery_dir = "idle"
    return {
        "solar_to_inverter": bool(solar is not None and solar > FLOW_DEADBAND_W),
        "battery": battery_dir,
        "grid": grid_dir,
        "inverter_to_house": bool(house is not None and house > FLOW_DEADBAND_W),
        "inverter_to_aux": bool(aux_w is not None and aux_w > FLOW_DEADBAND_W),
    }


def create_blueprint(
    *,
    static_dir: Path,
    get_state: Callable[[str], dict | None],
    get_all_states: Callable[[], list],
    is_ws_connected: Callable[[], bool],
    invoke_service: Callable[[str, str, dict], tuple],
    map_path: Path = MAP_FILE,
    is_admin: Callable[[], bool] | None = None,
    query_statistics: Callable | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> Blueprint:
    bp = Blueprint("energy", __name__)

    def _map() -> dict:
        return load_map(map_path)

    def _states_index() -> dict:
        indexed = {}
        for item in get_all_states() or []:
            if isinstance(item, dict) and item.get("entity_id"):
                indexed[item["entity_id"]] = item
        return indexed

    @bp.route("/energia")
    def energia_page():
        return send_from_directory(str(static_dir), "index.html")

    @bp.route("/api/energy/map", methods=["GET"])
    def energy_map():
        return jsonify(_map())

    def _options_payload():
        m = _map()
        indexed = _states_index()
        for key in ("battery_capacity_sensor_wh", "battery_capacity_sensor_kwh"):
            eid = ((m.get("flow") or {}).get("entities") or {}).get(key)
            if eid and eid not in indexed:
                one = get_state(eid)
                if isinstance(one, dict) and one.get("entity_id"):
                    indexed[one["entity_id"]] = one
        for eid in (KNOWN_CAPACITY_WH, KNOWN_CAPACITY_KWH):
            if eid not in indexed:
                one = get_state(eid)
                if isinstance(one, dict) and one.get("entity_id"):
                    indexed[one["entity_id"]] = one
        ui = load_ui_energy_options()
        addon = load_addon_options()
        cap, source = resolve_battery_capacity(indexed, m, ui_options=ui, addon_options=addon)
        # Incluir también las entidades de la tarifa (precios, potencia, factor).
        for eid in ((m.get("tariff") or {}).values()):
            if isinstance(eid, str) and eid not in indexed:
                one = get_state(eid)
                if isinstance(one, dict) and one.get("entity_id"):
                    indexed[one["entity_id"]] = one
        resolved = tariffs.resolve_tariff(ui, indexed, m.get("tariff") or {})
        return {
            "battery_capacity_wh": cap,
            "battery_capacity_source": source,
            "ui_battery_capacity_wh": (ui or {}).get("battery_capacity_wh"),
            "addon_battery_capacity_wh": (addon or {}).get("battery_capacity_wh"),
            "sensor_battery_capacity_wh": sensor_capacity_wh(indexed, m),
            "default_battery_capacity_wh": DEFAULT_BATTERY_CAPACITY_WH,
            "tariff": resolved,
            "tariff_defaults": tariffs.default_tariff(),
            "ui_tariff": {k: ui.get(k) for k in (
                "tariff_price_valle", "tariff_price_llano", "tariff_price_punta",
                "tariff_compensation", "tariff_power_eur_per_day", "tariff_tax_factor",
                "tariff_holidays", "tariff_good_friday",
            ) if k in ui},
        }

    @bp.route("/api/energy/options", methods=["GET"])
    def energy_options():
        return jsonify(_options_payload())

    @bp.route("/api/energy/options", methods=["PUT"])
    def energy_options_put():
        if is_admin is not None and not is_admin():
            return jsonify({"ok": False, "error": "Solo administradores"}), 403
        body = request.get_json(silent=True) or {}
        try:
            save_ui_energy_options(body)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        return jsonify({"ok": True, **_options_payload()})

    @bp.route("/api/energy/tariffs", methods=["GET"])
    def energy_tariffs():
        m = _map()
        now = (now_fn() if now_fn else datetime.now(tariffs.TZ))
        if now.tzinfo is None:
            now = now.replace(tzinfo=tariffs.TZ)
        year = request.args.get("year", type=int) or now.year
        month = request.args.get("month", type=int) or now.month
        if year < 2000 or year > 2100 or month < 1 or month > 12:
            return jsonify({"ok": False, "error": "Mes no válido"}), 400
        hours, meta = refresh_tariff_hours(query_statistics, m, now=now)
        indexed = _states_index()
        for eid in ((m.get("tariff") or {}).values()):
            if isinstance(eid, str) and eid not in indexed:
                one = get_state(eid)
                if isinstance(one, dict) and one.get("entity_id"):
                    indexed[one["entity_id"]] = one
        resolved = tariffs.resolve_tariff(load_ui_energy_options(), indexed, m.get("tariff") or {})
        report = tariffs.summarize_month(hours, year, month, resolved, now=now)
        report["ok"] = True
        report["months"] = tariffs.available_months(hours, now=now)
        report["cache"] = meta
        return jsonify(report)

    @bp.route("/api/energy/state", methods=["GET"])
    def energy_state():
        wanted = set(mapped_entities(_map()))
        states = [s for s in (get_all_states() or []) if isinstance(s, dict) and s.get("entity_id") in wanted]
        have = {s["entity_id"] for s in states}
        for eid in wanted - have:
            one = get_state(eid)
            if isinstance(one, dict) and one.get("entity_id") == eid:
                states.append(one)
        return jsonify({"ha_ws": bool(is_ws_connected()), "states": states})

    @bp.route("/api/energy/flow", methods=["GET"])
    def energy_flow():
        m = _map()
        indexed = _states_index()
        for eid in flow_entity_ids(m):
            if eid not in indexed:
                one = get_state(eid)
                if isinstance(one, dict):
                    indexed[eid] = one
        return jsonify(build_flow(indexed, m))

    @bp.route("/api/energy/control", methods=["POST"])
    def energy_control():
        body = request.get_json(silent=True) or {}
        dry_run = bool(body.get("dry_run"))
        try:
            domain, service, service_data = validate_control(
                _map(), body, get_state(str(body.get("entity_id") or ""))
            )
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        payload = dict(service_data, entity_id=body["entity_id"])
        would_call = {"service": f"{domain}.{service}", "data": payload}
        if dry_run:
            log.info("energy control DRY-RUN %s", would_call)
            return jsonify({"ok": True, "dry_run": True, "would_call": would_call})
        status, result = invoke_service(domain, service, payload)
        if status != 200:
            err = result.get("error") if isinstance(result, dict) else "Could not call Home Assistant service"
            body_out = {"ok": False, "error": err}
            return jsonify(body_out), status
        log.info("energy control %s -> HTTP %s", would_call, status)
        return jsonify({"ok": True, "called": would_call})

    return bp
