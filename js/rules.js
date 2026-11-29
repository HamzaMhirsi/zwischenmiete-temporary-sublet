/**
 * Berlin Sublet Investment — Rules as Code
 * ----------------------------------------
 * Every business / legal assumption lives here as a named, documented rule.
 * The UI never computes money itself: it collects inputs, calls
 * `Rules.calculate(input)`, and renders the result (including a `trace`
 * that explains which rule produced which number).
 *
 * All defaults in PARAMS are ROUGH 2025/2026 ESTIMATES for Berlin and can be
 * overridden from the UI. They are not legal or tax advice.
 *
 * Works in the browser (window.Rules) and in Node (module.exports) for tests.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------
  // PARAMETERS (edit these to change the model's default assumptions)
  // ---------------------------------------------------------------------------
  const PARAMS = {
    // Reference point for "the center of Berlin".
    center: { lat: 52.5219, lon: 13.4132, name: 'Alexanderplatz (Berlin Mitte)' },

    // Location zones by straight-line distance to the center.
    // roomRent      = typical furnished WG room (~14 m²), all-inclusive, €/month
    // apartmentPerM2 = typical furnished whole apartment (mid-term), warm, €/m²/month
    // mietspiegel   = rough local reference cold rent (ortsübliche Vergleichsmiete), €/m²
    zones: [
      { id: 'A', name: 'Inner city (inside the S-Bahn ring)', maxKm: 5,        roomRent: 760, apartmentPerM2: 28, mietspiegel: 9.5 },
      { id: 'B', name: 'Ring edge / inner outskirts',          maxKm: 8,        roomRent: 680, apartmentPerM2: 24, mietspiegel: 8.5 },
      { id: 'C', name: 'Outer districts',                       maxKm: 13,       roomRent: 600, apartmentPerM2: 20, mietspiegel: 7.8 },
      { id: 'D', name: 'Periphery',                             maxKm: Infinity, roomRent: 530, apartmentPerM2: 17, mietspiegel: 7.0 },
    ],
    referenceRoomM2: 14,      // room size the zone roomRent refers to
    rentPerExtraM2: 15,       // €/month added (or removed) per m² above (below) reference
    outsideBerlinKm: 22,      // further than this → probably not Berlin

    // Furnishing costs in €/m², by source.
    furnishingSources: {
      new:           { label: 'All new (IKEA etc.)', room: 90, common: 60, kitchen: 900 },
      mix:           { label: 'Mix new + used',      room: 60, common: 40, kitchen: 550 },
      kleinanzeigen: { label: 'All from Kleinanzeigen', room: 35, common: 25, kitchen: 300 },
    },
    // Minimum spend per bedroom (bed + mattress + wardrobe + desk + chair + lamp).
    minRoomFurnishing: { new: 900, mix: 600, kleinanzeigen: 350 },
    // Top-up if the apartment is already furnished (bedding, small items, repairs).
    alreadyFurnishedTopUpPct: 0.15,
    // Kleinanzeigen extras: van rental / transport per bedroom equivalent.
    kleinanzeigenTransportPerRoom: 60,

    // Renovation (painting, small fixes, floors) in €/m² of total area.
    renovation: { none: 0, light: 12, heavy: 45 },

    // Legal reference values.
    legal: {
      depositMaxColdRents: 3,          // §551 BGB: deposit max 3 × Nettokaltmiete
      mietpreisbremseFactor: 1.10,     // §556d BGB: max 110 % of local reference rent
      furnitureSurchargeMonthlyPct: 0.02, // common court guideline: ~2 % of furniture value / month
      rundfunkbeitrag: 18.36,          // € per apartment / month
    },

    // Depreciation of furniture for the residual-value estimate.
    furnitureLifetimeYears: 5,
  };

  // ---------------------------------------------------------------------------
  // HELPERS
  // ---------------------------------------------------------------------------
  const num = (v, d = 0) => {
    const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v;
    return Number.isFinite(n) ? n : d;
  };
  const round2 = (n) => Math.round(n * 100) / 100;
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);

  // ---------------------------------------------------------------------------
  // RULES
  // ---------------------------------------------------------------------------

  /** R1 — Distance: haversine great-circle distance in km. */
  function distanceKm(a, b) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  /** R2 — Zone: first zone whose maxKm covers the distance. */
  function zoneFor(km, params = PARAMS) {
    return params.zones.find((z) => km <= z.maxKm);
  }

  /** R3 — Market rent for one furnished room, adjusted by size. */
  function estimateRoomRent(zone, roomM2, params = PARAMS) {
    const delta = (roomM2 - params.referenceRoomM2) * params.rentPerExtraM2;
    return Math.max(250, Math.round(zone.roomRent + delta));
  }

  /** R4 — Market rent for the whole furnished apartment. */
  function estimateApartmentRent(zone, sizeM2) {
    return Math.round(zone.apartmentPerM2 * sizeM2);
  }

  /** R5 — Furnishing cost (rooms, common areas, kitchen). */
  function furnishingCost(input, rooms, commonM2, params = PARAMS) {
    const src = input.furnitureSource;
    const rates = {
      room: num(input.rateRoomPerM2, params.furnishingSources[src].room),
      common: num(input.rateCommonPerM2, params.furnishingSources[src].common),
      kitchen: num(input.rateKitchenPerM2, params.furnishingSources[src].kitchen),
    };
    const minRoom = params.minRoomFurnishing[src];

    let roomsCost = sum(rooms.map((r) => Math.max(minRoom, r.m2 * rates.room)));
    let commonCost = commonM2 * rates.common;
    let kitchenCost = input.kitchenFurnished ? 0 : num(input.kitchenM2) * rates.kitchen;
    let transport = src === 'kleinanzeigen' || src === 'mix'
      ? params.kleinanzeigenTransportPerRoom * (rooms.length + 1) * (src === 'mix' ? 0.5 : 1)
      : 0;

    if (input.apartmentFurnished) {
      const k = params.alreadyFurnishedTopUpPct;
      roomsCost *= k;
      commonCost *= k;
      transport *= k;
    }
    return {
      rates, minRoom,
      rooms: Math.round(roomsCost),
      common: Math.round(commonCost),
      kitchen: Math.round(kitchenCost),
      transport: Math.round(transport),
      total: Math.round(roomsCost + commonCost + kitchenCost + transport),
    };
  }

  /** R6 — Renovation cost before letting. */
  function renovationCost(input, params = PARAMS) {
    const rate = num(input.renovationPerM2, params.renovation[input.renovationLevel] || 0);
    return { rate, total: Math.round(rate * num(input.sizeM2)) };
  }

  /** R7 — Rent increase factor in a given year index (0 = first year). */
  const growth = (pct, yearIdx) => Math.pow(1 + pct / 100, yearIdx);

  /** R8 — Linear furniture residual value after `months`. */
  function furnitureResidual(value, months, params = PARAMS) {
    const life = params.furnitureLifetimeYears * 12;
    return Math.max(0, Math.round(value * (1 - months / life)));
  }

  // ---------------------------------------------------------------------------
  // MAIN CALCULATION
  // ---------------------------------------------------------------------------
  function calculate(raw, params = PARAMS) {
    const trace = [];
    const warnings = [];
    const log = (rule, text) => trace.push({ rule, text });

    const input = Object.assign({}, raw);
    const sizeM2 = num(input.sizeM2);
    const kitchenM2 = num(input.kitchenM2);
    const coldRent = num(input.coldRent);
    const serviceCharges = num(input.serviceCharges);
    const heating = num(input.heating);
    const warmRent = coldRent + serviceCharges + heating;
    const years = Math.max(1, Math.min(30, Math.round(num(input.years, 5))));
    const setupMonths = Math.max(0, Math.round(num(input.setupMonths, 1)));
    const occupancy = Math.min(100, Math.max(0, num(input.occupancyPct, 92))) / 100;

    // --- Location ----------------------------------------------------------
    let km = null;
    if (input.lat != null && input.lon != null && input.lat !== '' && input.lon !== '') {
      km = distanceKm({ lat: num(input.lat), lon: num(input.lon) }, params.center);
      log('R1 Distance', `Straight-line distance from the address to ${params.center.name}: ${km.toFixed(2)} km.`);
    } else if (input.manualDistanceKm !== '' && input.manualDistanceKm != null) {
      km = num(input.manualDistanceKm);
      log('R1 Distance', `No geocoded address, using the manual distance: ${km} km.`);
    } else {
      km = 6;
      log('R1 Distance', 'No address or distance given, assuming 6 km (ring edge).');
      warnings.push({ level: 'info', text: 'Enter an address (or a manual distance) so the location zone and market prices can be estimated.' });
    }
    if (km > params.outsideBerlinKm) {
      warnings.push({ level: 'warn', text: `The address is ${km.toFixed(1)} km from the center, so it is probably outside Berlin and the zone estimates may not apply.` });
    }
    const zone = zoneFor(km, params);
    log('R2 Zone', `${km.toFixed(1)} km → zone ${zone.id} "${zone.name}" (room ≈ €${zone.roomRent}, apartment ≈ €${zone.apartmentPerM2}/m², Mietspiegel ≈ €${zone.mietspiegel}/m²).`);

    // --- Rooms & areas -----------------------------------------------------
    const rooms = (input.rooms || []).map((r, i) => ({
      name: r.name || `Room ${i + 1}`,
      m2: num(r.m2),
      rentOverride: r.rent === '' || r.rent == null ? null : num(r.rent),
    }));
    const roomsM2 = sum(rooms.map((r) => r.m2));
    const commonM2 = Math.max(0, sizeM2 - roomsM2 - kitchenM2);
    if (roomsM2 + kitchenM2 > sizeM2 && sizeM2 > 0) {
      warnings.push({ level: 'warn', text: `The rooms (${roomsM2} m²) plus the kitchen (${kitchenM2} m²) are larger than the apartment (${sizeM2} m²). Check the sizes.` });
    }

    // --- Sublet income (market value) -------------------------------------
    let grossMonthlyIncome = 0;
    const roomIncome = [];
    if (input.mode === 'whole') {
      const est = estimateApartmentRent(zone, sizeM2);
      const val = input.wholeRentOverride !== '' && input.wholeRentOverride != null ? num(input.wholeRentOverride) : est;
      grossMonthlyIncome = val;
      log('R4 Market rent', `Whole furnished apartment: ${sizeM2} m² × €${zone.apartmentPerM2}/m² = €${est}/month estimate${val !== est ? `, overridden to €${val}` : ''}.`);
    } else {
      rooms.forEach((r) => {
        const est = estimateRoomRent(zone, r.m2, params);
        const val = r.rentOverride != null ? r.rentOverride : est;
        roomIncome.push({ name: r.name, m2: r.m2, estimate: est, rent: val });
        grossMonthlyIncome += val;
      });
      log('R3 Market rent', `Per room: zone base €${zone.roomRent} for ${params.referenceRoomM2} m², ±€${params.rentPerExtraM2} per m² difference. ` +
        roomIncome.map((r) => `${r.name} (${r.m2} m²) €${r.rent}${r.rent !== r.estimate ? ` (est. €${r.estimate})` : ''}`).join(', ') + '.');
    }
    const priceFactor = 1 + num(input.priceAdjustPct, 0) / 100;
    grossMonthlyIncome = Math.round(grossMonthlyIncome * priceFactor);
    if (priceFactor !== 1) log('R3 Market rent', `Applied a ${input.priceAdjustPct}% price adjustment → €${grossMonthlyIncome}/month.`);

    // --- Upfront investment -------------------------------------------------
    const furn = furnishingCost(input, rooms, commonM2, params);
    log('R5 Furnishing', `Source "${params.furnishingSources[input.furnitureSource].label}". Rooms ${roomsM2} m² × €${furn.rates.room}/m² (min €${furn.minRoom}/room) = €${furn.rooms}; ` +
      `common areas ${commonM2.toFixed(1)} m² × €${furn.rates.common}/m² = €${furn.common}; ` +
      `kitchen ${input.kitchenFurnished ? 'already furnished = €0' : `${kitchenM2} m² × €${furn.rates.kitchen}/m² = €${furn.kitchen}`}; transport €${furn.transport}` +
      `${input.apartmentFurnished ? ` (apartment already furnished, so only ${params.alreadyFurnishedTopUpPct * 100}% top-up on rooms/common)` : ''}.`);

    const reno = renovationCost(input, params);
    log('R6 Renovation', `${sizeM2} m² × €${reno.rate}/m² = €${reno.total}.`);

    const deposit = num(input.deposit);
    const agentFee = num(input.agentFee);
    const takeoverFee = num(input.takeoverFee);
    const otherSetup = num(input.otherSetup);
    const setupRent = warmRent * setupMonths;
    log('R9 Setup period', `${setupMonths} month(s) empty for setup: you pay warm rent €${warmRent} × ${setupMonths} = €${setupRent} with no income.`);

    const upfront = {
      deposit, agentFee, takeoverFee,
      furnishing: furn.total - furn.kitchen,
      kitchen: furn.kitchen,
      renovation: reno.total,
      other: otherSetup,
      setupRent,
    };
    upfront.totalCash = sum(Object.values(upfront));
    upfront.nonRecoverable = upfront.totalCash - deposit;

    // --- Monthly operating costs (stabilised, year 1) ----------------------
    const opex = {
      warmRent,
      electricity: num(input.electricity),
      internet: num(input.internet),
      rundfunk: input.payRundfunk ? params.legal.rundfunkbeitrag : 0,
      insurance: num(input.insurance),
      cleaning: num(input.cleaning),
      other: num(input.otherMonthly),
    };
    const pctCosts = {
      platform: num(input.platformFeePct) / 100,
      maintenance: num(input.maintenancePct) / 100,
    };
    const furnitureValue = furn.total;
    const costInflation = num(input.costInflationPct, 2);
    const replacementMonthly = (furnitureValue * num(input.replacementPctYear) / 100) / 12;

    // --- Timeline ----------------------------------------------------------
    const months = [];
    let cumulative = 0;
    let breakEvenMonth = null;      // cumulative cash + refundable deposit >= 0
    let cashBreakEvenMonth = null;  // cumulative cash alone >= 0 (deposit still locked)
    const taxRate = num(input.taxPct) / 100;
    const rentGrowth = num(input.subletGrowthPct);
    const leaseGrowth = num(input.leaseGrowthPct);
    const yearly = [];

    for (let y = 0; y < years; y++) {
      const yr = { year: y + 1, income: 0, rent: 0, opex: 0, variable: 0, oneOff: 0, preTax: 0, tax: 0, net: 0 };
      const monthRows = [];
      for (let m = 0; m < 12; m++) {
        const idx = y * 12 + m + 1;
        const isSetup = idx <= setupMonths;
        const ownRent = warmRent * growth(leaseGrowth, y);
        const income = isSetup ? 0 : grossMonthlyIncome * occupancy * growth(rentGrowth, y);
        const fixed = isSetup ? 0 : (opex.electricity + opex.internet + opex.rundfunk + opex.insurance + opex.cleaning + opex.other) * growth(costInflation, y);
        const variable = income * (pctCosts.platform + pctCosts.maintenance) + (isSetup ? 0 : replacementMonthly);
        const oneOff = idx === 1 ? upfront.totalCash - setupRent : 0; // setup rent is already in ownRent
        const cash = income - ownRent - fixed - variable - oneOff;
        monthRows.push({ month: idx, income, ownRent, fixed, variable, oneOff, cash });
        yr.income += income; yr.rent += ownRent; yr.opex += fixed; yr.variable += variable; yr.oneOff += oneOff;
      }
      yr.preTax = yr.income - yr.rent - yr.opex - yr.variable;
      // Tax: on operating profit minus furniture depreciation (AfA-like), only if positive.
      const depreciation = y < params.furnitureLifetimeYears ? (upfront.furnishing + upfront.kitchen) / params.furnitureLifetimeYears : 0;
      const renoDeduct = y === 0 ? upfront.renovation + agentFee + otherSetup : 0;
      const taxable = yr.preTax - depreciation - renoDeduct;
      yr.tax = taxable > 0 ? taxable * taxRate : 0;
      yr.net = yr.preTax - yr.oneOff - yr.tax;
      // Distribute tax at year end (December)
      monthRows[11].cash -= yr.tax;
      monthRows.forEach((r) => {
        cumulative += r.cash;
        r.cumulative = cumulative;
        if (breakEvenMonth === null && cumulative + deposit >= 0 && r.month > setupMonths) breakEvenMonth = r.month;
        if (cashBreakEvenMonth === null && cumulative >= 0 && r.month > setupMonths) cashBreakEvenMonth = r.month;
        months.push(r);
      });
      yr.cumulative = cumulative;
      yr.exitValue = cumulative + deposit + furnitureResidual(upfront.furnishing + upfront.kitchen, (y + 1) * 12, params);
      yearly.push(yr);
    }
    log('R7 Growth', `Sublet prices grow ${rentGrowth}%/year, your lease (Indexmiete/Staffel) ${leaseGrowth}%/year. Running costs inflate ${costInflation}%/year. Occupancy ${Math.round(occupancy * 100)}% after setup.`);
    log('R8 Exit value', `Exit value = cumulative cash + deposit returned + furniture residual value (linear over ${params.furnitureLifetimeYears} years).`);
    if (taxRate > 0) log('R10 Tax', `Tax ${num(input.taxPct)}% on positive yearly profit after furniture depreciation (${params.furnitureLifetimeYears} years) and first-year deductible setup costs. This is a simplification, ask a Steuerberater.`);

    const stabilisedMonthly = {
      income: grossMonthlyIncome * occupancy,
      costs: warmRent + opex.electricity + opex.internet + opex.rundfunk + opex.insurance + opex.cleaning + opex.other +
        grossMonthlyIncome * occupancy * (pctCosts.platform + pctCosts.maintenance) + replacementMonthly,
    };
    stabilisedMonthly.profit = stabilisedMonthly.income - stabilisedMonthly.costs;
    stabilisedMonthly.margin = stabilisedMonthly.income > 0 ? stabilisedMonthly.profit / stabilisedMonthly.income : 0;

    // --- Legal / compliance rules ------------------------------------------
    // L1 sublet permission
    warnings.push({ level: 'info', text: 'Subletting needs the landlord\'s written permission (Untervermietungserlaubnis, §540 BGB). Commercial subletting must be explicitly allowed in the lease.' });
    // L2 deposit cap
    if (coldRent > 0 && deposit > coldRent * params.legal.depositMaxColdRents) {
      warnings.push({ level: 'warn', text: `The deposit €${deposit} is more than ${params.legal.depositMaxColdRents}× the cold rent (€${coldRent * params.legal.depositMaxColdRents}). §551 BGB caps residential deposits at 3 net cold rents.` });
    }
    // L3 Mietpreisbremse for the sub-tenants
    const mietspiegel = num(input.mietspiegelOverride, zone.mietspiegel);
    const furnitureSurcharge = num(input.furnitureValueForSurcharge, furnitureValue) * params.legal.furnitureSurchargeMonthlyPct;
    const legalCap = mietspiegel * params.legal.mietpreisbremseFactor * sizeM2 + furnitureSurcharge + serviceCharges + heating +
      opex.electricity + opex.internet;
    log('L3 Mietpreisbremse', `Rough legal max for the whole flat ≈ €${mietspiegel}/m² × 110% × ${sizeM2} m² + furniture surcharge €${Math.round(furnitureSurcharge)} (2% of furniture value) + running costs passed through = €${Math.round(legalCap)}/month.`);
    if (!input.shortTerm && grossMonthlyIncome > legalCap * 1.02) {
      warnings.push({ level: 'warn', text: `The planned sublet income (€${Math.round(grossMonthlyIncome)}/month) is above the rough Mietpreisbremse limit (≈ €${Math.round(legalCap)}/month). Sub-tenants can reclaim excess rent. Check the exceptions (new build after 2014, comprehensive modernisation, previous rent) or lower the prices.` });
    }
    // L4 Zweckentfremdung
    if (input.shortTerm) {
      warnings.push({ level: 'warn', text: 'Short-term / holiday rental (under ~6 months) of whole apartments in Berlin needs a permit under the Zweckentfremdungsverbot. Fines go up to €500,000.' });
    }
    // Business sanity
    if (stabilisedMonthly.profit <= 0) {
      warnings.push({ level: 'bad', text: `Once rented, the apartment loses €${Math.round(-stabilisedMonthly.profit)}/month. With these numbers the business never pays back.` });
    } else if (breakEvenMonth === null) {
      warnings.push({ level: 'warn', text: `The upfront costs are not paid back within ${years} years.` });
    }
    if (occupancy < 0.8) warnings.push({ level: 'info', text: 'Occupancy is under 80%. Berlin rooms usually let fast, so check this assumption.' });

    return {
      params,
      location: { km: round2(km), zone },
      areas: { sizeM2, roomsM2, kitchenM2, commonM2: round2(commonM2) },
      income: { grossMonthlyIncome, occupancy, rooms: roomIncome },
      furnishing: furn,
      upfront,
      opex, pctCosts, replacementMonthly,
      stabilisedMonthly,
      breakEvenMonth, cashBreakEvenMonth,
      months, yearly,
      legal: { legalCap: Math.round(legalCap), mietspiegel },
      warnings, trace,
    };
  }

  const api = { PARAMS, calculate, distanceKm, zoneFor, estimateRoomRent, estimateApartmentRent, furnishingCost, renovationCost, furnitureResidual };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rules = api;
})(typeof window !== 'undefined' ? window : globalThis);
