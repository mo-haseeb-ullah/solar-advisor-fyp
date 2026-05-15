# ═══════════════════════════════════════════════════════════
# TESTS — NEPRA Bill Calculator
# Run: pytest tests/test_bill_calculator.py -v
# ═══════════════════════════════════════════════════════════
import pytest
from app.services.bill_calculator import calculate_bill


class TestSlabSelection:
    """Block tariff — all units billed at crossed slab rate."""

    def test_protected_consumer(self):
        result = calculate_bill(50)
        assert result.slab.slab_id == "protected"
        assert result.slab.rate_per_kwh == 3.95

    def test_slab_1(self):
        result = calculate_bill(100)
        assert result.slab.slab_id == "slab_1"
        assert result.slab.rate_per_kwh == 7.74

    def test_slab_2(self):
        result = calculate_bill(150)
        assert result.slab.slab_id == "slab_2"
        assert result.slab.rate_per_kwh == 10.06

    def test_slab_3(self):
        result = calculate_bill(250)
        assert result.slab.slab_id == "slab_3"
        assert result.slab.rate_per_kwh == 12.15

    def test_slab_4(self):
        result = calculate_bill(500)
        assert result.slab.slab_id == "slab_4"
        assert result.slab.rate_per_kwh == 17.59

    def test_slab_5(self):
        result = calculate_bill(800)
        assert result.slab.slab_id == "slab_5"
        assert result.slab.rate_per_kwh == 20.69


class TestBillComponents:
    """Verify individual charge line items."""

    def test_energy_charge_is_block(self):
        # 150 units at Slab-2 = 150 × 10.06 = 1509.0
        result = calculate_bill(150)
        assert result.energy_charge == pytest.approx(150 * 10.06, rel=1e-3)

    def test_gst_is_17_pct_of_subtotal(self):
        result = calculate_bill(300)
        expected_gst = (result.energy_charge + result.fuel_cost_adjustment) * 0.17
        assert result.gst == pytest.approx(expected_gst, rel=1e-3)

    def test_electricity_duty_on_energy_only(self):
        result = calculate_bill(200)
        assert result.electricity_duty == pytest.approx(result.energy_charge * 0.015, rel=1e-3)

    def test_meter_rent_is_flat_40(self):
        assert calculate_bill(100).meter_rent == 40.0
        assert calculate_bill(700).meter_rent == 40.0

    def test_tv_fee_included_by_default(self):
        with_tv    = calculate_bill(200, include_tv_fee=True)
        without_tv = calculate_bill(200, include_tv_fee=False)
        assert with_tv.tv_fee    == 35.0
        assert without_tv.tv_fee == 0.0
        assert with_tv.total_bill - without_tv.total_bill == pytest.approx(35.0, rel=1e-3)

    def test_total_equals_sum_of_parts(self):
        r = calculate_bill(400)
        expected = (r.energy_charge + r.fuel_cost_adjustment +
                    r.gst + r.electricity_duty + r.nj_surcharge +
                    r.meter_rent + r.tv_fee)
        assert r.total_bill == pytest.approx(expected, rel=1e-3)


class TestRealWorldBills:
    """Sanity check against real Pakistani bill estimates."""

    def test_typical_200_unit_bill(self):
        # 200 units, Slab-2 rate Rs 10.06
        # Energy: 200 × 10.06 = 2012
        # FCA: 200 × 3.23 = 646
        # Subtotal: 2658; GST 17% = 451.86
        # ED 1.5% of 2012 = 30.18; NJ 0.43% of 2012 = 8.65
        # Fixed: 40 + 35 = 75
        # Total ≈ 3223.69
        result = calculate_bill(200)
        assert 3000 <= result.total_bill <= 3500, f"Unexpected total: {result.total_bill}"

    def test_high_consumer_700_units(self):
        result = calculate_bill(700)
        # Should be in Slab-4 (Rs 17.59)
        assert result.slab.rate_per_kwh == 17.59
        assert result.total_bill > 15000

    def test_effective_rate_reasonable(self):
        # Effective rate (all-in) should be higher than slab rate due to taxes
        result = calculate_bill(300)
        assert result.effective_rate > result.slab.rate_per_kwh

    def test_formatted_output(self):
        result = calculate_bill(500)
        assert result.total_bill_formatted.startswith("Rs.")
        assert result.effective_rate_formatted.endswith("/kWh")
