# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — BRANDED SAVED REPORT PDF GENERATOR (UC-09)
# Pure-Python PDF 1.4 generator with zero external dependencies.
#
# Strict Historical Snapshot Guarantee:
#   - Renders ONLY the saved Report columns and report_json
#     snapshot persisted when the user saved the calculation.
#   - NEVER recomputes bills, tariffs, solar yield, or CapEx
#     using current rates or live APIs.
#   - Handles legacy / sparse records gracefully by labeling
#     missing breakdown sections as "Not recorded in saved
#     snapshot" instead of inventing values.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import textwrap
from decimal import Decimal, ROUND_HALF_UP
from datetime import datetime
from typing import Any

from app.models.report import Report


# ── Page geometry (A4 in points) ──────────────────────────────
PAGE_W = 595.28
PAGE_H = 841.89
MARGIN_L = 42.0
MARGIN_R = 42.0
MARGIN_T = 40.0
MARGIN_B = 46.0
CONTENT_W = PAGE_W - MARGIN_L - MARGIN_R  # 511.28 pt

# ── Brand palette (RGB 0..1) ──────────────────────────────────
NAVY_DARK   = (0.059, 0.090, 0.165)   # #0f172a
NAVY_MID    = (0.118, 0.161, 0.231)   # #1e293b
SLATE_TEXT  = (0.118, 0.161, 0.231)   # #1e293b
SLATE_MUTED = (0.392, 0.455, 0.545)   # #64748b
SOLAR_AMBER = (0.961, 0.620, 0.043)   # #f59e0b
SOLAR_LIGHT = (0.996, 0.953, 0.780)   # #fef3c7
SOLAR_BG    = (1.000, 0.984, 0.922)   # #fffbeb
BLUE_ACCENT = (0.145, 0.388, 0.922)   # #2563eb
BLUE_BG     = (0.937, 0.965, 1.000)   # #eff6ff
GREEN_DARK  = (0.086, 0.639, 0.290)   # #16a34a
CARD_BG     = (0.973, 0.980, 0.988)   # #f8fafc
ROW_ALT     = (0.961, 0.973, 0.988)   # #f5f8fc
BORDER_LT   = (0.886, 0.910, 0.941)   # #e2e8f0
WHITE       = (1.0, 1.0, 1.0)


# ── Text normalization & PDF string escaping ──────────────────
_UNICODE_REPLACEMENTS = {
    "\u2014": "-",   # em dash
    "\u2013": "-",   # en dash
    "\u2212": "-",   # minus sign
    "\u00b7": "|",   # middle dot
    "\u2022": "-",   # bullet
    "\u00d7": "x",   # multiplication sign
    "\u2082": "2",   # subscript 2 (CO2)
    "\u00b2": "2",   # superscript 2 (m2 / ft2)
    "\u2018": "'",   # left single quote
    "\u2019": "'",   # right single quote
    "\u201c": '"',   # left double quote
    "\u201d": '"',   # right double quote
    "\u2026": "...", # ellipsis
    "\u00a0": " ",   # nbsp
    "\u2264": "<=",
    "\u2265": ">=",
    "\u2248": "~",
    "\u00b1": "+/-",
}


def _clean_ascii(value: Any) -> str:
    """Normalize text to printable ASCII suitable for Type1 Helvetica."""
    if value is None:
        return ""
    s = str(value)
    for src, dst in _UNICODE_REPLACEMENTS.items():
        s = s.replace(src, dst)
    # Strip any remaining non-ASCII characters safely
    return "".join(ch if 32 <= ord(ch) <= 126 else " " for ch in s).strip()


def _pdf_escape(text: str) -> str:
    clean = _clean_ascii(text)
    return clean.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _approx_text_width(text: str, font_size: float, bold: bool = False) -> float:
    """Conservative width estimate for Helvetica in points."""
    factor = 0.56 if bold else 0.52
    return len(_clean_ascii(text)) * font_size * factor


def _wrap_lines(text: str, max_width_pt: float, font_size: float, bold: bool = False) -> list[str]:
    clean = _clean_ascii(text)
    if not clean:
        return [""]
    avg_char = font_size * (0.55 if bold else 0.51)
    max_chars = max(12, int(max_width_pt / max(avg_char, 1.0)))
    lines: list[str] = []
    for paragraph in clean.splitlines():
        wrapped = textwrap.wrap(
            paragraph,
            width=max_chars,
            break_long_words=True,
            break_on_hyphens=True,
        )
        lines.extend(wrapped or [""])
    return lines


def _fmt_pkr(val: Any, fallback: str = "Not recorded") -> str:
    if val is None or val == "":
        return fallback
    try:
        n = float(val)
    except (TypeError, ValueError):
        return fallback
    sign = "-" if n < 0 else ""
    # Match the whole-rupee display in Cost Estimate and saved reports.
    rupees = Decimal(str(abs(n))).to_integral_value(rounding=ROUND_HALF_UP)
    return f"{sign}Rs. {rupees:,f}"


