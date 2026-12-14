/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — ENVIRONMENTAL IMPACT SHARE IMAGE (UC-06 / FR_08)
   Generates a share-ready PNG in the browser using the standard
   HTML5 Canvas 2D API from the displayed authoritative backend
   CO2 calculation response.

   Privacy & Scope Guarantees:
     - Runs 100% locally in the browser (zero upload, zero remote
       storage, zero automatic social posting, zero public links).
     - Never reads or embeds email, name, street address, account
       identifier, appliance list, or bill contents.
     - Reuses only authoritative CO2 service values, factor
       provenance, period, and estimate caveats.
   ═══════════════════════════════════════════════════════════ */
'use strict';

window.SA = window.SA || {};

SA.ImpactImage = (function () {
  const WIDTH  = 1200;
  const HEIGHT = 675;

  function isFiniteNonNeg(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0;
  }

  function isFinitePos(v) {
    return typeof v === 'number' && Number.isFinite(v) && v > 0;
  }

  function isNonEmptyString(v) {
    return typeof v === 'string' && v.trim().length > 0;
  }

  /**
   * Validate that the CO2 payload is an authoritative backend response.
   * Accepts zero-impact responses (e.g. 0-panel roof-constrained fit).
   * Rejects missing, null, or malformed responses.
   */
  function validatePayload(co2) {
    if (!co2 || typeof co2 !== 'object' || Array.isArray(co2)) {
      return { valid: false, reason: 'No verified CO2 calculation is available yet.' };
    }

    const numericChecks = [
      ['kg_co2_per_year', co2.kg_co2_per_year],
      ['tonnes_co2_per_year', co2.tonnes_co2_per_year],
      ['displaced_grid_kwh', co2.displaced_grid_kwh],
      ['gross_generation_kwh', co2.gross_generation_kwh],
      ['exported_surplus_kwh', co2.exported_surplus_kwh],
      ['trees_equivalent', co2.trees_equivalent],
      ['cars_off_road', co2.cars_off_road],
    ];
    for (const [field, val] of numericChecks) {
      if (!isFiniteNonNeg(val)) {
        return { valid: false, reason: `CO2 calculation response is incomplete (${field}).` };
      }
    }

    if (!isFinitePos(co2.emission_factor_kg_per_kwh)) {
      return { valid: false, reason: 'CO2 emission factor provenance is missing or invalid.' };
    }
    if (!isNonEmptyString(co2.source_citation) || !isNonEmptyString(co2.emission_scope)) {
      return { valid: false, reason: 'CO2 emission source provenance is missing.' };
    }

    return { valid: true, reason: '' };
  }

  /** Sanitize optional non-PII display context (city & array rating only). */
  function sanitizeContext(ctx) {
    const safe = ctx && typeof ctx === 'object' ? ctx : {};
    const cityRaw = typeof safe.city === 'string' ? safe.city.trim() : '';
    // Keep only short city labels (letters, spaces, hyphens) — never addresses/emails
    const city = /^[A-Za-z][A-Za-z\s-]{0,31}$/.test(cityRaw) ? cityRaw : '';
    const installedDcKwp = isFiniteNonNeg(safe.installedDcKwp) ? safe.installedDcKwp : null;
    const panelCount     = isFiniteNonNeg(safe.panelCount) ? Math.round(safe.panelCount) : null;
    const panelWatt      = isFinitePos(safe.panelWatt) ? Math.round(safe.panelWatt) : null;
    const isDemoFallback = Boolean(safe.isDemoFallback);
    return { city, installedDcKwp, panelCount, panelWatt, isDemoFallback };
  }

  function buildFilename(ctx) {
    const slug = ctx.city
      ? ctx.city.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
      : '';
    return slug
      ? `solar-advisor-co2-impact-${slug}-annual.png`
      : 'solar-advisor-co2-impact-annual.png';
  }

  function drawRoundedRect(g, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rad, y);
    g.lineTo(x + w - rad, y);
    g.quadraticCurveTo(x + w, y, x + w, y + rad);
    g.lineTo(x + w, y + h - rad);
    g.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    g.lineTo(x + rad, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - rad);
    g.lineTo(x, y + rad);
    g.quadraticCurveTo(x, y, x + rad, y);
    g.closePath();
  }

  function wrapLines(g, text, maxWidth, maxLines) {
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
    const lines = [];
    let current = '';
    for (let i = 0; i < words.length; i++) {
      const test = current ? current + ' ' + words[i] : words[i];
      if (g.measureText(test).width <= maxWidth || !current) {
        current = test;
      } else {
        lines.push(current);
        current = words[i];
        if (maxLines && lines.length >= maxLines - 1) {
          // Fit remaining text on last line with ellipsis if needed
          let rest = words.slice(i).join(' ');
          while (rest.length > 3 && g.measureText(rest + '…').width > maxWidth) {
            rest = rest.slice(0, -1).trimEnd();
          }
          lines.push(g.measureText(words.slice(i).join(' ')).width <= maxWidth
            ? words.slice(i).join(' ')
            : rest + '…');
          return lines;
        }
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function drawSunMark(g, cx, cy, size) {
    const grad = g.createLinearGradient(cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2);
    grad.addColorStop(0, '#f59e0b');
    grad.addColorStop(1, '#f97316');
    drawRoundedRect(g, cx - size / 2, cy - size / 2, size, size, 12);
    g.fillStyle = grad;
    g.fill();

    // Inner sun icon
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2.4;
    g.lineCap = 'round';
    g.beginPath();
    g.arc(cx, cy, size * 0.19, 0, Math.PI * 2);
    g.stroke();

    const r1 = size * 0.29;
    const r2 = size * 0.37;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      g.stroke();
    }
  }

  function drawPill(g, rightX, y, text, bg, border, fg) {
    g.font = '600 14px "Inter", "Segoe UI", system-ui, sans-serif';
    const textW = g.measureText(text).width;
    const padX = 14;
    const w = textW + padX * 2;
    const h = 30;
    const x = rightX - w;
    drawRoundedRect(g, x, y, w, h, 15);
    g.fillStyle = bg;
    g.fill();
    g.strokeStyle = border;
    g.lineWidth = 1.2;
    g.stroke();
    g.fillStyle = fg;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x + w / 2, y + h / 2 + 0.5);
    return x;
  }

  /**
   * Render the environmental impact summary card onto a 1200x675 canvas.
   * Returns the HTMLCanvasElement (throws on Canvas 2D unavailability).
   */
  function renderToCanvas(co2, rawContext) {
    const check = validatePayload(co2);
    if (!check.valid) {
      throw new Error(check.reason);
    }
    const ctx = sanitizeContext(rawContext);

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const g = canvas.getContext('2d');
    if (!g) {
      throw new Error('Browser Canvas 2D context is unavailable.');
    }

    const FONT_DISPLAY = '"Space Grotesk", "Segoe UI", system-ui, sans-serif';
    const FONT_BODY    = '"Inter", "Segoe UI", system-ui, sans-serif';

    // 1. Background canvas gradient
    const bgGrad = g.createLinearGradient(0, 0, WIDTH, HEIGHT);
    bgGrad.addColorStop(0, '#060d1a');
    bgGrad.addColorStop(0.55, '#0b1629');
    bgGrad.addColorStop(1, '#091a1f');
    g.fillStyle = bgGrad;
    g.fillRect(0, 0, WIDTH, HEIGHT);

    // Subtle decorative ambient glows
    const glow1 = g.createRadialGradient(180, 120, 20, 180, 120, 340);
    glow1.addColorStop(0, 'rgba(34, 197, 94, 0.14)');
    glow1.addColorStop(1, 'rgba(34, 197, 94, 0)');
    g.fillStyle = glow1;
    g.fillRect(0, 0, WIDTH, HEIGHT);

    const glow2 = g.createRadialGradient(1040, 110, 20, 1040, 110, 300);
    glow2.addColorStop(0, 'rgba(245, 158, 11, 0.12)');
    glow2.addColorStop(1, 'rgba(245, 158, 11, 0)');
    g.fillStyle = glow2;
    g.fillRect(0, 0, WIDTH, HEIGHT);

    // 2. Main outer frame
    const pad = 32;
    drawRoundedRect(g, pad, pad, WIDTH - pad * 2, HEIGHT - pad * 2, 24);
    g.fillStyle = 'rgba(13, 25, 41, 0.90)';
    g.fill();
    g.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    g.lineWidth = 1.5;
    g.stroke();

    // Top solar-to-emerald accent strip inside frame
    const stripGrad = g.createLinearGradient(pad, pad, WIDTH - pad, pad);
    stripGrad.addColorStop(0, '#f59e0b');
    stripGrad.addColorStop(0.45, '#f97316');
    stripGrad.addColorStop(1, '#22c55e');
    g.save();
    drawRoundedRect(g, pad, pad, WIDTH - pad * 2, HEIGHT - pad * 2, 24);
    g.clip();
    g.fillStyle = stripGrad;
    g.fillRect(pad, pad, WIDTH - pad * 2, 6);
    g.restore();

    const innerX = 64;
    const innerRight = WIDTH - 64;
    const innerW = innerRight - innerX;

    // 3. Header row: brand + context pills
    drawSunMark(g, innerX + 24, 88, 48);

    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#f8fafc';
    g.font = `700 24px ${FONT_DISPLAY}`;
    g.fillText('Solar Advisor', innerX + 62, 84);

    g.fillStyle = '#94a3b8';
    g.font = `500 14px ${FONT_BODY}`;
    g.fillText('Environmental Impact Summary · Annual Estimate (365-Day Modeled)', innerX + 62, 106);

    const isZero = co2.kg_co2_per_year === 0;
    const isRoof = Boolean(co2.is_roof_constrained);

    let pillRight = innerRight;
    if (isZero) {
      pillRight = drawPill(
        g, pillRight, 73,
        'Zero Modeled Impact',
        'rgba(148, 163, 184, 0.16)', 'rgba(148, 163, 184, 0.42)', '#e2e8f0'
      ) - 10;
    } else if (isRoof) {
      pillRight = drawPill(
        g, pillRight, 73,
        'Roof-Constrained Basis',
        'rgba(245, 158, 11, 0.16)', 'rgba(245, 158, 11, 0.42)', '#fbbf24'
      ) - 10;
    } else {
      pillRight = drawPill(
        g, pillRight, 73,
        'Recommended Array Basis',
        'rgba(34, 197, 94, 0.16)', 'rgba(34, 197, 94, 0.40)', '#4ade80'
      ) - 10;
    }

    if (ctx.city) {
      pillRight = drawPill(
        g, pillRight, 73,
        ctx.city,
        'rgba(59, 130, 246, 0.16)', 'rgba(59, 130, 246, 0.40)', '#93c5fd'
      ) - 10;
    }
    if (ctx.isDemoFallback) {
      drawPill(
        g, pillRight, 73,
        'Demo Sample',
        'rgba(245, 158, 11, 0.12)', 'rgba(245, 158, 11, 0.30)', '#fcd34d'
      );
    }

    // Header divider
    g.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(innerX, 130);
    g.lineTo(innerRight, 130);
    g.stroke();

    // 4. Hero impact band
    const heroY = 150;
    const heroH = 148;
    drawRoundedRect(g, innerX, heroY, innerW, heroH, 18);
    g.fillStyle = isZero ? 'rgba(148, 163, 184, 0.07)' : 'rgba(34, 197, 94, 0.08)';
    g.fill();
    g.strokeStyle = isZero ? 'rgba(148, 163, 184, 0.24)' : 'rgba(34, 197, 94, 0.28)';
    g.lineWidth = 1.2;
    g.stroke();

    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#94a3b8';
    g.font = `600 14px ${FONT_BODY}`;
    g.fillText('ESTIMATED ANNUAL CO₂e AVOIDED', innerX + 28, heroY + 34);

    const kgLabel = isNonEmptyString(co2.kg_formatted)
      ? co2.kg_formatted
      : `${Math.round(co2.kg_co2_per_year).toLocaleString()} kg CO₂e/year`;
    g.fillStyle = isZero ? '#e2e8f0' : '#4ade80';
    g.font = `700 50px ${FONT_DISPLAY}`;
    g.fillText(kgLabel, innerX + 28, heroY + 94);

    const subParts = [
      `${co2.tonnes_co2_per_year.toFixed(3)} tonnes CO₂e/yr`,
      `Factor ${co2.emission_factor_kg_per_kwh} kg CO₂e/kWh (${co2.emission_scope.replace(/_/g, ' ')})`,
    ];
    if (ctx.panelCount !== null && ctx.panelWatt !== null && ctx.installedDcKwp !== null) {
      subParts.push(`Array ${ctx.panelCount} × ${ctx.panelWatt}W (${ctx.installedDcKwp.toFixed(3)} kWp DC)`);
    } else if (ctx.installedDcKwp !== null) {
      subParts.push(`Array ${ctx.installedDcKwp.toFixed(3)} kWp DC`);
    }
    g.fillStyle = '#cbd5e1';
    g.font = `500 16px ${FONT_BODY}`;
    g.fillText(subParts.join('  ·  '), innerX + 28, heroY + 128);

    // 5. Four metric cards row
    const gridY = 320;
    const cardGap = 16;
    const cardW = (innerW - cardGap * 3) / 4;
    const cardH = 128;

    const metrics = [
      {
        label: 'DISPLACED GRID ENERGY',
        value: `${Math.round(co2.displaced_grid_kwh).toLocaleString()} kWh/yr`,
        sub: isZero
          ? 'No grid displacement modeled'
          : (co2.exported_surplus_kwh > 0 ? 'Capped at annual load' : 'Within annual load'),
        accent: '#f8fafc',
      },
      {
        label: 'FEASIBLE GENERATION',
        value: `${Math.round(co2.gross_generation_kwh).toLocaleString()} kWh/yr`,
        sub: `Uncredited surplus: ${Math.round(co2.exported_surplus_kwh).toLocaleString()} kWh/yr`,
        accent: '#fbbf24',
      },
      {
        label: 'INDICATIVE TREES (US EPA)',
        value: `~${Math.round(co2.trees_equivalent).toLocaleString()} trees/yr`,
        sub: '21.77 kg CO₂/mature tree/yr',
        accent: '#86efac',
      },
      {
        label: 'INDICATIVE CARS (US EPA)',
        value: `~${co2.cars_off_road.toFixed(2)} cars/yr`,
        sub: '4,600 kg CO₂/US car/yr',
        accent: '#93c5fd',
      },
    ];

    metrics.forEach((m, idx) => {
      const cx = innerX + idx * (cardW + cardGap);
      drawRoundedRect(g, cx, gridY, cardW, cardH, 14);
      g.fillStyle = 'rgba(255, 255, 255, 0.04)';
      g.fill();
      g.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      g.lineWidth = 1;
      g.stroke();

      g.textAlign = 'left';
      g.fillStyle = '#94a3b8';
      g.font = `700 11.5px ${FONT_BODY}`;
      g.fillText(m.label, cx + 18, gridY + 30);

      g.fillStyle = m.accent;
      g.font = `700 24px ${FONT_DISPLAY}`;
      g.fillText(m.value, cx + 18, gridY + 72);

      g.fillStyle = '#94a3b8';
      g.font = `500 12.5px ${FONT_BODY}`;
      const subLines = wrapLines(g, m.sub, cardW - 36, 2);
      subLines.forEach((line, li) => {
        g.fillText(line, cx + 18, gridY + 98 + li * 16);
      });
    });

    // 6. Provenance & Estimate Caveat box
    const footY = 470;
    const footH = 132;
    drawRoundedRect(g, innerX, footY, innerW, footH, 14);
    g.fillStyle = 'rgba(255, 255, 255, 0.03)';
    g.fill();
    g.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    g.lineWidth = 1;
    g.stroke();

    g.textAlign = 'left';
    g.fillStyle = '#cbd5e1';
    g.font = `600 13px ${FONT_BODY}`;
    const provText = `Provenance: ${co2.source_citation}.`;
    const provLines = wrapLines(g, provText, innerW - 36, 2);
    let textY = footY + 28;
    provLines.forEach(line => {
      g.fillText(line, innerX + 18, textY);
      textY += 18;
    });

    g.fillStyle = '#94a3b8';
    g.font = `400 12.5px ${FONT_BODY}`;
    const scopeNote = isNonEmptyString(co2.scope_limitation_note)
      ? co2.scope_limitation_note
      : 'Generation-basis grid average; excludes T&D losses and marginal thermal dispatch.';
    const equivNote = isNonEmptyString(co2.equivalency_disclaimer)
      ? co2.equivalency_disclaimer
      : 'Tree and car equivalents are indicative US EPA benchmarks.';
    const caveatText = `Estimate Caveat (Annual Period): ${scopeNote} ${equivNote}`;
    const caveatLines = wrapLines(g, caveatText, innerW - 36, 4);
    textY += 4;
    caveatLines.forEach(line => {
      g.fillText(line, innerX + 18, textY);
      textY += 17;
    });

    // 7. Bottom micro-footer
    g.fillStyle = '#64748b';
    g.font = `500 12px ${FONT_BODY}`;
    g.textAlign = 'left';
    g.fillText('Generated locally in your browser · No account, email, address, or bill data included', innerX, 626);

    g.textAlign = 'right';
    g.fillText('Solar Advisor · Planning Estimate (Annual / 365-Day Basis)', innerRight, 626);

    return canvas;
  }

  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      if (typeof canvas.toBlob !== 'function') {
        reject(new Error('Browser PNG export (canvas.toBlob) is unavailable.'));
        return;
      }
      try {
        canvas.toBlob(blob => {
          if (!blob || blob.size === 0) {
            reject(new Error('Browser returned an empty PNG image.'));
            return;
          }
          resolve(blob);
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Generate and trigger a local browser download of the share-ready PNG.
   * Returns { ok: true, filename, width, height, bytes } or { ok: false, error }.
   */
  async function download(co2, rawContext) {
    const check = validatePayload(co2);
    if (!check.valid) {
      return { ok: false, error: check.reason };
    }
    const ctx = sanitizeContext(rawContext);
    const filename = buildFilename(ctx);

    let url = null;
    try {
      const canvas = renderToCanvas(co2, ctx);
      const blob = await canvasToPngBlob(canvas);
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('Browser file download API (URL.createObjectURL) is unavailable.');
      }
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
      }, 1500);
      return {
        ok: true,
        filename,
        width: WIDTH,
        height: HEIGHT,
        bytes: blob.size,
      };
    } catch (err) {
      if (url) {
        try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
      }
      return {
        ok: false,
        error: err && err.message
          ? `Could not download impact image: ${err.message}`
          : 'Could not generate or download the impact image.',
      };
    }
  }

  return {
    WIDTH,
    HEIGHT,
    validatePayload,
    buildFilename,
    renderToCanvas,
    download,
  };
})();
