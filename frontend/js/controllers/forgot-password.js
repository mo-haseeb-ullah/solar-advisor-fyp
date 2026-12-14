/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — FORGOT PASSWORD / ACCOUNT RECOVERY CONTROLLER
   Wires the 3-step recovery flow to FastAPI:
     1. POST /auth/forgot-password/request
     2. POST /auth/forgot-password/verify
     3. POST /auth/forgot-password/confirm
   Never stores reset codes or reset tokens in URLs or storage.
   ═══════════════════════════════════════════════════════════ */
'use strict';

(function () {
  SA.Navbar.mount('#sa-navbar-root');

  const progressWidths = ['33%', '66%', '100%', '100%'];
  let _email = '';
  let _resetToken = null; // Kept strictly in memory; cleared on reset/back
  let _countdownTimer = null;

  const $ = (id) => document.getElementById(id);
  const otpInputs = () => Array.from(document.querySelectorAll('#otpContainer .otp-input'));

  function showStage(n) {
    [1, 2, 3, 4].forEach((i) => {
      const el = $('stage' + i);
      if (el) el.classList.toggle('hidden', i !== n);
    });
    const bar = $('progressBar');
    if (bar) bar.style.width = progressWidths[n - 1] || '33%';
    if (n === 1) {
      _resetToken = null;
      clearOtpInputs();
    }
  }

  function clearOtpInputs() {
    otpInputs().forEach((inp) => {
      inp.value = '';
      inp.classList.remove('filled', 'error');
    });
  }

  function setError(elId, msg) {
    const el = $(elId);
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  }

  function startResendCooldown(seconds) {
    const btn = $('resendBtn');
    const timer = $('resendTimer');
    const cd = $('countdown');
    if (!btn || !timer || !cd) return;

    btn.disabled = true;
    btn.style.opacity = '0.4';
    timer.classList.remove('hidden');
    let secs = seconds || 30;
    cd.textContent = String(secs);

    clearInterval(_countdownTimer);
    _countdownTimer = setInterval(() => {
      secs -= 1;
      cd.textContent = String(Math.max(0, secs));
      if (secs <= 0) {
        clearInterval(_countdownTimer);
        btn.disabled = false;
        btn.style.opacity = '1';
        timer.classList.add('hidden');
      }
    }, 1000);
  }

  function bindOtpInputs() {
    const inputs = otpInputs();
    inputs.forEach((inp, idx) => {
      inp.addEventListener('input', () => {
        const cleaned = inp.value.replace(/\D/g, '');
        inp.value = cleaned ? cleaned[0] : '';
        inp.classList.toggle('filled', Boolean(inp.value));
        inp.classList.remove('error');
        if (inp.value && idx < inputs.length - 1) {
          inputs[idx + 1].focus();
        }
      });

      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !inp.value && idx > 0) {
          inputs[idx - 1].value = '';
          inputs[idx - 1].classList.remove('filled');
          inputs[idx - 1].focus();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          handleVerifyCode();
        }
      });

      inp.addEventListener('paste', (e) => {
        e.preventDefault();
        const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
        digits.split('').forEach((ch, j) => {
          if (inputs[j]) {
            inputs[j].value = ch;
            inputs[j].classList.add('filled');
            inputs[j].classList.remove('error');
          }
        });
        const nextIdx = Math.min(digits.length, inputs.length - 1);
        if (inputs[nextIdx]) inputs[nextIdx].focus();
      });
    });
  }

  /* ── Stage 1: Request Reset Code ─────────────────────────── */
  async function handleRequestReset(e) {
    if (e) e.preventDefault();
    const email = ($('resetEmail').value || '').trim();
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    $('emailErr1').classList.toggle('hidden', valid);
    setError('stage1Err', '');
    if (!valid) return;

    const btn = $('sendBtn');
    const txt = $('sendTxt');
    const spin = $('sendSpin');
    btn.disabled = true;
    txt.textContent = 'Sending…';
    spin.classList.remove('hidden');

    try {
      const res = await SA.API.requestPasswordReset(email);
      _email = email;
      _resetToken = null;
      $('displayEmail').textContent = email;
      if (res && res.message) {
        $('stage2Notice').textContent = res.message;
      }
      setError('otpErr', '');
      setError('resendMsg', '');
      clearOtpInputs();
      showStage(2);
      const firstBox = otpInputs()[0];
      if (firstBox) firstBox.focus();
      startResendCooldown(30);
    } catch (err) {
      setError('stage1Err', err && err.message ? err.message : 'Unable to process your request right now.');
    } finally {
      spin.classList.add('hidden');
      txt.textContent = 'Send Reset Code';
      btn.disabled = false;
    }
  }

  /* ── Stage 2: Resend Code ────────────────────────────────── */
  async function handleResend() {
    if (!_email) return;
    const btn = $('resendBtn');
    btn.disabled = true;
    setError('otpErr', '');
    setError('resendMsg', '');

    try {
      const res = await SA.API.requestPasswordReset(_email);
      clearOtpInputs();
      const firstBox = otpInputs()[0];
      if (firstBox) firstBox.focus();
      const info = $('resendMsg');
      if (info) {
        info.textContent = (res && res.message) || 'A new code has been requested if an account exists.';
        info.classList.remove('hidden');
      }
      startResendCooldown(30);
    } catch (err) {
      setError('otpErr', err && err.message ? err.message : 'Unable to resend code right now.');
      btn.disabled = false;
      btn.style.opacity = '1';
    }
  }

  /* ── Stage 2: Verify Code ────────────────────────────────── */
  async function handleVerifyCode() {
    const inputs = otpInputs();
    const code = inputs.map((i) => i.value).join('');
    if (code.length < 6 || !/^\d{6}$/.test(code)) {
      setError('otpErr', 'Please enter the 6-digit reset code.');
      inputs.forEach((i) => i.classList.add('error'));
      setTimeout(() => inputs.forEach((i) => i.classList.remove('error')), 600);
      return;
    }

    setError('otpErr', '');
    setError('resendMsg', '');

    const btn = $('verifyBtn');
    const txt = $('verifyTxt');
    const spin = $('verifySpin');
    btn.disabled = true;
    txt.textContent = 'Verifying…';
    spin.classList.remove('hidden');

    try {
      const res = await SA.API.verifyPasswordResetCode(_email, code);
      _resetToken = res.reset_token;
      setError('stage3Err', '');
      $('startOverBtn').classList.add('hidden');
      $('newPass').value = '';
      $('confirmPass').value = '';
      checkStrength('');
      showStage(3);
      $('newPass').focus();
    } catch (err) {
      setError('otpErr', err && err.message ? err.message : 'Invalid or expired reset code.');
      inputs.forEach((i) => {
        i.classList.add('error');
        i.value = '';
        i.classList.remove('filled');
      });
      setTimeout(() => inputs.forEach((i) => i.classList.remove('error')), 600);
      if (inputs[0]) inputs[0].focus();
    } finally {
      spin.classList.add('hidden');
      txt.textContent = 'Verify Code';
      btn.disabled = false;
    }
  }

  /* ── Stage 3: Password Strength Meter ────────────────────── */
  function checkStrength(val) {
    const bar = $('strBar');
    const lbl = $('strLabel');
    const reqs = [
      { id: 'req1', test: (v) => v.length >= 8 },
      { id: 'req2', test: (v) => /[A-Z]/.test(v) },
      { id: 'req3', test: (v) => /[0-9]/.test(v) },
      { id: 'req4', test: (v) => /[^A-Za-z0-9]/.test(v) },
    ];
    reqs.forEach((r) => {
      const el = $(r.id);
      if (!el) return;
      const ok = r.test(val);
      el.children[0].style.background = ok ? '#22c55e' : 'rgba(255,255,255,0.2)';
      el.children[1].style.color = ok ? '#22c55e' : '#6b7280';
    });
    const score = reqs.filter((r) => r.test(val)).length;
    const levels = [
      { w: '0%',   c: 'transparent', t: 'Enter a password' },
      { w: '25%',  c: '#ef4444',     t: 'Weak' },
      { w: '50%',  c: '#f97316',     t: 'Fair' },
      { w: '75%',  c: '#eab308',     t: 'Good' },
      { w: '100%', c: '#22c55e',     t: 'Strong' },
    ];
    const lvl = levels[score];
    bar.style.width = lvl.w;
    bar.style.backgroundColor = lvl.c;
    lbl.textContent = lvl.t;
    lbl.style.color = score === 0 ? '#6b7280' : lvl.c;
  }

  /* ── Stage 3: Confirm Password Reset ─────────────────────── */
  async function handleConfirmReset(e) {
    if (e) e.preventDefault();
    const p = $('newPass').value;
    const c = $('confirmPass').value;
    let ok = true;
    $('newPassErr').classList.toggle('hidden', p.length >= 8);
    if (p.length < 8) ok = false;
    $('confirmPassErr').classList.toggle('hidden', p === c);
    if (p !== c) ok = false;
    setError('stage3Err', '');
    if (!ok) return;

    if (!_resetToken) {
      setError('stage3Err', 'Your reset session expired. Please request a new reset code.');
      $('startOverBtn').classList.remove('hidden');
      return;
    }

    const btn = $('resetBtn');
    const txt = $('resetTxt');
    const spin = $('resetSpin');
    btn.disabled = true;
    txt.textContent = 'Resetting…';
    spin.classList.remove('hidden');

    try {
      const res = await SA.API.confirmPasswordReset(_resetToken, p);
      _resetToken = null;
      $('newPass').value = '';
      $('confirmPass').value = '';
      // Clear any stale local JWT in this browser since server invalidated old sessions
      if (SA.API && typeof SA.API.clearToken === 'function') {
        SA.API.clearToken();
      }
      if (res && res.message) {
        $('stage4Msg').textContent = res.message;
      }
      showStage(4);
    } catch (err) {
      setError('stage3Err', err && err.message ? err.message : 'Unable to reset password. Please start over.');
      $('startOverBtn').classList.remove('hidden');
    } finally {
      spin.classList.add('hidden');
      txt.textContent = 'Reset Password';
      btn.disabled = false;
    }
  }

  /* ── Eye toggle ──────────────────────────────────────────── */
  function toggleEye(inputId, iconId) {
    const inp = $(inputId);
    const icon = $(iconId);
    if (!inp || !icon) return;
    if (inp.type === 'password') {
      inp.type = 'text';
      icon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/>';
    } else {
      inp.type = 'password';
      icon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/>';
    }
  }

  /* ── Bindings ────────────────────────────────────────────── */
  bindOtpInputs();
  $('stage1Form').addEventListener('submit', handleRequestReset);
  $('verifyBtn').addEventListener('click', handleVerifyCode);
  $('resendBtn').addEventListener('click', handleResend);
  $('backToStage1Btn').addEventListener('click', () => showStage(1));
  $('stage3Form').addEventListener('submit', handleConfirmReset);
  $('startOverBtn').addEventListener('click', () => showStage(1));
  $('newPass').addEventListener('input', (e) => checkStrength(e.target.value));
  $('toggleEye1').addEventListener('click', () => toggleEye('newPass', 'eye1'));
  $('toggleEye2').addEventListener('click', () => toggleEye('confirmPass', 'eye2'));
})();