def _fmt_num(val: Any, decimals: int = 1, suffix: str = "", fallback: str = "Not recorded") -> str:
    if val is None or val == "":
        return fallback
    try:
        n = float(val)
    except (TypeError, ValueError):
        return fallback
    rounded = Decimal(str(n)).quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)
    fmt = f"{rounded:,.{decimals}f}"
    return f"{fmt}{suffix}"


def _fmt_date(dt: Any) -> str:
    if isinstance(dt, datetime):
        return dt.strftime("%Y-%m-%d %H:%M UTC")
    if isinstance(dt, str) and dt.strip():
        return _clean_ascii(dt[:19].replace("T", " "))
    return "Date not recorded"


# ── Pure-Python PDF 1.4 Document Builder ──────────────────────
class _PdfBuilder:
    def __init__(self, report_id: int, report_title: str, saved_date: str):
        self.report_id = report_id
        self.report_title = _clean_ascii(report_title) or f"Report #{report_id}"
        self.saved_date = _clean_ascii(saved_date)
        self.pages: list[list[str]] = []
        self.cmds: list[str] = []
        self.y: float = PAGE_H - MARGIN_T
        self._start_page(first=True)

    def _start_page(self, first: bool = False) -> None:
        self.cmds = []
        self.pages.append(self.cmds)
        if first:
            self.y = PAGE_H - MARGIN_T
        else:
            # Slim continuation header on page 2+
            bar_h = 26.0
            top_y = PAGE_H - 28.0
            self.rect(MARGIN_L, top_y - bar_h, CONTENT_W, bar_h, fill=NAVY_DARK)
            self.rect(MARGIN_L, top_y - bar_h, 4.0, bar_h, fill=SOLAR_AMBER)
            self.text(MARGIN_L + 12, top_y - 16.5, "SOLAR ADVISOR", size=9.5, bold=True, color=SOLAR_AMBER)
            title_short = self.report_title[:56] + ("..." if len(self.report_title) > 56 else "")
            self.text(
                MARGIN_L + 102,
                top_y - 16.5,
                f"Saved Report #{self.report_id} | {title_short}",
                size=8.5,
                bold=False,
                color=WHITE,
            )
            self.y = top_y - bar_h - 16.0

    def ensure_space(self, needed_pt: float) -> None:
        if self.y - needed_pt < MARGIN_B:
            self._start_page(first=False)

    def rect(
        self,
        x: float,
        y: float,
        w: float,
        h: float,
        fill: tuple[float, float, float] | None = None,
        stroke: tuple[float, float, float] | None = None,
        line_width: float = 0.6,
    ) -> None:
        parts = ["q"]
        if fill is not None:
            parts.append(f"{fill[0]:.3f} {fill[1]:.3f} {fill[2]:.3f} rg")
        if stroke is not None:
            parts.append(f"{line_width:.2f} w")
            parts.append(f"{stroke[0]:.3f} {stroke[1]:.3f} {stroke[2]:.3f} RG")
        parts.append(f"{x:.2f} {y:.2f} {w:.2f} {h:.2f} re")
        if fill is not None and stroke is not None:
            parts.append("B")
        elif fill is not None:
            parts.append("f")
        elif stroke is not None:
            parts.append("S")
        parts.append("Q")
        self.cmds.append(" ".join(parts))

    def line(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        color: tuple[float, float, float] = BORDER_LT,
        line_width: float = 0.6,
    ) -> None:
        self.cmds.append(
            f"q {line_width:.2f} w {color[0]:.3f} {color[1]:.3f} {color[2]:.3f} RG "
            f"{x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S Q"
        )

    def text(
        self,
        x: float,
        y: float,
        s: str,
        size: float = 9.0,
        bold: bool = False,
        color: tuple[float, float, float] = SLATE_TEXT,
        align: str = "left",
        max_w: float | None = None,
    ) -> None:
        font_ref = "/F2" if bold else "/F1"
        escaped = _pdf_escape(s)
        draw_x = x
        if align == "right" and max_w is not None:
            w = _approx_text_width(s, size, bold)
            draw_x = x + max(0.0, max_w - w)
        elif align == "center" and max_w is not None:
            w = _approx_text_width(s, size, bold)
            draw_x = x + max(0.0, (max_w - w) / 2.0)
        self.cmds.append(
            f"BT {font_ref} {size:.1f} Tf "
            f"{color[0]:.3f} {color[1]:.3f} {color[2]:.3f} rg "
            f"1 0 0 1 {draw_x:.2f} {y:.2f} Tm ({escaped}) Tj ET"
        )

    def section_heading(self, title: str) -> None:
        self.ensure_space(28.0)
        self.y -= 6.0
        self.rect(MARGIN_L, self.y - 12.0, 3.5, 13.0, fill=SOLAR_AMBER)
        self.text(MARGIN_L + 9.0, self.y - 9.5, title, size=11.0, bold=True, color=NAVY_DARK)
        self.line(MARGIN_L, self.y - 16.0, MARGIN_L + CONTENT_W, self.y - 16.0, color=BORDER_LT, line_width=0.7)
        self.y -= 24.0

    def callout(
        self,
        title: str,
        body: str,
        bg: tuple[float, float, float] = SOLAR_BG,
        border: tuple[float, float, float] = SOLAR_AMBER,
        title_color: tuple[float, float, float] = NAVY_DARK,
    ) -> None:
        lines = _wrap_lines(body, CONTENT_W - 22.0, 8.2)
        box_h = 22.0 + len(lines) * 11.2
        self.ensure_space(box_h + 8.0)
        box_y = self.y - box_h
        self.rect(MARGIN_L, box_y, CONTENT_W, box_h, fill=bg, stroke=border, line_width=0.8)
        self.rect(MARGIN_L, box_y, 3.5, box_h, fill=border)
        self.text(MARGIN_L + 11.0, self.y - 13.0, title, size=8.8, bold=True, color=title_color)
        ty = self.y - 25.0
        for ln in lines:
            self.text(MARGIN_L + 11.0, ty, ln, size=8.2, bold=False, color=SLATE_TEXT)
            ty -= 11.2
        self.y = box_y - 10.0

    def kpi_grid(self, items: list[tuple[str, str, str]]) -> None:
        """Render 3-column KPI cards: [(label, value, sublabel), ...]."""
        cols = 3
        gap = 8.0
        card_w = (CONTENT_W - gap * (cols - 1)) / cols
        card_h = 48.0
        for row_start in range(0, len(items), cols):
            row_items = items[row_start : row_start + cols]
            self.ensure_space(card_h + 10.0)
            card_y = self.y - card_h
            for idx, (label, val, sub) in enumerate(row_items):
                cx = MARGIN_L + idx * (card_w + gap)
                self.rect(cx, card_y, card_w, card_h, fill=CARD_BG, stroke=BORDER_LT, line_width=0.6)
                self.text(cx + 9.0, card_y + card_h - 13.0, label.upper(), size=7.0, bold=True, color=SLATE_MUTED)
                self.text(cx + 9.0, card_y + card_h - 28.5, val[:24], size=11.5, bold=True, color=NAVY_DARK)
                if sub:
                    self.text(cx + 9.0, card_y + 7.5, sub[:30], size=7.2, bold=False, color=SLATE_MUTED)
            self.y = card_y - 8.0

    def key_value_rows(self, pairs: list[tuple[str, str]]) -> None:
        row_h = 15.5
        val_x = 178.0
        for idx, (k, v) in enumerate(pairs):
            val_lines = _wrap_lines(v, CONTENT_W - val_x - 4.0, 8.5)
            h = max(row_h, len(val_lines) * 11.5 + 4.0)
            self.ensure_space(h + 2.0)
            ry = self.y - h
            if idx % 2 == 1:
                self.rect(MARGIN_L, ry, CONTENT_W, h, fill=ROW_ALT)
            self.text(MARGIN_L + 6.0, self.y - 11.0, k, size=8.5, bold=True, color=SLATE_MUTED)
            vy = self.y - 11.0
            for ln in val_lines:
                self.text(MARGIN_L + val_x, vy, ln, size=8.5, bold=False, color=SLATE_TEXT)
                vy -= 11.5
            self.y = ry
        self.y -= 6.0

    def table(
        self,
        headers: list[str],
        rows: list[list[str]],
        col_widths: list[float],
        aligns: list[str],
        footer_row: list[str] | None = None,
        font_size: float = 7.8,
    ) -> None:
        header_h = 18.0
        row_h = 15.0

        def _draw_header() -> None:
            self.ensure_space(header_h + row_h + 6.0)
            hy = self.y - header_h
            self.rect(MARGIN_L, hy, CONTENT_W, header_h, fill=NAVY_MID)
            cx = MARGIN_L
            for h_txt, w, al in zip(headers, col_widths, aligns):
                self.text(cx + 4.0, hy + 5.5, h_txt, size=font_size, bold=True, color=WHITE, align=al, max_w=w - 8.0)
                cx += w
            self.y = hy

        _draw_header()

        for r_idx, row in enumerate(rows):
            if self.y - row_h < MARGIN_B:
                self._start_page(first=False)
                _draw_header()
            ry = self.y - row_h
            if r_idx % 2 == 1:
                self.rect(MARGIN_L, ry, CONTENT_W, row_h, fill=ROW_ALT)
            self.line(MARGIN_L, ry, MARGIN_L + CONTENT_W, ry, color=BORDER_LT, line_width=0.4)
            cx = MARGIN_L
            for cell, w, al in zip(row, col_widths, aligns):
                txt = _clean_ascii(cell)
                max_chars = max(4, int((w - 8.0) / (font_size * 0.52)))
                if len(txt) > max_chars:
                    txt = txt[: max(1, max_chars - 2)] + ".."
                self.text(cx + 4.0, ry + 4.5, txt, size=font_size, bold=False, color=SLATE_TEXT, align=al, max_w=w - 8.0)
                cx += w
            self.y = ry

        if footer_row is not None:
            if self.y - (row_h + 2.0) < MARGIN_B:
                self._start_page(first=False)
                _draw_header()
            fy = self.y - (row_h + 2.0)
            self.rect(MARGIN_L, fy, CONTENT_W, row_h + 2.0, fill=SOLAR_LIGHT, stroke=SOLAR_AMBER, line_width=0.6)
            cx = MARGIN_L
            for cell, w, al in zip(footer_row, col_widths, aligns):
                self.text(cx + 4.0, fy + 5.0, _clean_ascii(cell), size=font_size, bold=True, color=NAVY_DARK, align=al, max_w=w - 8.0)
                cx += w
            self.y = fy

        self.y -= 10.0

    def bullet_list(self, items: list[str], font_size: float = 8.0) -> None:
        for item in items:
            lines = _wrap_lines(item, CONTENT_W - 18.0, font_size)
            needed = len(lines) * 10.8 + 3.0
            self.ensure_space(needed)
            for idx, ln in enumerate(lines):
                prefix = "- " if idx == 0 else "  "
                self.text(MARGIN_L + 6.0, self.y - 9.0, prefix + ln, size=font_size, bold=False, color=SLATE_TEXT)
                self.y -= 10.8
            self.y -= 2.0
        self.y -= 4.0

    def build(self) -> bytes:
        """Assemble a standards-compliant PDF 1.4 binary with footers and xref."""
        total_pages = len(self.pages)
        for p_idx, page_cmds in enumerate(self.pages, start=1):
            # Add consistent footer to each page
            fy = 24.0
            page_cmds.append(
                f"q 0.50 w {BORDER_LT[0]:.3f} {BORDER_LT[1]:.3f} {BORDER_LT[2]:.3f} RG "
                f"{MARGIN_L:.2f} {fy + 11.0:.2f} m {MARGIN_L + CONTENT_W:.2f} {fy + 11.0:.2f} l S Q"
            )
            left_foot = _pdf_escape(
                f"Solar Advisor (Pakistan) | Preliminary Planning Snapshot | Report #{self.report_id} | Saved {self.saved_date}"
            )
            right_foot = _pdf_escape(f"Page {p_idx} of {total_pages}")
            page_cmds.append(
                f"BT /F1 7.2 Tf {SLATE_MUTED[0]:.3f} {SLATE_MUTED[1]:.3f} {SLATE_MUTED[2]:.3f} rg "
                f"1 0 0 1 {MARGIN_L:.2f} {fy:.2f} Tm ({left_foot}) Tj ET"
            )
            rw = _approx_text_width(f"Page {p_idx} of {total_pages}", 7.2, bold=False)
            page_cmds.append(
                f"BT /F1 7.2 Tf {SLATE_MUTED[0]:.3f} {SLATE_MUTED[1]:.3f} {SLATE_MUTED[2]:.3f} rg "
                f"1 0 0 1 {MARGIN_L + CONTENT_W - rw:.2f} {fy:.2f} Tm ({right_foot}) Tj ET"
            )

        # PDF object IDs:
        # 1: Catalog, 2: Pages, 3: Font Helvetica (/F1), 4: Font Helvetica-Bold (/F2)
        # Then per page i: (5 + 2*i) = Page obj, (6 + 2*i) = Content stream obj
        objects: list[bytes] = []

        page_obj_ids = [5 + 2 * i for i in range(total_pages)]
        kids_ref = " ".join(f"{pid} 0 R" for pid in page_obj_ids)

        objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
        objects.append(f"<< /Type /Pages /Kids [{kids_ref}] /Count {total_pages} >>".encode("ascii"))
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")

        for i, page_cmds in enumerate(self.pages):
            content_obj_id = 6 + 2 * i
            page_dict = (
                f"<< /Type /Page /Parent 2 0 R "
                f"/MediaBox [0 0 {PAGE_W:.2f} {PAGE_H:.2f}] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> "
                f"/Contents {content_obj_id} 0 R >>"
            ).encode("ascii")
            stream_bytes = ("\n".join(page_cmds) + "\n").encode("latin-1", errors="replace")
            content_dict = (
                f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
                + stream_bytes
                + b"endstream"
            )
            objects.append(page_dict)
            objects.append(content_dict)

        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = [0]  # object 0 is free
        for obj_num, body in enumerate(objects, start=1):
            offsets.append(len(out))
            out.extend(f"{obj_num} 0 obj\n".encode("ascii"))
            out.extend(body)
            out.extend(b"\nendobj\n")

        xref_pos = len(out)
        out.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("ascii"))

        out.extend(
            (
                f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
                f"startxref\n{xref_pos}\n%%EOF\n"
            ).encode("ascii")
        )
        return bytes(out)


