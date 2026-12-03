"""Calendario 2.0TD, impuestos, compensación sin tope, proyección y umbrales."""

from datetime import datetime, date

import pytest

import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "hadomotics"))

import tariffs as T  # noqa: E402


def dt(y, m, d, h, minute=0):
    return datetime(y, m, d, h, minute, tzinfo=T.TZ)


def test_easter_and_good_friday():
    assert T.easter_sunday(2025) == date(2025, 4, 20)
    assert T.good_friday(2025) == date(2025, 4, 18)
    assert T.easter_sunday(2026) == date(2026, 4, 5)
    assert T.good_friday(2026) == date(2026, 4, 3)
    assert T.easter_sunday(2027) == date(2027, 3, 28)
    assert T.good_friday(2027) == date(2027, 3, 26)


def test_band_weekdays_weekend_and_national_holidays():
    # Lunes 1 dic 2026 es laborable.
    assert dt(2026, 12, 1, 0).weekday() == 1  # sanity: actually check
    # Use a known Monday: 2026-01-05 is Monday
    monday = date(2026, 1, 5)
    assert monday.weekday() == 0
    assert T.band_for(dt(2026, 1, 5, 3)) == "valle"    # 00–08
    assert T.band_for(dt(2026, 1, 5, 8)) == "llano"    # 08–10
    assert T.band_for(dt(2026, 1, 5, 9)) == "llano"
    assert T.band_for(dt(2026, 1, 5, 10)) == "punta"   # 10–14
    assert T.band_for(dt(2026, 1, 5, 13)) == "punta"
    assert T.band_for(dt(2026, 1, 5, 14)) == "llano"   # 14–18
    assert T.band_for(dt(2026, 1, 5, 17)) == "llano"
    assert T.band_for(dt(2026, 1, 5, 18)) == "punta"   # 18–22
    assert T.band_for(dt(2026, 1, 5, 21)) == "punta"
    assert T.band_for(dt(2026, 1, 5, 22)) == "llano"   # 22–24
    assert T.band_for(dt(2026, 1, 5, 23)) == "llano"

    # Fin de semana: todo valle
    assert date(2026, 1, 10).weekday() == 5  # sábado
    assert T.band_for(dt(2026, 1, 10, 12)) == "valle"
    assert T.band_for(dt(2026, 1, 11, 19)) == "valle"  # domingo

    # Festivos nacionales: valle las 24 h
    assert T.band_for(dt(2026, 1, 1, 15)) == "valle"    # Año Nuevo (jueves)
    assert T.band_for(dt(2026, 1, 6, 11)) == "valle"    # Reyes
    assert T.band_for(dt(2026, 12, 6, 12)) == "valle"   # Constitución (domingo, anyway)
    assert T.band_for(dt(2025, 12, 8, 18)) == "valle"   # Inmaculada (lunes)
    assert T.band_for(dt(2026, 4, 3, 16)) == "valle"    # Viernes Santo 2026
    assert T.band_for(dt(2025, 4, 18, 10)) == "valle"   # Viernes Santo 2025

    # 2 de mayo 2026 es sábado (ya valle). 2 de mayo 2025 es viernes y NO es festivo nacional.
    assert date(2025, 5, 2).weekday() == 4
    assert T.band_for(dt(2025, 5, 2, 11)) == "punta"
    # Jueves Santo 2026 (2 de abril) no es festivo nacional
    assert date(2026, 4, 2).weekday() == 3
    assert T.band_for(dt(2026, 4, 2, 11)) == "punta"


def test_good_friday_can_be_disabled():
    # Viernes Santo 2026 sin la opción: se tarifa como laborable (punta a las 11).
    assert T.band_for(dt(2026, 4, 3, 11), include_good_friday=False) == "punta"


