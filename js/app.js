/* UI layer: collects inputs, calls Rules.calculate, renders results. No business logic here. */
(function () {
  'use strict';
  const form = document.getElementById('form');
  const out = document.getElementById('results');
  const roomsBody = document.getElementById('roomsBody');
  const STORE = 'berlin-sublet-v1';
  const eur = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const fmt = (n) => eur.format(Math.round(n));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let rooms = [];
  let last = null;

  // ---------- persistence ----------
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ fields: readFields(), rooms })); } catch (e) { /* ignore */ }
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!s) return;
      Object.entries(s.fields || {}).forEach(([k, v]) => {
        const el = form.elements[k];
        if (!el) return;
        if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
      });
      rooms = s.rooms || [];
    } catch (e) { /* ignore */ }
  }

  function readFields() {
    const f = {};
    Array.from(form.elements).forEach((el) => {
      if (!el.name || el.name.startsWith('room_')) return;
      f[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return f;
  }

  // ---------- rooms table ----------
  function syncRooms() {
    const count = Math.max(1, Math.min(10, parseInt(form.elements.roomCount.value, 10) || 1));
    while (rooms.length < count) rooms.push({ name: `Room ${rooms.length + 1}`, m2: 14, rent: '' });
    rooms.length = count;
    roomsBody.innerHTML = rooms.map((r, i) => `
      <tr>
        <td><input name="room_name_${i}" value="${esc(r.name)}" aria-label="Room ${i + 1} name"></td>
        <td><input name="room_m2_${i}" type="number" min="4" step="0.5" value="${esc(r.m2)}" aria-label="Room ${i + 1} size"></td>
        <td><input name="room_rent_${i}" type="number" min="0" value="${esc(r.rent)}" placeholder="market" aria-label="Room ${i + 1} rent"></td>
        <td class="est" data-est="${i}">–</td>
      </tr>`).join('');
  }
  roomsBody.addEventListener('input', (e) => {
    const m = e.target.name.match(/^room_(name|m2|rent)_(\d+)$/);
    if (!m) return;
    rooms[+m[2]][m[1]] = e.target.value;
    update();
  });

  // ---------- defaults shown as placeholders ----------
  function syncPlaceholders() {
    const P = Rules.PARAMS;
    const src = P.furnishingSources[form.elements.furnitureSource.value];
    form.elements.rateRoomPerM2.placeholder = src.room;
    form.elements.rateCommonPerM2.placeholder = src.common;
    form.elements.rateKitchenPerM2.placeholder = src.kitchen;
    form.elements.renovationPerM2.placeholder = P.renovation[form.elements.renovationLevel.value];
    form.elements.rateKitchenPerM2.disabled = form.elements.kitchenFurnished.checked;
    const whole = form.elements.mode.value === 'whole';
    document.getElementById('wholeRentWrap').hidden = !whole;
    roomsBody.closest('table').classList.toggle('muted', whole);
  }

  // ---------- geocoding ----------
  const geoStatus = document.getElementById('geoStatus');
  async function geocode() {
    const q = form.elements.address.value.trim();
    if (!q) { geoStatus.textContent = 'Type an address first.'; return; }
    geoStatus.textContent = 'Searching…';
    try {
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=de&q=' +
        encodeURIComponent(/berlin/i.test(q) ? q : q + ', Berlin');
      const res = await fetch(url, { headers: { 'Accept-Language': 'de,en' } });
      const data = await res.json();
      if (!data.length) { geoStatus.textContent = 'Address not found. Try adding the postcode, or enter the distance by hand.'; return; }
      form.elements.lat.value = (+data[0].lat).toFixed(6);
      form.elements.lon.value = (+data[0].lon).toFixed(6);
      geoStatus.textContent = 'Found: ' + data[0].display_name;
      update();
    } catch (e) {
      geoStatus.textContent = 'Lookup failed (offline?). Enter the coordinates or distance by hand.';
    }
  }
  document.getElementById('btnGeocode').addEventListener('click', geocode);
  form.elements.address.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); geocode(); } });

  // ---------- calculate & render ----------
  function buildInput() {
    const f = readFields();
    return Object.assign(f, { rooms: rooms.map((r) => ({ name: r.name, m2: r.m2, rent: r.rent })) });
  }

  function update() {
    syncPlaceholders();
    const r = Rules.calculate(buildInput());
    last = r;
    r.income.rooms.forEach((room, i) => {
      const td = roomsBody.querySelector(`[data-est="${i}"]`);
      if (td) td.textContent = fmt(room.estimate);
    });
    render(r);
    save();
  }

  function kpi(label, value, note, cls = '') {
    return `<div class="kpi ${cls}"><div class="kpi-l">${label}</div><div class="kpi-v">${value}</div>${note ? `<div class="kpi-n">${note}</div>` : ''}</div>`;
  }
  const monthLabel = (m) => m == null ? 'not within horizon' : `month ${m} (${(m / 12).toFixed(1)} yrs)`;

  function render(r) {
    const y1 = r.yearly[0];
    const lastY = r.yearly[r.yearly.length - 1];
    const sm = r.stabilisedMonthly;
    const pos = (n) => (n >= 0 ? 'good' : 'bad');

    const upRows = [
      ['Deposit (Kaution), refundable', r.upfront.deposit],
      ['Agent fee', r.upfront.agentFee],
      ['Furniture takeover (Ablöse)', r.upfront.takeoverFee],
      ['Furnishing rooms + common areas', r.upfront.furnishing],
      ['Kitchen', r.upfront.kitchen],
      ['Renovation', r.upfront.renovation],
      ['Other one-off', r.upfront.other],
      ['Rent during empty setup months', r.upfront.setupRent],
    ].filter(([, v]) => v);

    const mRows = [
      ['Sublet income (after occupancy)', sm.income, 'in'],
      ['Your warm rent', -r.opex.warmRent],
      ['Electricity', -r.opex.electricity],
      ['Internet', -r.opex.internet],
      ['Rundfunkbeitrag', -r.opex.rundfunk],
      ['Insurance', -r.opex.insurance],
      ['Cleaning', -r.opex.cleaning],
      ['Other', -r.opex.other],
      ['Platform fee + repairs reserve', -sm.income * (r.pctCosts.platform + r.pctCosts.maintenance)],
      ['Furniture replacement reserve', -r.replacementMonthly],
    ].filter(([, v]) => Math.round(v) !== 0);

    const warnIcon = { bad: '✕', warn: '!', info: 'i' };

    out.innerHTML = `
      <div class="card sticky-head">
        <div class="loc">
          <span class="zone zone-${r.location.zone.id}">Zone ${r.location.zone.id}</span>
          <span>${r.location.km.toFixed(1)} km to center · ${esc(r.location.zone.name)}</span>
        </div>
        <div class="kpis">
          ${kpi('Upfront cash needed', fmt(r.upfront.totalCash), `${fmt(r.upfront.deposit)} of it is the refundable deposit`)}
          ${kpi('Monthly profit (once rented)', fmt(sm.profit), `${fmt(sm.income)} in − ${fmt(sm.costs)} out · margin ${(sm.margin * 100).toFixed(0)}%`, pos(sm.profit))}
          ${kpi('Year 1 result', fmt(y1.net), 'incl. setup costs, deposit paid', pos(y1.net))}
          ${kpi(`Value after ${lastY.year} years`, fmt(lastY.exitValue), 'cash + deposit back + furniture value', pos(lastY.exitValue))}
          ${kpi('Break-even', monthLabel(r.breakEvenMonth), `cash only: ${monthLabel(r.cashBreakEvenMonth)}`)}
          ${kpi('Return on money spent', r.upfront.nonRecoverable > 0 ? `${Math.round((lastY.exitValue - r.upfront.deposit) / r.upfront.nonRecoverable * 100)}%` : '–', `net gain ÷ non-refundable setup spend, ${lastY.year} yrs`)}
        </div>
      </div>

      <div class="card">
        <h2>Cumulative cash over time</h2>
        ${chart(r)}
        <p class="hint">Solid line: cash in your pocket. Dashed line: cash plus the refundable deposit. The first ${Math.max(0, r.upfront.setupRent ? Math.round(r.upfront.setupRent / r.opex.warmRent) : 0)} month(s) are the empty setup period.</p>
      </div>

      ${r.warnings.length ? `<div class="card"><h2>Checks</h2><ul class="warns">${r.warnings.map((w) => `<li class="w-${w.level}"><span class="wi">${warnIcon[w.level]}</span>${esc(w.text)}</li>`).join('')}</ul></div>` : ''}

      <div class="card">
        <h2>Year by year</h2>
        <div class="scroll">
        <table class="num">
          <thead><tr><th>Year</th><th>Income</th><th>Your rent</th><th>Running</th><th>One-off</th><th>Tax</th><th>Net</th><th>Cumulative</th><th>Exit value</th></tr></thead>
          <tbody>${r.yearly.map((y) => `<tr>
            <td>${y.year}</td><td>${fmt(y.income)}</td><td>−${fmt(y.rent)}</td><td>−${fmt(y.opex + y.variable)}</td>
            <td>${y.oneOff ? '−' + fmt(y.oneOff) : '–'}</td><td>${y.tax ? '−' + fmt(y.tax) : '–'}</td>
            <td class="${pos(y.net)}">${fmt(y.net)}</td><td class="${pos(y.cumulative)}">${fmt(y.cumulative)}</td><td class="${pos(y.exitValue)}"><b>${fmt(y.exitValue)}</b></td></tr>`).join('')}
          </tbody>
        </table>
        </div>
      </div>

      <div class="two">
        <div class="card">
          <h2>Upfront investment</h2>
          <table class="num lines">${upRows.map(([l, v]) => `<tr><td>${l}</td><td>${fmt(v)}</td></tr>`).join('')}
            <tr class="total"><td>Total cash</td><td>${fmt(r.upfront.totalCash)}</td></tr></table>
          <p class="hint">Furnishing: rooms ${r.areas.roomsM2} m² · common ${r.areas.commonM2} m² · kitchen ${r.areas.kitchenM2} m²${r.furnishing.transport ? ` · transport ${fmt(r.furnishing.transport)}` : ''}</p>
        </div>
        <div class="card">
          <h2>A normal month (year 1)</h2>
          <table class="num lines">${mRows.map(([l, v, k]) => `<tr><td>${l}</td><td class="${k === 'in' ? 'good' : ''}">${fmt(v)}</td></tr>`).join('')}
            <tr class="total"><td>Profit</td><td class="${pos(sm.profit)}">${fmt(sm.profit)}</td></tr></table>
          <p class="hint">Rough legal rent limit (Mietpreisbremse): ${fmt(r.legal.legalCap)}/month, planned: ${fmt(r.income.grossMonthlyIncome)}/month.</p>
        </div>
      </div>

      <details class="card">
        <summary><h2>How it was calculated (rules applied)</h2></summary>
        <ol class="trace">${r.trace.map((t) => `<li><b>${esc(t.rule)}</b> ${esc(t.text)}</li>`).join('')}</ol>
      </details>
    `;
  }

  function chart(r) {
    const W = 640, H = 240, pad = { l: 64, r: 12, t: 12, b: 28 };
    const pts = r.months.map((m) => m.cumulative);
    const withDep = pts.map((v) => v + r.upfront.deposit);
    const all = pts.concat(withDep, [0]);
    const min = Math.min(...all), max = Math.max(...all);
    const span = max - min || 1;
    const x = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const y = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b);
    const path = (arr) => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const ticks = 4;
    const yTicks = Array.from({ length: ticks + 1 }, (_, i) => min + (span * i) / ticks);
    const years = r.yearly.map((yr) => yr.year);
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Cumulative cash chart">
      ${yTicks.map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid-l"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="ax">${fmt(v)}</text>`).join('')}
      <line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" class="zero"/>
      ${years.map((yr) => `<text x="${x(yr * 12 - 1)}" y="${H - 8}" text-anchor="middle" class="ax">Y${yr}</text>`).join('')}
      <path d="${path(withDep)}" class="line dep"/>
      <path d="${path(pts)}" class="line main"/>
      ${r.breakEvenMonth ? `<circle cx="${x(r.breakEvenMonth - 1)}" cy="${y(withDep[r.breakEvenMonth - 1])}" r="4" class="be"/>` : ''}
    </svg>`;
  }

  // ---------- AI analysis (served by server.js; key stays on the server) ----------
  const aiOut = document.getElementById('aiOut');
  const aiNotes = document.getElementById('aiNotes');
  const btnAnalyze = document.getElementById('btnAnalyze');
  let aiInputSnapshot = null;

  try { aiNotes.value = localStorage.getItem(STORE + '-notes') || ''; } catch (e) { /* ignore */ }
  aiNotes.addEventListener('input', () => { try { localStorage.setItem(STORE + '-notes', aiNotes.value); } catch (e) { /* ignore */ } });

  function aiMessage(html, cls = 'hint') { aiOut.innerHTML = `<p class="${cls}">${html}</p>`; }

  async function checkAi() {
    try {
      const s = await (await fetch('api/status')).json();
      btnAnalyze.disabled = !s.ai;
      aiMessage(s.ai
        ? `Ready. Claude reviews your inputs and the calculated results, checks for unrealistic numbers, and flags risks. Each analysis is a paid API call.`
        : 'AI is off: add your <code>ANTHROPIC_API_KEY</code> to the <code>.env</code> file, then restart the server (<code>npm start</code>).');
    } catch (e) {
      btnAnalyze.disabled = true;
      aiMessage('AI needs the local server: run <code>npm start</code> and open http://localhost:8765.');
    }
  }

  function markAiStale() {
    if (aiInputSnapshot && aiInputSnapshot !== JSON.stringify(buildInput())) {
      aiOut.querySelector('.ai-stale')?.removeAttribute('hidden');
    }
  }

  async function runAnalysis() {
    const input = buildInput();
    btnAnalyze.disabled = true;
    btnAnalyze.textContent = 'Analysing…';
    aiMessage('Claude is reviewing the numbers. This can take up to a minute.');
    try {
      const res = await fetch('api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, notes: aiNotes.value }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      aiInputSnapshot = JSON.stringify(input);
      renderAnalysis(data.analysis);
    } catch (e) {
      aiMessage(esc(e.message), 'hint bad');
    } finally {
      btnAnalyze.disabled = false;
      btnAnalyze.textContent = 'Analyse with AI';
    }
  }

  function renderAnalysis(a) {
    const label = { go: 'Go', caution: 'Caution', no_go: 'No-go' }[a.verdict];
    const list = (items, fn) => items.length ? `<ul>${items.map(fn).join('')}</ul>` : '<p class="hint">None.</p>';
    aiOut.innerHTML = `
      <p class="hint ai-stale" hidden>You changed inputs since this analysis. Run it again to update.</p>
      <div class="ai-verdict v-${a.verdict}">
        <span class="badge">${label}</span>
        <span class="score">${Math.round(a.score)}/100</span>
        <b>${esc(a.headline)}</b>
      </div>
      <p>${esc(a.summary)}</p>
      <p class="ai-profit">AI's realistic monthly profit once rented: <b class="${a.realistic_monthly_profit_eur >= 0 ? 'good' : 'bad'}">${fmt(a.realistic_monthly_profit_eur)}</b>
        <span class="hint inline">(calculator: ${last ? fmt(last.stabilisedMonthly.profit) : '–'})</span></p>
      ${a.input_checks.length ? `<h3>Inputs to check</h3>${list(a.input_checks, (c) => `<li><b>${esc(c.field)}:</b> ${esc(c.issue)} <i>→ ${esc(c.suggestion)}</i></li>`)}` : ''}
      <h3>Risks</h3>
      ${list(a.risks, (r) => `<li><span class="sev sev-${r.severity}">${r.severity}</span> <b>${esc(r.title)}:</b> ${esc(r.detail)}</li>`)}
      <h3>Strengths</h3>
      ${list(a.strengths, (s) => `<li>${esc(s)}</li>`)}
      <h3>Recommendations</h3>
      ${list(a.recommendations, (s) => `<li>${esc(s)}</li>`)}
    `;
  }
  btnAnalyze.addEventListener('click', runAnalysis);

  // ---------- events ----------
  form.addEventListener('input', markAiStale);
  roomsBody.addEventListener('input', markAiStale);
  form.addEventListener('input', (e) => {
    if (e.target.name === 'roomCount') syncRooms();
    if (e.target.name === 'lat' || e.target.name === 'lon') { /* manual coords */ }
    update();
  });
  form.addEventListener('change', update);
  form.addEventListener('submit', (e) => e.preventDefault());

  document.getElementById('btnReset').addEventListener('click', () => {
    try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ }
    location.reload();
  });

  document.getElementById('btnExport').addEventListener('click', () => {
    if (!last) return;
    const head = 'month,income,own_rent,running_costs,variable_costs,one_off,cash,cumulative\n';
    const rows = last.months.map((m) => [m.month, m.income, m.ownRent, m.fixed, m.variable, m.oneOff, m.cash, m.cumulative].map((v) => (+v).toFixed(2)).join(',')).join('\n');
    const blob = new Blob([head + rows], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'berlin-sublet-projection.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ---------- init ----------
  load();
  syncRooms();
  update();
  checkAi();
})();