def _is_rich_cost_snapshot(snap: dict[str, Any]) -> bool:
    return bool(
        isinstance(snap, dict)
        and (
            isinstance(snap.get("capex_items"), list)
            or isinstance(snap.get("monthly"), list)
            or isinstance(snap.get("tariff_context"), dict)
        )
    )


def generate_report_pdf(report: Report, owner_name: str | None = None) -> bytes:
    """
    Generate a branded, multi-page PDF 1.4 document strictly from a saved Report row.
    Preserves historical snapshot values and handles legacy sparse records without
    inventing missing fields or recalculating with current rates.
    """
    snap: dict[str, Any] = report.report_json if isinstance(report.report_json, dict) else {}
    saved_date = _fmt_date(report.created_at)
    rich = _is_rich_cost_snapshot(snap)

    pdf = _PdfBuilder(
        report_id=report.id,
        report_title=report.title or f"Solar Report #{report.id}",
        saved_date=saved_date,
    )

    # ── Page 1 Branded Header Banner ──────────────────────────
    banner_h = 68.0
    banner_y = pdf.y - banner_h
    pdf.rect(MARGIN_L, banner_y, CONTENT_W, banner_h, fill=NAVY_DARK)
    pdf.rect(MARGIN_L, banner_y, CONTENT_W, 4.0, fill=SOLAR_AMBER)

    pdf.text(MARGIN_L + 16.0, banner_y + 44.0, "SOLAR ADVISOR", size=17.0, bold=True, color=SOLAR_AMBER)
    pdf.text(
        MARGIN_L + 16.0,
        banner_y + 27.0,
        "Pakistan Solar Planning & Feasibility — Saved Snapshot Report",
        size=9.2,
        bold=False,
        color=WHITE,
    )
    meta_right_1 = f"Report ID: #{report.id}"
    meta_right_2 = f"Saved: {saved_date}"
    meta_right_3 = f"Prepared for: {_clean_ascii(owner_name) or 'Account Holder'}"
    pdf.text(MARGIN_L, banner_y + 48.0, meta_right_1, size=8.2, bold=True, color=SOLAR_AMBER, align="right", max_w=CONTENT_W - 14.0)
    pdf.text(MARGIN_L, banner_y + 35.0, meta_right_2, size=8.0, bold=False, color=WHITE, align="right", max_w=CONTENT_W - 14.0)
    pdf.text(MARGIN_L, banner_y + 22.0, meta_right_3, size=8.0, bold=False, color=(0.796, 0.835, 0.882), align="right", max_w=CONTENT_W - 14.0)

    pdf.y = banner_y - 14.0

    # ── Report Title & Subtitle ───────────────────────────────
    title_lines = _wrap_lines(report.title or f"Solar Report #{report.id}", CONTENT_W, 13.5, bold=True)
    for ln in title_lines:
        pdf.text(MARGIN_L, pdf.y - 11.0, ln, size=13.5, bold=True, color=NAVY_DARK)
        pdf.y -= 16.5

    subtitle_parts = [
        f"City: {_clean_ascii(report.city) or 'Not recorded'}",
        f"Panels: {_clean_ascii(report.panel_brand) or 'Not recorded'}",
        f"Inverter: {_clean_ascii(report.inverter_brand) or 'Not recorded'}",
    ]
    pdf.text(MARGIN_L, pdf.y - 4.0, "  |  ".join(subtitle_parts), size=8.5, bold=False, color=SLATE_MUTED)
    pdf.y -= 18.0

    # ── Historical Snapshot Preservation Notice ───────────────
    pdf.callout(
        "Historical Snapshot Notice",
        (
            f"This PDF was generated directly from saved report #{report.id} recorded on {saved_date}. "
            "All system sizes, electricity bill estimates, tariff schedules, and CapEx figures reflect the "
            "saved historical snapshot and have NOT been recalculated using current rates."
        ),
        bg=BLUE_BG,
        border=BLUE_ACCENT,
        title_color=NAVY_DARK,
    )

    # ── Executive Summary KPIs (from saved DB columns / snapshot) ─
    payback_label = snap.get("payback_label")
    if not payback_label:
        if report.payback_years is not None and report.payback_years > 0:
            payback_label = f"{report.payback_years:.1f} yrs"
        else:
            payback_label = "No payback / Not recorded"

    co2_sub = "Saved annual estimate"
    if isinstance(snap.get("co2_impact"), dict) and snap["co2_impact"].get("source_label"):
        co2_sub = str(snap["co2_impact"]["source_label"])[:30]

    pdf.kpi_grid([
        (
            "System Size",
            _fmt_num(report.system_kw, 2, " kWp"),
            f"Inverter est. {_fmt_num(snap.get('nominal_inverter_ac_kw'), 1, ' kW AC', fallback='Not recorded')}",
        ),
        (
            "Monthly Load",
            _fmt_num(report.monthly_kwh, 1, " kWh/mo"),
            f"City: {_clean_ascii(report.city) or 'Not recorded'}",
        ),
        (
            "Estimated CapEx",
            _fmt_pkr(report.system_cost),
            f"Mode: {_clean_ascii(snap.get('capex_mode', 'Not recorded'))}",
        ),
        (
            "Est. Monthly Saving",
            _fmt_pkr(report.monthly_saving),
            "Year-1 net monthly avg" if rich else "Saved summary figure",
        ),
        (
            "Simple Payback",
            _clean_ascii(payback_label),
            f"Breakeven: Yr {snap['cumulative_payback_year']}" if snap.get("cumulative_payback_year") else "Saved payback metric",
        ),
        (
            "Annual CO2 Avoided",
            _fmt_num(report.annual_co2_kg, 1, " kg/yr"),
            co2_sub,
        ),
    ])

    # ── Legacy / Sparse Snapshot Path ─────────────────────────
    if not rich:
        pdf.callout(
            "Legacy / Partial Snapshot Record",
            (
                "This report was saved with a sparse or legacy schema that does not include detailed "
                "itemized CapEx, 12-month energy/bill tables, or full tariff provenance metadata. "
                "Solar Advisor displays only the preserved historical fields below without inventing "
                "missing breakdowns or recomputing with today's rates."
            ),
            bg=SOLAR_BG,
            border=SOLAR_AMBER,
            title_color=NAVY_DARK,
        )

        pdf.section_heading("Preserved Record Summary")
        summary_pairs: list[tuple[str, str]] = [
            ("Report ID", f"#{report.id}"),
            ("Saved Timestamp", saved_date),
            ("City", _clean_ascii(report.city) or "Not recorded"),
            ("Installed Capacity", _fmt_num(report.system_kw, 2, " kWp")),
            ("Monthly Consumption", _fmt_num(report.monthly_kwh, 1, " kWh/month")),
            ("Total System Cost", _fmt_pkr(report.system_cost)),
            ("Estimated Monthly Saving", _fmt_pkr(report.monthly_saving)),
            ("Simple Payback", _clean_ascii(payback_label)),
            ("Annual CO2 Avoided", _fmt_num(report.annual_co2_kg, 1, " kg CO2/year")),
            ("Panel Brand / Tier", _clean_ascii(report.panel_brand) or "Not recorded in saved snapshot"),
            ("Inverter Brand / Tier", _clean_ascii(report.inverter_brand) or "Not recorded in saved snapshot"),
        ]

        # Include any extra scalar fields present in legacy report_json safely
        skip_keys = {
            "title", "city", "system_kw", "monthly_kwh", "system_cost",
            "monthly_saving", "payback_years", "annual_co2_kg",
            "panel_brand", "inverter_brand",
        }
        for k, v in snap.items():
            if k in skip_keys or isinstance(v, (dict, list)) or v is None or v == "":
                continue
            label = _clean_ascii(str(k).replace("_", " ").title())
            summary_pairs.append((f"Snapshot: {label}", _clean_ascii(v)))

        pdf.key_value_rows(summary_pairs)

        pdf.section_heading("Unavailable Historical Details")
        pdf.bullet_list([
            "Itemized CapEx breakdown: Not recorded in this saved snapshot.",
            "12-month generation, import/export, and bill projection: Not recorded in this saved snapshot.",
            "Tariff provenance, export regime, and lifecycle assumptions: Not recorded in this saved snapshot.",
        ])
        return pdf.build()

    # ── Rich Phase 2 Snapshot Sections ────────────────────────
    # 1. System Sizing, Roof & Annual Energy Balance
    pdf.section_heading("1. System Sizing, Roof Constraint & Annual Energy Balance")
    roof_status = (
        f"Roof-constrained ({snap.get('feasible_panels', '?')} fit of {snap.get('required_panels', '?')} required panels)"
        if snap.get("is_roof_constrained")
        else f"{snap.get('feasible_panels', 'Not recorded')} panels ({_fmt_num(snap.get('panel_watt'), 0, ' W', fallback='Not recorded')})"
    )
    pdf.key_value_rows([
        *([("Household goal", "Off-grid requested; estimate assumes a grid connection" if snap["planning_goal"] == "off-grid" else _clean_ascii(snap["planning_goal"]))] if snap.get("planning_goal") else []),
        ("Panel Configuration", roof_status),
        *([("Selected panel", _clean_ascii(snap["market_panel_name"]))] if snap.get("market_panel_name") else []),
        ("Installed DC / Nominal AC", f"{_fmt_num(snap.get('installed_dc_kwp'), 3, ' kWp DC')} / {_fmt_num(snap.get('nominal_inverter_ac_kw'), 1, ' kW AC')}"),
        ("Equipment Tiers", f"Panels: {_clean_ascii(snap.get('panel_tier_label') or report.panel_brand or 'Not recorded')} | Inverter: {_clean_ascii(snap.get('inverter_tier_label') or report.inverter_brand or 'Not recorded')}"),
        ("Annual Load / Solar Yield", f"Load: {_fmt_num(snap.get('annual_consumption_kwh'), 1, ' kWh/yr')} | Solar Gen: {_fmt_num(snap.get('annual_generation_kwh'), 1, ' kWh/yr')}"),
        ("Self-Use / Import / Export", f"Self-Use: {_fmt_num(snap.get('annual_self_use_kwh'), 1, ' kWh')} | Import: {_fmt_num(snap.get('annual_import_kwh'), 1, ' kWh')} | Export: {_fmt_num(snap.get('annual_export_kwh'), 1, ' kWh')}"),
        ("Export Rate Regime", f"{_clean_ascii(snap.get('export_regime', 'Not recorded'))} ({_fmt_num(snap.get('export_rate_pkr_per_kwh'), 2, ' PKR/kWh')})"),
        ("Price Benchmark Date", _clean_ascii(snap.get("price_benchmark_date") or "Not recorded")),
    ])

    # 2. Itemized CapEx Breakdown
    finance = snap.get("market_financing")
    if isinstance(finance, dict) and finance.get("summary"):
        pdf.key_value_rows([
            ("Financing illustration", _clean_ascii(finance.get("product") or "Saved product")),
            ("Scenario terms", f"{finance.get('rate')}% for {finance.get('months')} months"),
            ("Payment comparison", _clean_ascii(finance["summary"])),
        ])
    capex_items = snap.get("capex_items") if isinstance(snap.get("capex_items"), list) else []
    pdf.section_heading("2. CapEx Breakdown (Saved Snapshot)")
    if capex_items:
        capex_rows = [
            [
                str(it.get("label", "")),
                str(it.get("quantity_label", "")),
                str(it.get("unit_price_label", "")),
                _fmt_pkr(it.get("amount_pkr")),
            ]
            for it in capex_items
            if isinstance(it, dict)
        ]
        pdf.table(
            headers=["Component", "Quantity", "Unit Price", "Amount (PKR)"],
            rows=capex_rows,
            col_widths=[205.28, 92.0, 114.0, 100.0],
            aligns=["left", "left", "left", "right"],
            footer_row=[
                "Total Estimated CapEx",
                f"{snap.get('feasible_panels', '-')} panels",
                str(snap.get("capex_mode", "")),
                _fmt_pkr(snap.get("total_capex_pkr", report.system_cost)),
            ],
        )
    else:
        pdf.bullet_list(["Itemized CapEx rows were not recorded in this saved snapshot."])

    # 3. Financial Summary, Payback & Lifecycle Net Benefit
    pdf.section_heading("3. Financial Summary, Payback & Lifecycle Net Benefit")
    fin_pairs: list[tuple[str, str]] = [
        ("Year-1 Grid Bill (Before -> After)", f"{_fmt_pkr(snap.get('annual_bill_before_pkr'))} -> {_fmt_pkr(snap.get('annual_bill_after_pkr'))}"),
        ("Year-1 Avoided Bill + Export Credit", f"Avoided: {_fmt_pkr(snap.get('annual_avoided_bill_pkr'))} | Export Credit: {_fmt_pkr(snap.get('annual_export_credit_pkr'))}"),
        ("Annual O&M / Year-1 Net Savings", f"O&M: {_fmt_pkr(snap.get('annual_om_pkr'))} | Net Yr 1: {_fmt_pkr(snap.get('annual_net_savings_year1_pkr'))}"),
        ("Simple Payback / Breakeven", f"{_clean_ascii(payback_label)} | Cumulative: {'Year ' + str(snap['cumulative_payback_year']) if snap.get('cumulative_payback_year') else 'Not reached'}"),
        ("10-Yr & Lifecycle Net Savings", f"10-Yr: {_fmt_pkr(snap.get('net_savings_10yr_pkr'))} | {snap.get('analysis_years', 25)}-Yr: {_fmt_pkr(snap.get('net_savings_lifecycle_pkr'))}"),
        ("Degradation & Inverter Replacement", f"{_fmt_num(snap.get('degradation_rate_pct_per_year'), 2, '%/yr')} | Repl. Yr {snap.get('inverter_replacement_year', 'N/A')} ({_fmt_pkr(snap.get('inverter_replacement_cost_pkr'))})"),
    ]
    for example in snap.get("daytime_examples") or []:
        if isinstance(example, dict) and example.get("self_use_fraction") in (0.3, 0.7):
            share = round(100 * example["self_use_fraction"])
            fin_pairs.append((
                f"{share}% daytime solar use",
                f"{_fmt_pkr(example.get('monthly_savings_pkr'))}/mo | Payback: {_clean_ascii(example.get('payback', ''))}",
            ))
    emi = snap.get("emi_summary")
    if not (isinstance(finance, dict) and finance.get("summary")) and isinstance(emi, dict) and emi.get("monthly_emi_pkr") is not None:
        fin_pairs.append((
            "Financing / EMI Scenario",
            f"{_fmt_pkr(emi.get('monthly_emi_pkr'))}/mo ({emi.get('down_payment_pct', '-')}% down, {emi.get('annual_rate_pct', '-')}% p.a., {emi.get('tenure_months', '-')} mo)",
        ))
    pdf.key_value_rows(fin_pairs)

    # 4. 12-Month Energy & Bill Projection
    monthly = snap.get("monthly") if isinstance(snap.get("monthly"), list) else []
    if monthly:
        pdf.section_heading("4. 12-Month Energy & Utility Bill Projection")
        m_rows: list[list[str]] = []
        for m in monthly:
            if not isinstance(m, dict):
                continue
            m_rows.append([
                str(m.get("month", "")),
                _fmt_num(m.get("consumption_kwh"), 0, fallback="-"),
                _fmt_num(m.get("generation_kwh"), 0, fallback="-"),
                _fmt_num(m.get("self_use_kwh"), 0, fallback="-"),
                _fmt_num(m.get("import_kwh"), 0, fallback="-"),
                _fmt_num(m.get("export_kwh"), 0, fallback="-"),
                _fmt_num(m.get("bill_before_pkr"), 0, fallback="-"),
                _fmt_num(m.get("bill_after_pkr"), 0, fallback="-"),
                _fmt_num(m.get("total_utility_savings_pkr"), 0, fallback="-"),
            ])
        pdf.table(
            headers=["Mo", "Load", "Solar", "Self", "Import", "Export", "Before", "After", "Savings"],
            rows=m_rows,
            col_widths=[36.0, 52.0, 52.0, 50.0, 52.0, 52.0, 72.0, 72.0, 73.28],
            aligns=["left", "right", "right", "right", "right", "right", "right", "right", "right"],
            footer_row=[
                "Year",
                _fmt_num(snap.get("annual_consumption_kwh"), 0, fallback="-"),
                _fmt_num(snap.get("annual_generation_kwh"), 0, fallback="-"),
                _fmt_num(snap.get("annual_self_use_kwh"), 0, fallback="-"),
                _fmt_num(snap.get("annual_import_kwh"), 0, fallback="-"),
                _fmt_num(snap.get("annual_export_kwh"), 0, fallback="-"),
                _fmt_num(snap.get("annual_bill_before_pkr"), 0, fallback="-"),
                _fmt_num(snap.get("annual_bill_after_pkr"), 0, fallback="-"),
                _fmt_num(snap.get("annual_gross_savings_pkr"), 0, fallback="-"),
            ],
            font_size=7.3,
        )

    # 5. Tariff Provenance, Assumptions & Disclaimers
    pdf.section_heading("5. Tariff Provenance, Assumptions & Scope Limitations")
    tc = snap.get("tariff_context")
    if isinstance(tc, dict):
        sources = tc.get("official_source_dates")
        src_str = " | ".join(_clean_ascii(s) for s in sources) if isinstance(sources, list) and sources else "Not recorded"
        pdf.key_value_rows([
            ("Utility & Tariff Class", f"{_clean_ascii(tc.get('provider_name') or tc.get('provider') or 'Not recorded')} - {_clean_ascii(tc.get('tariff_category') or 'Not recorded')}"),
            ("Billing Month & Effective", f"{_clean_ascii(tc.get('billing_month') or 'Not recorded')} ({_clean_ascii(tc.get('effective_dates') or 'Not recorded')})"),
            ("Official Source Dates", src_str),
            ("Annual Projection Basis", _clean_ascii(tc.get("annual_projection_note") or "Not recorded")),
        ])
    else:
        pdf.bullet_list(["Tariff provenance metadata was not recorded in this saved snapshot."])

    notes: list[str] = []
    if isinstance(snap.get("assumptions"), list):
        notes.extend(str(a) for a in snap["assumptions"] if a)
    if isinstance(snap.get("disclaimers"), list):
        notes.extend(str(d) for d in snap["disclaimers"] if d)
    if notes:
        pdf.bullet_list(notes, font_size=7.8)
    else:
        pdf.bullet_list(["No additional assumption or disclaimer notes were recorded in this snapshot."], font_size=7.8)

    return pdf.build()