def test_compensation_has_no_cap():
    # 10 kWh importados en valle, 100 kWh exportados.
    hours = [{"start": dt(2026, 11, 2, h), "imp": 10 if h == 3 else 0, "exp": 100 if h == 3 else 0,
              "pv": 100 if h == 3 else 0, "load": 10 if h == 3 else 0} for h in range(24)]
    # Use a Monday in November 2026: 2 Nov 2026 is Monday? check
    # We'll just set one hour.
    rec = {"start": dt(2026, 11, 2, 3), "imp": 10, "exp": 100, "pv": 120, "load": 15}
    # 2 Nov 2026 weekday
    assert dt(2026, 11, 2, 3).weekday() == 0
    report = T.summarize_month([rec], 2026, 11, now=dt(2026, 12, 1, 12))
    assert report["bands"]["valle"]["kwh_import"] == pytest.approx(10)
    assert report["kwh"]["export"] == pytest.approx(100)
    # compensación 100 * 0.076312 = 7.6312, import 10 * 0.093991 = 0.93991
    assert report["eur"]["compensation"] == pytest.approx(7.63, abs=0.015)
    assert report["eur"]["import"] == pytest.approx(0.94, abs=0.015)
    # Sin tope: energía neta negativa
    assert report["eur"]["energy"] < 0
    assert report["eur"]["energy"] == pytest.approx(0.94 - 7.63, abs=0.03)


def test_tax_factor_applied_to_energy_plus_power():
    rec = {"start": dt(2026, 11, 2, 3), "imp": 10, "exp": 0, "pv": 0, "load": 10}
    tariff = {**T.default_tariff(), "tax_factor": 1.2718, "power_eur_per_day": 1.0}
    report = T.summarize_month([rec], 2026, 11, tariff, now=dt(2026, 12, 1, 12))
    # 30 days in November, full month, power = 30 €
    energy = 10 * 0.093991
    pretax = energy + 30.0
    assert report["eur"]["power"] == pytest.approx(30.0)
    assert report["eur"]["pretax"] == pytest.approx(pretax, abs=0.015)
    assert report["eur"]["total"] == pytest.approx(pretax * 1.2718, abs=0.02)
    assert report["eur"]["tax"] == pytest.approx(pretax * 0.2718, abs=0.02)
    assert "IVA" in report["note"] and "impuesto eléctrico" in report["note"]


def test_projection_uses_current_month_pace():
    # 48 h transcurridas, 2 kWh valle importados, 0 export. Mes de 30 días (nov).
    # Usamos now = 3 nov 2026 00:00 → 48 h desde el 1 nov 00:00.
    hours = [
        {"start": dt(2026, 11, 1, 3), "imp": 1, "exp": 0, "pv": 0, "load": 1},
        {"start": dt(2026, 11, 2, 3), "imp": 1, "exp": 0, "pv": 0, "load": 1},
    ]
    tariff = {**T.default_tariff(), "power_eur_per_day": 1.0, "tax_factor": 1.0}
    now = dt(2026, 11, 3, 0)
    report = T.summarize_month(hours, 2026, 11, tariff, now=now)
    assert report["current"] is True
    # energía = 2 * 0.093991, ritmo * (720/48) = ×15
    energy = 2 * 0.093991
    assert report["eur"]["projected_energy"] == pytest.approx(energy * 15, abs=0.02)
    assert report["eur"]["projected_power"] == pytest.approx(30.0)
    assert report["eur"]["power"] == pytest.approx(3.0)  # días 1, 2 y 3? now is Nov 3 00:00 → day=3
    # now.day == 3, power accrued for 3 days
    assert report["eur"]["projected"] == pytest.approx(energy * 15 + 30.0, abs=0.03)
    # Un mes cerrado no lleva proyección
    closed = T.summarize_month(hours, 2026, 11, tariff, now=dt(2026, 12, 1, 12))
    assert closed["current"] is False
    assert closed["eur"]["projected"] is None


