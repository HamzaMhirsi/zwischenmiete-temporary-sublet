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

  let plan = [];   // every space from the floor plan: { name, type, m2, level, door, sublet, rent }
  let step = 1;
  let spending = [];
  let last = null;
  let lastAnalysis = null;
  let currentApt = '';

  // ---------- persistence (browser draft; apartments are saved as folders by the server) ----------
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ fields: readFields(), plan, step, spending, currentApt, aptName: document.getElementById('aptName').value })); } catch (e) { /* ignore */ }
  }
  function applyFields(fields) {
    Object.entries(fields || {}).forEach(([k, v]) => {
      const el = form.elements[k];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
    });
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!s) return;
      applyFields(s.fields);
      plan = s.plan || legacyPlan(s.rooms);
      step = s.step || 1;
      spending = s.spending || [];
      currentApt = s.currentApt || '';
      document.getElementById('aptName').value = s.aptName || '';
    } catch (e) { /* ignore */ }
  }

  function readFields() {
    const f = {};
    Array.from(form.elements).forEach((el) => {
      if (!el.name || (el.type === 'radio' && !el.checked)) return;
      f[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return f;
  }

  // ---------- floor plan (step 2) ----------
  const planBody = document.getElementById('planBody');
  const TYPES = Rules.PARAMS.roomTypes;
  // Older saved apartments only had a list of rooms to let.
  function legacyPlan(oldRooms) {
    return (oldRooms || []).map((r) => ({ name: r.name, type: /living|wohn/i.test(r.name || '') ? 'living' : 'bedroom', m2: r.m2, level: '', door: true, sublet: true, rent: r.rent ?? '' }));
  }
  function renderPlan() {
    const opts = (val) => Object.entries(TYPES).map(([k, t]) => `<option value="${k}"${k === val ? ' selected' : ''}>${t.label}</option>`).join('');
    planBody.innerHTML = plan.length ? plan.map((p, i) => `<tr data-i="${i}">
        <td><input data-k="name" value="${esc(p.name || '')}" aria-label="Space name" size="14"></td>
        <td><select data-k="type" aria-label="Type">${opts(p.type)}</select></td>
        <td class="num-c"><input data-k="m2" type="number" min="0" step="0.5" value="${esc(p.m2 ?? '')}" aria-label="Size m²"></td>
        <td class="num-c"><input data-k="level" value="${esc(p.level || '')}" placeholder="EG" aria-label="Floor" size="4"></td>
        <td class="c"><input data-k="door" type="checkbox" ${p.door !== false ? 'checked' : ''} aria-label="Own door"></td>
        <td class="c"><input data-k="sublet" type="checkbox" ${p.sublet ? 'checked' : ''} ${TYPES[p.type]?.lettable ? '' : 'disabled'} aria-label="Let as room"></td>
        <td class="st" data-st="${i}"></td>
        <td><button type="button" class="del" data-del="${i}" aria-label="Delete space">✕</button></td>
      </tr>`).join('')
      : '<tr><td colspan="8" class="hint">No spaces yet. Click "Start from the listing" for a first draft, then correct it against the floor plan.</td></tr>';
  }
  planBody.addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-i]'); const k = e.target.dataset.k;
    if (!tr || !k) return;
    const p = plan[+tr.dataset.i];
    p[k] = e.target.type === 'checkbox' ? e.target.checked : (e.target.type === 'number' ? (e.target.value === '' ? '' : +e.target.value) : e.target.value);
    if (k === 'type') {
      if (!TYPES[p.type].lettable) p.sublet = false; else if (p.type === 'bedroom') p.sublet = true;
      renderPlan();
    }
    update();
  });
  planBody.addEventListener('click', (e) => {
    const d = e.target.dataset.del;
    if (d == null) return;
    plan.splice(+d, 1); renderPlan(); update();
  });
  document.getElementById('btnPlanAdd').addEventListener('click', () => {
    plan.push({ name: '', type: 'bedroom', m2: 12, level: '', door: true, sublet: true, rent: '' });
    renderPlan(); update();
    planBody.querySelector('tr:last-child input[data-k="name"]')?.focus();
  });
  // First draft from "Zimmer" and m²: a living room, the bedrooms, kitchen, bath and hallway.
  document.getElementById('btnPlanGenerate').addEventListener('click', () => {
    if (plan.length && !confirm('Replace the current floor plan with a draft from the listing?')) return;
    const size = +form.elements.sizeM2.value || 60;
    const zimmer = Math.max(1, +form.elements.roomCount.value || 1);
    const full = Math.floor(zimmer); const half = zimmer - full >= 0.5;
    // Kitchen, bath and hallway first; the rest is shared out, the living room getting 1.4 shares.
    const kitchen = 8; const bath = 5; const hall = Math.round(size * 0.1);
    const halfM2 = half ? 7 : 0;
    const share = Math.max(0, size - kitchen - bath - hall - halfM2) / (full - 1 + 1.4);
    const r1 = (n) => Math.round(n * 2) / 2;
    const draft = [{ name: 'Living room', type: 'living', m2: r1(share * 1.4), level: '', door: true, sublet: false, rent: '' }];
    for (let i = 1; i < full; i++) draft.push({ name: `Bedroom ${i}`, type: 'bedroom', m2: r1(share), level: '', door: true, sublet: true, rent: '' });
    if (half) draft.push({ name: 'Half room', type: 'bedroom', m2: halfM2, level: '', door: true, sublet: false, rent: '' });
    draft.push({ name: 'Kitchen', type: 'kitchen', m2: kitchen, level: '', door: true, sublet: false, rent: '' });
    draft.push({ name: 'Bathroom', type: 'bath', m2: bath, level: '', door: true, sublet: false, rent: '' });
    const used = draft.reduce((s, p) => s + p.m2, 0);
    if (size - used > 1) draft.push({ name: 'Hallway', type: 'hall', m2: Math.round((size - used) * 10) / 10, level: '', door: true, sublet: false, rent: '' });
    plan = draft; renderPlan(); update();
  });

  // ---------- rents (step 5) ----------
  function renderRents() {
    const lay = last ? last.layout : Rules.analyseLayout(buildInput());
    const let_ = lay.spaces.map((p, i) => ({ p, i })).filter(({ p }) => p.lettable && p.sublet);
    roomsBody.innerHTML = let_.length ? let_.map(({ p, i }) => `<tr>
        <td>${esc(p.name)}</td><td>${esc(p.m2)} m²</td>
        <td><input data-rent="${i}" type="number" min="0" value="${esc(plan[i]?.rent ?? '')}" placeholder="market" aria-label="${esc(p.name)} rent"></td>
        <td class="est" data-est="${esc(p.name)}">–</td></tr>`).join('')
      : '<tr><td colspan="4" class="hint">No rooms are marked "Let as room" in the floor plan.</td></tr>';
  }
  roomsBody.addEventListener('input', (e) => {
    const i = e.target.dataset.rent;
    if (i == null || !plan[+i]) return;
    plan[+i].rent = e.target.value;
    update();
  });

  // ---------- spending list ----------
  const spBody = document.getElementById('spBody');
  const spSummary = document.getElementById('spSummary');
  const CATS = Rules.PARAMS.spendingCategories;
  const STATUSES = ['planned', 'found', 'bought'];

  function spRow(it, i) {
    const opts = (list, val) => list.map(([v, l]) => `<option value="${v}"${v === val ? ' selected' : ''}>${l}</option>`).join('');
    const total = (it.free ? 0 : (+it.qty || 0) * (+it.unitPrice || 0)) + (+it.transport || 0);
    return `<tr data-i="${i}" class="${it.free ? 'is-free' : ''}">
      <td><select data-k="category" aria-label="Category">${opts(Object.entries(CATS).map(([k, c]) => [k, c.label]), it.category)}</select></td>
      <td><input data-k="room" value="${esc(it.room || '')}" aria-label="Room" size="8"></td>
      <td><input data-k="item" value="${esc(it.item || '')}" aria-label="Item" size="18"></td>
      <td class="qty"><input data-k="qty" type="number" min="0" step="1" value="${esc(it.qty ?? 1)}" aria-label="Quantity"></td>
      <td class="num-c"><input data-k="unitPrice" type="number" min="0" step="1" value="${esc(it.unitPrice ?? 0)}" aria-label="Price each"></td>
      <td><input data-k="free" type="checkbox" ${it.free ? 'checked' : ''} aria-label="Found for free"></td>
      <td class="num-c"><input data-k="transport" type="number" min="0" step="1" value="${esc(it.transport ?? 0)}" aria-label="Transport cost"></td>
      <td><select data-k="status" aria-label="Status">${opts(STATUSES.map((x) => [x, x]), it.status)}</select></td>
      <td><input data-k="link" value="${esc(it.link || '')}" placeholder="kleinanzeigen.de/…" aria-label="Link or notes" size="14"></td>
      <td class="tot">${fmt(total)}</td>
      <td><button type="button" class="del" data-del="${i}" aria-label="Delete item">✕</button></td>
    </tr>`;
  }
  function renderSpending() {
    spBody.innerHTML = spending.length ? spending.map(spRow).join('') : '<tr><td colspan="11" class="hint">No items yet: the €/m² estimates are used. Click "Fill with starter list" to begin.</td></tr>';
  }
  function renderSpendingSummary(r) {
    const s = r.spending;
    const part = (k, label) => `<div>${label}<b>${fmt(r.upfront[k])}</b><span class="src">${s.sources[k] === 'list' ? 'from list' : `estimate (€/m²)`}</span></div>`;
    spSummary.innerHTML = part('furnishing', 'Furniture') + part('kitchen', 'Kitchen') + part('renovation', 'Renovation') + part('other', 'Other / transport') +
      `<div>Transport in list<b>${fmt(s.transport)}</b></div><div>Saved with free finds<b class="good">${fmt(s.savedFree)}</b></div>`;
  }
  spBody.addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-i]'); const k = e.target.dataset.k;
    if (!tr || !k) return;
    const it = spending[+tr.dataset.i];
    it[k] = e.target.type === 'checkbox' ? e.target.checked : (e.target.type === 'number' ? (e.target.value === '' ? 0 : +e.target.value) : e.target.value);
    if (k === 'free') tr.classList.toggle('is-free', it.free);
    tr.querySelector('.tot').textContent = fmt((it.free ? 0 : (+it.qty || 0) * (+it.unitPrice || 0)) + (+it.transport || 0));
     update();
  });
  spBody.addEventListener('click', (e) => {
    const d = e.target.dataset.del;
    if (d == null) return;
    spending.splice(+d, 1); renderSpending(); update();
  });
  document.getElementById('btnSpAdd').addEventListener('click', () => {
    spending.push({ category: 'bedroom', room: '', item: '', qty: 1, unitPrice: 0, free: false, transport: 0, status: 'planned', link: '', notes: '' });
    renderSpending(); update();
    spBody.querySelector('tr:last-child input[data-k="item"]')?.focus();
  });
  document.getElementById('btnSpTemplate').addEventListener('click', () => {
    if (spending.length && !confirm('Add the starter list to the existing items?')) return;
    spending = spending.concat(Rules.generateSpendingTemplate(buildInput()));
    renderSpending(); update();
  });
  document.getElementById('btnSpClear').addEventListener('click', () => {
    if (!spending.length || !confirm(`Remove all ${spending.length} items from the list?`)) return;
    spending = []; renderSpending(); update();
  });

  // ---------- saved apartments (folders under data/apartments/) ----------
  const aptSelect = document.getElementById('aptSelect');
  const aptName = document.getElementById('aptName');
  const aptStatus = document.getElementById('aptStatus');
  let serverOk = false;

  async function refreshApts() {
    try {
      const list = await (await fetch('api/apartments')).json();
      serverOk = true;
      aptSelect.innerHTML = '<option value="">— open a saved apartment —</option>' +
        list.map((a) => `<option value="${esc(a.slug)}"${a.slug === currentApt ? ' selected' : ''}>${esc(a.name)}</option>`).join('');
    } catch (e) {
      serverOk = false;
      aptStatus.textContent = 'Saving needs the local server (npm start).';
    }
  }
  async function openApt(slug) {
    if (!slug) return;
    try {
      const res = await fetch('api/apartments/' + encodeURIComponent(slug));
      const a = await res.json();
      if (!res.ok) throw new Error(a.error);
      form.reset();
      applyFields(a.fields);
      plan = (a.plan && a.plan.length) ? a.plan : legacyPlan(a.rooms); spending = a.spending || [];
      aiNotes.value = a.notes || '';
      currentApt = a.slug; aptName.value = a.name;
      renderPlan(); renderSpending(); update(); renderRents(); goTo(1);
      if (a.analysis) { renderAnalysis(a.analysis); aiInputSnapshot = JSON.stringify(buildInput()); }
      else { lastAnalysis = null; checkAi(); }
      aptStatus.textContent = `Opened data/apartments/${a.slug} (saved ${new Date(a.savedAt).toLocaleString('de-DE')}).`;
    } catch (e) { aptStatus.textContent = 'Could not open: ' + e.message; }
  }
  async function saveApt() {
    const name = aptName.value.trim();
    if (!name) { aptStatus.textContent = 'Type a name for this apartment first.'; aptName.focus(); return; }
    try {
      const res = await fetch('api/apartments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, fields: readFields(), plan, spending, notes: aiNotes.value, analysis: lastAnalysis }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      currentApt = data.slug;
      await refreshApts();
      aptStatus.textContent = `Saved to ${data.folder}/ at ${new Date(data.savedAt).toLocaleTimeString('de-DE')}.`;
      save();
    } catch (e) { aptStatus.textContent = 'Could not save: ' + e.message; }
  }
  aptSelect.addEventListener('change', () => openApt(aptSelect.value));
  document.getElementById('btnSaveApt').addEventListener('click', saveApt);
  aptName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveApt(); } });
  document.getElementById('btnNewApt').addEventListener('click', () => {
    currentApt = ''; aptName.value = ''; aptSelect.value = ''; spending = []; plan = []; renderPlan(); lastAnalysis = null; aiInputSnapshot = null;
    aiNotes.value = ''; renderSpending(); update(); checkAi();
    goTo(1); aptStatus.textContent = 'New apartment: go through the steps, give it a name and click Save. Costs and settings are kept as a starting point; the floor plan and spending list are cleared.';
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
    // The floor plan decides whether a WG is possible at all.
    const lay = Rules.analyseLayout({ plan });
    const roomsRadio = form.querySelector('input[name="mode"][value="rooms"]');
    const blocked = plan.length > 0 && !lay.perRoomPossible;
    roomsRadio.disabled = blocked;
    document.getElementById('modeRoomsOpt').classList.toggle('disabled', blocked);
    document.getElementById('modeRoomsHint').textContent = blocked
      ? `Not possible with this floor plan: it has ${lay.lettableCount} private room${lay.lettableCount === 1 ? '' : 's'}, a WG needs at least 2.`
      : `Each private room to its own tenant (${lay.lettableCount || 'no'} private rooms in the plan).`;
    if (blocked && roomsRadio.checked) form.querySelector('input[name="mode"][value="whole"]').checked = true;
    const kIn = form.elements.kitchenM2;
    if (lay.kitchenM2FromPlan != null) { kIn.value = lay.kitchenM2FromPlan; kIn.readOnly = true; }
    else kIn.readOnly = false;
    document.getElementById('kitchenM2Hint').textContent = lay.kitchenM2FromPlan != null
      ? 'Taken from the kitchen in the floor plan.'
      : (lay.openKitchen ? 'Open kitchen: enter the size of the kitchen corner.' : 'No kitchen in the floor plan yet: enter its size here.');
    const whole = form.elements.mode.value === 'whole';
    document.getElementById('wholeRentWrap').hidden = !whole;
    document.getElementById('roomsTable').hidden = whole;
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
    return Object.assign(f, { plan: plan.map((p) => ({ ...p })), spending });
  }

  function update() {
    syncPlaceholders();
    const r = Rules.calculate(buildInput());
    last = r;
    r.income.rooms.forEach((room) => {
      const td = roomsBody.querySelector(`[data-est="${CSS.escape(room.name)}"]`);
      if (td) td.textContent = fmt(room.estimate);
    });
    renderLayout(r);
    renderLive(r);
    render(r);
    renderSpendingSummary(r);
    save();
  }

  function renderLayout(r) {
    const lay = r.layout;
    lay.spaces.forEach((p, i) => {
      const td = planBody.querySelector(`[data-st="${i}"]`);
      if (td) td.innerHTML = p.lettable ? '<span class="good">✓ private room</span>' : `<span class="hint inline">${esc(p.reason)}</span>`;
    });
    const box = document.getElementById('layoutBox');
    if (!lay.spaces.length) { box.innerHTML = ''; return; }
    const floors = lay.levels.length > 1 ? ` on ${lay.levels.length} floors (${lay.levels.map(esc).join(', ')})` : '';
    box.className = 'layout-box ' + (lay.perRoomPossible ? 'ok' : 'whole');
    box.innerHTML = `<b>${lay.spaces.length} spaces, ${Math.round(lay.planM2)} m²${floors}.</b> ` +
      `${lay.lettableCount} private room${lay.lettableCount === 1 ? ' with its own door' : 's with their own door'}${lay.openKitchen ? ', open kitchen' : ''}. ` +
      (lay.perRoomPossible
        ? `Both models are possible: whole apartment, or per room with up to ${lay.lettableCount} tenants.`
        : 'This layout only works as a <b>whole apartment</b>.');
  }

  function renderLive(r) {
    const live = document.getElementById('wizLive');
    const wr = r.opex.warmRent;
    document.getElementById('warmRentHint').textContent = wr ? `Warm rent (what you pay each month): ${fmt(wr)}.` : '';
    if (step === 7) { live.innerHTML = ''; return; }
    live.innerHTML = `<span>Upfront <b>${fmt(r.upfront.totalCash)}</b></span><span>Profit <b class="${r.stabilisedMonthly.profit >= 0 ? 'good' : 'bad'}">${fmt(r.stabilisedMonthly.profit)}/mo</b></span>` +
      `<span>Goal ${r.target.months} mo: <b class="${r.target.met ? 'good' : 'bad'}">${r.target.met ? 'met' : fmt(r.target.gap) + ' short'}</b></span>`;
  }

  // ---------- wizard ----------
  const steps = Array.from(document.querySelectorAll('.step'));
  const stepper = document.getElementById('stepper');
  const btnBack = document.getElementById('btnBack');
  const btnNext = document.getElementById('btnNext');
  stepper.innerHTML = steps.map((s) => `<button type="button" class="st-btn" data-go="${s.dataset.step}"><span class="st-n">${s.dataset.step}</span><span class="st-t">${s.dataset.title}</span></button>`).join('');
  function goTo(n) {
    step = Math.max(1, Math.min(steps.length, n));
    steps.forEach((s) => { s.hidden = +s.dataset.step !== step; });
    stepper.querySelectorAll('.st-btn').forEach((b) => {
      const k = +b.dataset.go;
      b.classList.toggle('active', k === step);
      b.classList.toggle('done', k < step);
      b.setAttribute('aria-current', k === step ? 'step' : 'false');
    });
    btnBack.style.visibility = step === 1 ? 'hidden' : 'visible';
    btnNext.textContent = step === steps.length - 1 ? 'See results →' : 'Next →';
    btnNext.hidden = step === steps.length;
    if (step === 5) renderRents();
    if (last) renderLive(last);
    if (last && step === 5) update();
    save();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  stepper.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) goTo(+b.dataset.go); });
  btnBack.addEventListener('click', () => goTo(step - 1));
  btnNext.addEventListener('click', () => goTo(step + 1));

  function kpi(label, value, note, cls = '') {
    return `<div class="kpi ${cls}"><div class="kpi-l">${label}</div><div class="kpi-v">${value}</div>${note ? `<div class="kpi-n">${note}</div>` : ''}</div>`;
  }
  const monthLabel = (m) => m == null ? 'not within horizon' : `month ${m} (${(m / 12).toFixed(1)} yrs)`;

  function render(r) {
    document.getElementById('rentLead').innerHTML = r.income.rooms.length
      ? `Per room (WG): ${r.income.rooms.length} room${r.income.rooms.length === 1 ? '' : 's'} let. Leave a rent empty to use the market estimate for ${esc(r.location.zone.name.toLowerCase())}, ${r.location.km.toFixed(1)} km from the center.`
      : `Whole apartment, furnished. Leave it empty to use the market estimate: ${fmt(Rules.estimateApartmentRent(r.location.zone, r.areas.sizeM2))}/month for ${r.areas.sizeM2} m² at ${r.location.km.toFixed(1)} km from the center.`;
    const y1 = r.yearly[0];
    const lastY = r.yearly[r.yearly.length - 1];
    const sm = r.stabilisedMonthly;
    const pos = (n) => (n >= 0 ? 'good' : 'bad');

    const upRows = [
      ['Deposit (Kaution), refundable', r.upfront.deposit],
      ['Agent fee', r.upfront.agentFee],
      ['Furniture takeover (Ablöse)', r.upfront.takeoverFee],
      [`Furnishing rooms + common areas (${r.spending.sources.furnishing === 'list' ? 'list' : 'estimate'})`, r.upfront.furnishing],
      [`Kitchen (${r.spending.sources.kitchen === 'list' ? 'list' : 'estimate'})`, r.upfront.kitchen],
      [`Renovation (${r.spending.sources.renovation === 'list' ? 'list' : 'estimate'})`, r.upfront.renovation],
      [`Other / transport (${r.spending.sources.other === 'list' ? 'list' : 'estimate'})`, r.upfront.other],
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
          ${kpi(`Goal: break even in ${r.target.months} months`, r.target.met ? 'Goal met ✓' : `${fmt(r.target.gap)} short`,
            r.target.met ? `${fmt(r.target.positionAtTarget)} ahead after month ${r.target.months}` : (r.target.maxSpendingForTarget > 0 ? `cut spending to ${fmt(r.target.maxSpendingForTarget)} or +${fmt(r.target.extraRentPerMonth)}/month rent` : `needs +${fmt(r.target.extraRentPerMonth)}/month rent; cutting spending is not enough`),
            'target ' + (r.target.met ? 'good' : 'bad'))}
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
  const btnAnalyzeMarket = document.getElementById('btnAnalyzeMarket');
  const aiButtons = [btnAnalyze, btnAnalyzeMarket];
  let aiInputSnapshot = null;

  try { aiNotes.value = localStorage.getItem(STORE + '-notes') || ''; } catch (e) { /* ignore */ }
  aiNotes.addEventListener('input', () => { try { localStorage.setItem(STORE + '-notes', aiNotes.value); } catch (e) { /* ignore */ } });

  function aiMessage(html, cls = 'hint') { aiOut.innerHTML = `<p class="${cls}">${html}</p>`; }

  async function checkAi() {
    try {
      const s = await (await fetch('api/status')).json();
      aiButtons.forEach((b) => { b.disabled = !s.ai; });
      aiMessage(s.ai
        ? `Ready. <b>Analyse with AI</b> reviews your inputs and results, checks for unrealistic numbers and flags risks, including German rental law. <b>Market only</b> leaves the legal side out and gives hard market prices and the money you could really make. Each analysis is a paid API call (about €0.15).`
        : 'AI is off: add your <code>OPENROUTER_API_KEY</code> (or <code>ANTHROPIC_API_KEY</code>) to the <code>.env</code> file, then restart the server (<code>npm start</code>).');
    } catch (e) {
      aiButtons.forEach((b) => { b.disabled = true; });
      aiMessage('AI needs the local server: run <code>npm start</code> and open http://localhost:8765.');
    }
  }

  function markAiStale() {
    if (aiInputSnapshot && aiInputSnapshot !== JSON.stringify(buildInput())) {
      aiOut.querySelector('.ai-stale')?.removeAttribute('hidden');
    }
  }

  // Progress while the AI works (usually 60–90 s). The bar is time-based: the API does not report progress.
  const EXPECTED_S = 75;
  const reviewStages = (mode) => [
    [0, 'Sending your numbers and floor plan'],
    [4, mode === 'market' ? 'Checking market prices for this area' : 'Checking your inputs for mistakes'],
    [25, mode === 'market' ? 'Estimating rents, costs and profit' : 'Judging the business case and the risks'],
    [55, 'Writing the answer'],
  ];
  // Time-based progress bar in `box`. Returns { stop, phase(stages, expectedSeconds, from%, to%) }.
  function showProgress(box, onCancel, note = 'Usually takes 1–1½ minutes. You can keep working on the other steps.') {
    let t0 = Date.now(); let stages = reviewStages('full'); let expected = EXPECTED_S; let from = 0; let to = 96;
    box.innerHTML = `<div class="ai-progress" role="status">
        <div class="ai-progress-top"><b class="p-stage"></b><span class="p-time hint inline"></span></div>
        <div class="bar"><div class="bar-fill"></div></div>
        <div class="ai-progress-bottom"><span class="hint inline">${note}</span>
          <button type="button" class="ghost small p-cancel">Cancel</button></div>
      </div>`;
    box.querySelector('.p-cancel').addEventListener('click', onCancel);
    const start = Date.now();
    const tick = () => {
      const s = (Date.now() - t0) / 1000;
      const pct = from + (to - from) * (1 - Math.exp(-s / (expected / 2.2)));
      const all = (Date.now() - start) / 1000;
      const st = s > expected + 15 ? 'Taking longer than usual, still working' : stages.filter(([at]) => s >= at).pop()[1];
      const bar = box.querySelector('.bar-fill'); if (!bar) return;
      bar.style.width = pct.toFixed(1) + '%';
      box.querySelector('.p-stage').textContent = st + '…';
      box.querySelector('.p-time').textContent = `${Math.floor(all / 60)}:${String(Math.floor(all % 60)).padStart(2, '0')}`;
    };
    tick();
    const id = setInterval(tick, 500);
    return {
      stop: () => clearInterval(id),
      phase: (st, exp, f, t) => { stages = st; expected = exp; from = f; to = t; t0 = Date.now(); tick(); },
    };
  }

  async function runAnalysis(mode) {
    const input = buildInput();
    const btn = mode === 'market' ? btnAnalyzeMarket : btnAnalyze;
    const label = btn.textContent;
    aiButtons.forEach((b) => { b.disabled = true; });
    btn.textContent = 'Analysing…';
    const ctrl = new AbortController();
    const prog = showProgress(aiOut, () => ctrl.abort());
    prog.phase(reviewStages(mode), EXPECTED_S, 0, 96);
    const stopProgress = prog.stop;
    try {
      const res = await fetch('api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, notes: aiNotes.value, mode }), signal: ctrl.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      aiInputSnapshot = JSON.stringify(input);
      renderAnalysis(data.analysis);
    } catch (e) {
      aiMessage(e.name === 'AbortError' ? 'Analysis cancelled. Nothing was saved.' : esc(e.message), 'hint bad');
    } finally {
      stopProgress();
      aiButtons.forEach((b) => { b.disabled = false; });
      btn.textContent = label;
    }
  }

  function renderAnalysis(a, target = aiOut) {
    lastAnalysis = a;
    const label = { go: 'Go', caution: 'Caution', no_go: 'No-go' }[a.verdict];
    const list = (items, fn) => items.length ? `<ul>${items.map(fn).join('')}</ul>` : '<p class="hint">None.</p>';
    const market = a.mode === 'market';
    const prices = a.price_estimates || [];
    target.innerHTML = `
      <p class="hint ai-stale" hidden>You changed inputs since this analysis. Run it again to update.</p>
      ${market ? '<p class="ai-mode">Market only: legal limits (Mietpreisbremse, landlord permission) were left out. Check them separately before you sign.</p>' : ''}
      <div class="ai-verdict v-${a.verdict}">
        <span class="badge">${label}</span>
        <span class="score">${Math.round(a.score)}/100</span>
        <b>${esc(a.headline)}</b>
      </div>
      <p>${esc(a.summary)}</p>
      <p class="ai-profit">AI's realistic monthly profit once rented${market ? ' (market prices)' : ''}: <b class="${a.realistic_monthly_profit_eur >= 0 ? 'good' : 'bad'}">${fmt(a.realistic_monthly_profit_eur)}</b>
        <span class="hint inline">(calculator: ${last ? fmt(last.stabilisedMonthly.profit) : '–'})</span></p>
      ${prices.length ? `<h3>Price estimates</h3><div class="scroll"><table class="num lines prices"><thead><tr><th>Item</th><th>Low</th><th>Typical</th><th>High</th></tr></thead><tbody>${prices.map((p) => `<tr><td><b>${esc(p.item)}</b>${p.note ? `<div class="hint">${esc(p.note)}</div>` : ''}</td><td>${fmt(p.low_eur)}</td><td><b>${fmt(p.typical_eur)}</b></td><td>${fmt(p.high_eur)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${a.input_checks.length ? `<h3>Inputs to check</h3>${list(a.input_checks, (c) => `<li><b>${esc(c.field)}:</b> ${esc(c.issue)} <i>→ ${esc(c.suggestion)}</i></li>`)}` : ''}
      <h3>Risks</h3>
      ${list(a.risks, (r) => `<li><span class="sev sev-${r.severity}">${r.severity}</span> <b>${esc(r.title)}:</b> ${esc(r.detail)}</li>`)}
      <h3>Strengths</h3>
      ${list(a.strengths, (s) => `<li>${esc(s)}</li>`)}
      <h3>Recommendations</h3>
      ${list(a.recommendations, (s) => `<li>${esc(s)}</li>`)}
    `;
  }
  btnAnalyze.addEventListener('click', () => runAnalysis('full'));
  btnAnalyzeMarket.addEventListener('click', () => runAnalysis('market'));

  // ---------- side panel: full analysis from a listing link ----------
  const drawer = document.getElementById('aiDrawer');
  const btnDrawer = document.getElementById('btnDrawer');
  const linkUrl = document.getElementById('linkUrl');
  const linkProgress = document.getElementById('linkProgress');
  const linkFacts = document.getElementById('linkFacts');
  const linkOut = document.getElementById('linkOut');
  const btnLinkRun = document.getElementById('btnLinkRun');
  function openDrawer(open) {
    drawer.hidden = !open;
    btnDrawer.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('drawer-open', open);
    if (open) { if (!linkUrl.value) linkUrl.value = form.elements.listingUrl.value || ''; linkUrl.focus(); }
  }
  btnDrawer.addEventListener('click', () => openDrawer(drawer.hidden));
  document.getElementById('btnDrawerClose').addEventListener('click', () => openDrawer(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) openDrawer(false); });
  linkUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runLinkAnalysis(); } });

  // Put the extracted listing into the wizard as a new apartment.
  async function applyListing(L, url) {
    const set = (name, v) => { const el = form.elements[name]; if (!el) return; if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? ''; };
    currentApt = ''; aptSelect.value = ''; spending = []; renderSpending();
    set('listingUrl', url); set('address', L.address); set('lat', ''); set('lon', ''); set('manualDistanceKm', '');
    set('sizeM2', L.size_m2); set('roomCount', L.rooms_listed);
    set('coldRent', L.cold_rent); set('serviceCharges', L.service_charges); set('heating', L.heating);
    set('deposit', L.deposit); set('agentFee', L.agent_fee); set('takeoverFee', 0);
    set('kitchenFurnished', L.kitchen_fitted); set('apartmentFurnished', L.furnished); set('renovationLevel', L.renovation_level);
    set('wholeRentOverride', '');
    plan = L.plan.map((p) => ({ name: p.name, type: p.type, m2: p.m2, level: p.level, door: p.door, sublet: (p.type === 'bedroom' || p.type === 'living') && p.door, rent: '' }));
    const lay = Rules.analyseLayout({ plan });
    form.querySelector(`input[name="mode"][value="${lay.perRoomPossible ? 'rooms' : 'whole'}"]`).checked = true;
    if (!aptName.value.trim() || document.getElementById('linkSave').checked) aptName.value = L.title;
    aiNotes.value = [`Listing: ${url}`, L.landlord && `Landlord: ${L.landlord}`, L.available_from && `Available from: ${L.available_from}`,
      L.summary, `Layout: ${L.layout_notes}`, L.uncertain.length ? `Uncertain: ${L.uncertain.join('; ')}` : ''].filter(Boolean).join('\n');
    renderPlan();
    if (L.address) await geocode();
    update();
  }

  function renderFacts(L, info) {
    const lay = last.layout;
    linkFacts.innerHTML = `<div class="facts">
      <h3>${esc(L.title)}</h3>
      <p class="hint">${esc(L.address || 'No address found')}${L.landlord ? ' · ' + esc(L.landlord) : ''} · ${info.imagesRead} photo(s) read${L.floor_plan_found ? ', floor plan found ✓' : ', <b>no floor plan found</b>: the layout is a guess'}</p>
      <div class="sp-summary">
        <div>Size<b>${L.size_m2} m² · ${L.rooms_listed} Zi</b></div>
        <div>Warm rent<b>${fmt(L.cold_rent + L.service_charges + L.heating)}</b></div>
        <div>Deposit<b>${fmt(L.deposit)}</b></div>
        <div>Model<b>${lay.perRoomPossible ? 'Per room possible' : 'Whole apartment'}</b></div>
      </div>
      <table class="num lines plan-mini"><thead><tr><th>Space</th><th>m²</th><th>Floor</th><th>Private room?</th></tr></thead><tbody>
        ${lay.spaces.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.m2}</td><td>${esc(p.level)}</td><td>${p.lettable ? '<span class="good">yes</span>' : esc(p.reason)}</td></tr>`).join('')}
      </tbody></table>
      <p class="hint">${esc(L.layout_notes)}</p>
      ${L.uncertain.length ? `<p class="hint"><b>Guessed:</b> ${L.uncertain.map(esc).join('; ')}</p>` : ''}
      <p class="hint">Filled into the steps. <a href="#" data-go-step="2">Check the floor plan</a> · <a href="#" data-go-step="7">See the results</a></p>
    </div>`;
  }
  linkFacts.addEventListener('click', (e) => { const g = e.target.dataset.goStep; if (g) { e.preventDefault(); goTo(+g); } });

  async function runLinkAnalysis() {
    const url = linkUrl.value.trim();
    if (!/^https?:\/\//i.test(url)) { linkOut.innerHTML = '<p class="hint bad">Paste the full link, starting with https://</p>'; return; }
    const mode = document.getElementById('linkMode').value;
    const ctrl = new AbortController();
    btnLinkRun.disabled = true; aiButtons.forEach((b) => { b.disabled = true; });
    linkFacts.innerHTML = ''; linkOut.innerHTML = '';
    const prog = showProgress(linkProgress, () => ctrl.abort(), 'Usually 1½–2½ minutes in total.');
    try {
      prog.phase([[0, 'Opening the listing page'], [5, 'Reading the photos and floor plan'], [20, 'Extracting rents, sizes and rooms']], 45, 0, 40);
      const res1 = await fetch('api/listing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: ctrl.signal });
      const info = await res1.json();
      if (!res1.ok) throw new Error(info.error || `Error ${res1.status}`);
      prog.phase([[0, 'Filling in the steps and finding the address']], 4, 40, 45);
      await applyListing(info.listing, info.url);
      renderFacts(info.listing, info);
      goTo(7);
      prog.phase(reviewStages(mode), EXPECTED_S, 45, 97);
      const input = buildInput();
      const res2 = await fetch('api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, notes: aiNotes.value, mode }), signal: ctrl.signal });
      const data = await res2.json();
      if (!res2.ok) throw new Error(data.error || `Error ${res2.status}`);
      aiInputSnapshot = JSON.stringify(input);
      renderAnalysis(data.analysis, linkOut);
      renderAnalysis(data.analysis, aiOut);
      if (document.getElementById('linkSave').checked) await saveApt();
      linkProgress.innerHTML = `<p class="hint good">Done.${document.getElementById('linkSave').checked ? ' ' + esc(aptStatus.textContent) : ''}</p>`;
    } catch (e) {
      linkProgress.innerHTML = `<p class="hint bad">${e.name === 'AbortError' ? 'Cancelled.' : esc(e.message)}</p>`;
    } finally {
      prog.stop();
      btnLinkRun.disabled = false; aiButtons.forEach((b) => { b.disabled = false; });
    }
  }
  btnLinkRun.addEventListener('click', runLinkAnalysis);

  // ---------- events ----------
  form.addEventListener('input', markAiStale);
  roomsBody.addEventListener('input', markAiStale);
  planBody.addEventListener('input', markAiStale);
  spBody.addEventListener('input', markAiStale);
  form.addEventListener('input', (e) => {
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
  renderPlan();
  renderSpending();
  update();
  goTo(step);
  checkAi();
  refreshApts();
})();
