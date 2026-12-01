// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const R = require('../js/rules.js');

const base = {
  sizeM2: 80, kitchenM2: 8, coldRent: 1000, serviceCharges: 200, heating: 100,
  deposit: 3000, agentFee: 0, takeoverFee: 0, otherSetup: 0,
  apartmentFurnished: false, kitchenFurnished: false, furnitureSource: 'kleinanzeigen',
  renovationLevel: 'light', mode: 'rooms',
  rooms: [{ m2: 14 }, { m2: 14 }, { m2: 14 }],
  manualDistanceKm: 3, setupMonths: 1, occupancyPct: 100, years: 3,
  electricity: 90, internet: 40, payRundfunk: true, insurance: 15, cleaning: 0, otherMonthly: 0,
  platformFeePct: 0, maintenancePct: 0, replacementPctYear: 0, taxPct: 0,
  subletGrowthPct: 0, leaseGrowthPct: 0, costInflationPct: 0,
};

test('distance Alexanderplatz → Brandenburger Tor ≈ 2.3 km', () => {
  const d = R.distanceKm(R.PARAMS.center, { lat: 52.5163, lon: 13.3777 });
  assert.ok(d > 2.2 && d < 2.6, d);
});

test('zones by distance', () => {
  assert.strictEqual(R.zoneFor(3).id, 'A');
  assert.strictEqual(R.zoneFor(7).id, 'B');
  assert.strictEqual(R.zoneFor(10).id, 'C');
  assert.strictEqual(R.zoneFor(30).id, 'D');
});

test('room rent scales with size', () => {
  const z = R.zoneFor(3);
  assert.strictEqual(R.estimateRoomRent(z, 14), 760);
  assert.strictEqual(R.estimateRoomRent(z, 16), 790);
});

test('first month is empty, deposit counted in upfront', () => {
  const r = R.calculate(base);
  assert.strictEqual(r.months[0].income, 0);
  assert.ok(r.months[1].income > 0);
  assert.strictEqual(r.upfront.deposit, 3000);
  assert.strictEqual(r.upfront.setupRent, 1300);
  assert.strictEqual(r.income.grossMonthlyIncome, 760 * 3);
});

test('kitchen already furnished costs nothing', () => {
  const r = R.calculate({ ...base, kitchenFurnished: true });
  assert.strictEqual(r.upfront.kitchen, 0);
});

test('cumulative cash equals sum of monthly cash', () => {
  const r = R.calculate(base);
  const total = r.months.reduce((a, m) => a + m.cash, 0);
  assert.ok(Math.abs(total - r.months.at(-1).cumulative) < 1e-6);
  // monthly profit: 2280 income − 1300 rent − 90 − 40 − 18.36 − 15
  assert.ok(Math.abs(r.stabilisedMonthly.profit - 816.64) < 0.01);
});

test('deposit above 3 cold rents triggers warning', () => {
  const r = R.calculate({ ...base, deposit: 5000 });
  assert.ok(r.warnings.some((w) => w.text.includes('§551')));
});

test('break-even target is 6 months with kitchen, 9 without', () => {
  assert.strictEqual(R.calculate({ ...base, kitchenFurnished: true }).target.months, 6);
  assert.strictEqual(R.calculate({ ...base, kitchenFurnished: false }).target.months, 9);
});

test('spending list: free items cost nothing, transport always counts, bucket overrides estimate', () => {
  const spending = [
    { category: 'bedroom', item: 'Bed', qty: 1, unitPrice: 100, free: true, transport: 20 },
    { category: 'bedroom', item: 'Desk', qty: 2, unitPrice: 30, free: false, transport: 0 },
  ];
  const r = R.calculate({ ...base, spending });
  assert.strictEqual(r.upfront.furnishing, 20 + 60);
  assert.strictEqual(r.spending.savedFree, 100);
  assert.strictEqual(r.spending.sources.furnishing, 'list');
  assert.strictEqual(r.spending.sources.kitchen, 'estimate');
});

test('target gap closes when spending is cut by the gap', () => {
  const r = R.calculate({ ...base, kitchenFurnished: true, deposit: 0, otherSetup: 20000 });
  assert.ok(!r.target.met && r.target.gap > 0);
  const r2 = R.calculate({ ...base, kitchenFurnished: true, deposit: 0, otherSetup: 20000 - r.target.gap });
  assert.ok(r2.target.met, r2.target.positionAtTarget);
});

test('R14 floor plan: walk-through rooms and open kitchens are not lettable', () => {
  const plan = [
    { name: 'Living + open kitchen', type: 'living_kitchen', m2: 30, door: true },
    { name: 'Bedroom', type: 'bedroom', m2: 16, door: true, sublet: true },
    { name: 'Small room', type: 'bedroom', m2: 7, door: true, sublet: true },
    { name: 'Walk-through', type: 'bedroom', m2: 12, door: false, sublet: true },
    { name: 'Bath', type: 'bath', m2: 6 },
  ];
  const lay = R.analyseLayout({ plan });
  assert.equal(lay.lettableCount, 1);
  assert.equal(lay.perRoomPossible, false);
  assert.equal(lay.recommendedMode, 'whole');
  const r = R.calculate({ ...base, mode: 'rooms', plan });
  assert.equal(r.income.rooms.length, 1, 'only the private 16 m² room earns rent');
  assert.ok(r.warnings.some((w) => w.level === 'bad' && /does not work as a WG/.test(w.text)));
  const whole = R.calculate({ ...base, mode: 'whole', plan });
  assert.ok(!whole.warnings.some((w) => /does not work as a WG/.test(w.text)));
});

test('R14 floor plan: kitchen size comes from the plan when a kitchen row exists', () => {
  const plan = [
    { name: 'Room A', type: 'bedroom', m2: 14, door: true, sublet: true },
    { name: 'Room B', type: 'bedroom', m2: 12, door: true, sublet: true },
    { name: 'Kitchen', type: 'kitchen', m2: 11 },
  ];
  const r = R.calculate({ ...base, mode: 'rooms', plan, kitchenM2: 5 });
  assert.equal(r.areas.kitchenM2, 11);
  assert.equal(r.income.rooms.length, 2);
});