def test_level_thresholds():
    assert T.level_for(0) == ("muy_mal", "Muy mal uso")
    assert T.level_for(39.9)[0] == "muy_mal"
    assert T.level_for(40)[0] == "mejorable"
    assert T.level_for(54.9)[0] == "mejorable"
    assert T.level_for(55)[0] == "aceptable"
    assert T.level_for(64.9)[0] == "aceptable"
    assert T.level_for(65)[0] == "bueno"
    assert T.level_for(74.9)[0] == "bueno"
    assert T.level_for(75)[0] == "optimo"
    assert T.level_for(100)[0] == "optimo"


def test_score_weights_and_june_2026_is_unreliable():
    # Autarquía 100 %, valle 100 %, auto-FV 100 %, sin turno perdido → 100.
    rec = {"start": dt(2026, 9, 7, 12), "imp": 0, "exp": 0, "pv": 10, "load": 10}
    # 7 sep 2026 is Monday, 12h is punta but imp=0
    report = T.summarize_month([rec], 2026, 9, now=dt(2026, 12, 1, 12))
    assert report["score"]["value"] == pytest.approx(100.0)
    assert report["score"]["level"] == "optimo"

    june = T.summarize_month(
        [{"start": dt(2026, 6, 1, 12), "imp": 1, "exp": 0, "pv": 0, "load": -100}],
        2026, 6, now=dt(2026, 12, 1, 12),
    )
    assert june["unreliable"] is True
    assert june["unreliable_reason"]


def test_resolve_tariff_prefers_ui_then_ha_then_defaults():
    states = {
        "input_number.precio_kwh_valle": {"state": "0.1"},
        "input_number.factor_impuestos_energia": {"state": "1"},
        "sensor.coste_potencia_diario": {"state": "1.349962"},
    }
    t = T.resolve_tariff({}, states, {})
    assert t["price_valle"] == pytest.approx(0.1)
    assert t["sources"]["price_valle"] == "ha"
    # Factor 1 de HA se ignora; se queda el 1,2718 de la factura.
    assert t["tax_factor"] == pytest.approx(1.2718)
    assert t["sources"]["tax_factor"] == "default"
    assert t["power_eur_per_day"] == pytest.approx(1.349962)
    assert t["sources"]["power_eur_per_day"] == "ha"

    t2 = T.resolve_tariff({"tariff_tax_factor": 1.1, "tariff_price_valle": 0.2}, states, {})
    assert t2["tax_factor"] == pytest.approx(1.1)
    assert t2["sources"]["tax_factor"] == "ui"
    assert t2["price_valle"] == pytest.approx(0.2)

    # Si HA trae un factor distinto de 1, sí se usa (salvo override de UI).
    states["input_number.factor_impuestos_energia"] = {"state": "1.21"}
    t3 = T.resolve_tariff({}, states, {})
    assert t3["tax_factor"] == pytest.approx(1.21)
    assert t3["sources"]["tax_factor"] == "ha"


def test_point_change_prefers_change_then_sum_diff():
    assert T.point_change({"change": 1.5, "sum": 10}) == pytest.approx(1.5)
    assert T.point_change({"sum": 12}, {"sum": 10}) == pytest.approx(2)
    pts = {
        "sensor.inverter_total_energy_import": [
            {"start": int(dt(2026, 11, 2, 3).timestamp() * 1000), "change": 2.0},
            {"start": int(dt(2026, 11, 2, 4).timestamp() * 1000), "change": 0.5},
        ],
        "sensor.inverter_total_energy_export": [],
        "sensor.inverter_total_production": [],
        "sensor.inverter_total_load_consumption": [
            {"start": int(dt(2026, 11, 2, 3).timestamp() * 1000), "change": 2.2},
        ],
    }
    ids = {
        "imp": "sensor.inverter_total_energy_import",
        "exp": "sensor.inverter_total_energy_export",
        "pv": "sensor.inverter_total_production",
        "load": "sensor.inverter_total_load_consumption",
    }
    hours = T.statistics_to_hours(pts, ids)
    assert len(hours) == 2
    assert hours[0]["imp"] == pytest.approx(2.0)
    assert hours[0]["load"] == pytest.approx(2.2)
