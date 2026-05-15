# ═══════════════════════════════════════════════════════════
# TESTS — Solar Calculator
# Run: pytest tests/test_solar_calculator.py -v
# ═══════════════════════════════════════════════════════════
import pytest
from app.services.solar_calculator import calculate_solar, appliances_to_kwh, get_city_psh
from app.services.co2_calculator import calculate_co2
from app.services.netmeter_service import calculate_netmeter
from app.schemas.calculator import ApplianceItem, NetMeterInput


class TestCityPSH:
    def test_karachi_has_highest_psh(self):
        assert get_city_psh("Karachi") == 5.8

    def test_islamabad_psh(self):
        assert get_city_psh("Islamabad") == 4.4

    def test_unknown_city_defaults_to_5(self):
        assert get_city_psh("UnknownCity") == 5.0


class TestApplianceConversion:
    def test_single_fan(self):
        fan = ApplianceItem(name="Fan", category="cooling", qty=1, watt=75, hours_day=8, days_week=7)
        daily, monthly = appliances_to_kwh([fan])
        assert daily   == pytest.approx(0.6, rel=1e-3)    # 75W × 8h / 1000
        assert monthly == pytest.approx(18.0, rel=1e-3)   # 0.6 × 7/7 × 30

    def test_ac_partial_week(self):
        ac = ApplianceItem(name="AC", category="cooling", qty=1, watt=1750, hours_day=8, days_week=5)
        daily, monthly = appliances_to_kwh([ac])
        # daily uses full hours (not weighted by days)
        assert daily == pytest.approx(14.0, rel=1e-3)     # 1750 × 8 / 1000
        # monthly weighted: 14 × (5/7) × 30
        assert monthly == pytest.approx(300.0, rel=0.02)


class TestSolarSizing:
    def test_karachi_5kw_system(self):
        result = calculate_solar(city="Karachi", appliances=[], manual_monthly_kwh=500)
        assert result.city == "Karachi"
        assert result.psh  == 5.8
        assert result.system_kw > 0
        assert result.panel_count > 0
        assert result.system_cost > 0

    def test_system_kw_is_half_step(self):
        # system_kw should always be a multiple of 0.5
        result = calculate_solar("Lahore", [], manual_monthly_kwh=660)
        assert (result.system_kw * 2) % 1 == 0.0

    def test_payback_within_range(self):
        # Pakistani solar payback should be 4-10 years
        result = calculate_solar("Multan", [], manual_monthly_kwh=500)
        assert 3 <= result.payback_years <= 12, f"Payback {result.payback_years} out of range"

    def test_coverage_pct_capped_at_100(self):
        # Oversized system should cap at 100%
        result = calculate_solar("Karachi", [], manual_monthly_kwh=200)
        assert result.coverage_pct <= 100.0

    def test_bill_after_less_than_before(self):
        result = calculate_solar("Lahore", [], manual_monthly_kwh=600)
        assert result.monthly_bill_after < result.monthly_bill_before


class TestCO2Calculator:
    def test_500_kwh_monthly(self):
        result = calculate_co2(500)
        assert result.annual_kwh        == 6000.0
        assert result.kg_co2_per_year   == pytest.approx(6000 * 0.46, rel=1e-3)
        assert result.trees_equivalent  == int((6000 * 0.46) / 21.77)
        assert result.cars_off_road     == pytest.approx((6000 * 0.46) / 4600, rel=1e-3)

    def test_output_labels_not_empty(self):
        result = calculate_co2(300)
        assert len(result.kg_formatted) > 0
        assert "trees" in result.trees_label.lower()
        assert "cars"  in result.cars_label.lower()


class TestNetMetering:
    def test_12_months_returned(self):
        inp = NetMeterInput(system_kw=5, city="Karachi", monthly_kwh=500)
        result = calculate_netmeter(inp)
        assert len(result.monthly) == 12

    def test_surplus_months_have_income(self):
        inp = NetMeterInput(system_kw=8, city="Quetta", monthly_kwh=400)
        result = calculate_netmeter(inp)
        for row in result.monthly:
            if row.is_surplus:
                assert row.income_rs > 0
                assert row.exported  > 0

    def test_annual_totals_match_monthly_sum(self):
        inp = NetMeterInput(system_kw=5, city="Lahore", monthly_kwh=600)
        result = calculate_netmeter(inp)
        total_export = sum(r.exported  for r in result.monthly)
        total_income = sum(r.income_rs for r in result.monthly)
        assert result.annual_export_kwh == pytest.approx(total_export, rel=1e-3)
        assert result.annual_income_rs  == pytest.approx(total_income, rel=1e-3)

    def test_payback_reasonable(self):
        inp = NetMeterInput(system_kw=5, city="Karachi", monthly_kwh=500)
        result = calculate_netmeter(inp)
        assert 3 <= result.simple_payback_years <= 15
