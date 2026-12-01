// Local server: serves the calculator and provides POST /api/analyze,
// which recalculates the inputs with the rules and asks Claude to review them.
// The API key stays on the server (read from .env), never in the browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '.env')); } catch { /* no .env yet */ }

const Rules = createRequire(import.meta.url)('./js/rules.js');
const PORT = Number(process.env.PORT) || 8765;
// Two ways to get a key: OpenRouter (OPENROUTER_API_KEY, keys start with sk-or-)
// or Anthropic directly (ANTHROPIC_API_KEY). An sk-or- key in either variable uses OpenRouter.
const clean = (v) => (v && !v.includes('your-key') ? v.trim() : '');
const KEY = clean(process.env.OPENROUTER_API_KEY) || clean(process.env.ANTHROPIC_API_KEY);
const PROVIDER = KEY.startsWith('sk-or-') ? 'openrouter' : 'anthropic';
const MODEL = PROVIDER === 'openrouter'
  ? (process.env.OPENROUTER_MODEL || 'anthropic/claude-opus-5.5')
  : (process.env.ANTHROPIC_MODEL || 'claude-opus-5-5');

const hasKey = () => Boolean(KEY);
let client = null;
const getClient = () => (client ??= PROVIDER === 'openrouter'
  // OpenRouter speaks the Anthropic Messages API at /api/v1/messages with a Bearer token.
  ? new Anthropic({ baseURL: 'https://openrouter.ai/api', apiKey: null, authToken: KEY })
  : new Anthropic({ apiKey: KEY }));

// ---------------------------------------------------------------------------
// AI analysis
// ---------------------------------------------------------------------------
const Analysis = z.object({
  verdict: z.enum(['go', 'caution', 'no_go']),
  score: z.number().describe('0-100, how attractive and safe this deal is'),
  headline: z.string().describe('One sentence verdict'),
  summary: z.string().describe('3-5 sentences in plain language'),
  input_checks: z.array(z.object({
    field: z.string(),
    issue: z.string(),
    suggestion: z.string(),
  })).describe('Inputs that look wrong, unrealistic or missing'),
  risks: z.array(z.object({
    title: z.string(),
    detail: z.string(),
    severity: z.enum(['low', 'medium', 'high']),
  })),
  strengths: z.array(z.string()),
  recommendations: z.array(z.string()).describe('Concrete next steps or changes to the numbers'),
  realistic_monthly_profit_eur: z.number().describe('Your own estimate of monthly profit once rented, after correcting unrealistic assumptions'),
  price_estimates: z.array(z.object({
    item: z.string().describe('e.g. "Room 1 (16 m²) rent", "Whole flat furnished", "Monthly profit", "Used kitchen"'),
    low_eur: z.number(),
    typical_eur: z.number(),
    high_eur: z.number(),
    note: z.string(),
  })).describe('Hard market price ranges in euros only (no months, percentages or counts; put those in the text): each room rent, the alternatives, key purchases, and monthly / yearly profit'),
});

const SYSTEM = `You review rent-and-sublet business cases for apartments in Berlin, Germany.
The user rents an apartment as main tenant, furnishes it (often with used furniture from Kleinanzeigen) and sublets it per room (WG) or as a whole, all-inclusive.

You get the user's inputs and the output of a deterministic rules engine (market estimates by distance zone, furnishing cost per m², setup month, multi-year projection, legal checks).
Your job, before the numbers are shown as final:
- Check the inputs for mistakes or unrealistic values (room sizes vs. total size, rents vs. Berlin market for that distance, occupancy, furnishing budgets, missing costs).
- Judge the business case: is the profit real and robust, what breaks it, how sensitive is it.
- Take German rental law seriously: landlord permission for subletting (§540/§553 BGB), Mietpreisbremse applying to subtenants (§556d ff. BGB) incl. a reasonable furniture surcharge, deposit cap (§551 BGB), Zweckentfremdungsverbot for short-term rentals. Large-landlord leases (Vonovia, Deutsche Wohnen, etc.) rarely allow commercial subletting.
- The owners' goal is to break even (cumulative cash with the deposit counted as recoverable) within 6 months if the kitchen is already there, 9 months if they must buy one. Say clearly whether the goal is met and the cheapest ways to reach it (free Kleinanzeigen finds, cheaper items, fewer transport trips, rent level, setup time).
- If there is an itemized spending list, review it: missing essentials, items that should be bought new (mattresses), prices that look off for Kleinanzeigen.
- Respect the floor plan: only spaces marked lettable can be let as private rooms (own door, not walk-through, at least 9 m², not the open-kitchen living room). Judge whether the chosen model (whole apartment or per room) fits the layout, e.g. maisonettes, open kitchens and walk-through rooms.
- Use any extra listing notes the user provides.

Write in clear, plain English. Use euro amounts. Be direct and specific to these numbers; don't pad. This is not legal or tax advice, but don't repeat that disclaimer.`;

// "Market only" mode: the user has asked to leave the legal side out and see pure market economics.
const SYSTEM_MARKET = `You estimate the pure market economics of rent-and-sublet deals for apartments in Berlin, Germany.
The user rents an apartment as main tenant, furnishes it (often with used furniture from Kleinanzeigen) and sublets it per room (WG) or as a whole, all-inclusive.

The user has explicitly asked you to leave rental law out of this analysis: do not discuss or apply the Mietpreisbremse, landlord permission, Zweckentfremdung, deposit caps or any other legal limit, and do not lower prices to legal levels. They review the legal side separately. Judge the deal only on money.

Give hard, honest market numbers, not optimistic ones:
- What furnished WG rooms and furnished flats really rent for right now at this location and distance from the center (think WG-Gesucht, Kleinanzeigen, Wunderflats), per room, with a low / typical / high range.
- Respect the floor plan: only spaces marked lettable can be let as private rooms (own door, not walk-through, at least 9 m², not the open-kitchen living room). Judge whether the chosen model (whole apartment or per room) fits the layout, e.g. maisonettes, open kitchens and walk-through rooms.
- Realistic occupancy, empty weeks between tenants, how long it takes to fill each room, tenant churn.
- True costs: running costs, wear and tear, replacement, cleaning, what the spending list items really cost on Kleinanzeigen vs. new, transport.
- The real monthly and yearly profit, and whether the break-even goal (6 months with kitchen, 9 without, deposit counted as recoverable) is met at market prices.
- Fill price_estimates (euro amounts only) with: each room's rent, the whole-flat alternative, the biggest purchases, monthly profit and year-1 profit. Say the break-even month in the summary.
- Risks are market and business risks only (vacancy, bad tenants, damage, price drops, cash tied up).

Write in clear, plain English. Use euro amounts. Be blunt and specific to these numbers; don't pad, don't add disclaimers.`;

function compactResult(r) {
  return {
    location: { km: r.location.km, zone: r.location.zone.id, zone_name: r.location.zone.name },
    areas: r.areas,
    floor_plan: {
      spaces: r.layout.spaces.map((p) => ({ name: p.name, type: p.type, m2: p.m2, floor: p.level, own_door: p.door, let_as_room: p.sublet, lettable: p.lettable, reason: p.reason })),
      floors: r.layout.levels, open_kitchen: r.layout.openKitchen, private_rooms: r.layout.lettableCount, per_room_possible: r.layout.perRoomPossible,
    },
    sublet_model: r.income.rooms.length ? 'per room (WG)' : 'whole apartment',
    income: { gross_monthly: r.income.grossMonthlyIncome, occupancy: r.income.occupancy, rooms: r.income.rooms },
    upfront: r.upfront,
    furnishing: r.furnishing,
    monthly_running_costs: r.opex,
    stabilised_month: r.stabilisedMonthly,
    break_even_month_incl_deposit: r.breakEvenMonth,
    break_even_month_cash_only: r.cashBreakEvenMonth,
    break_even_goal: r.target,
    spending_list: { items: r.spending.count, total: r.spending.total, transport: r.spending.transport, saved_with_free_finds: r.spending.savedFree, bucket_source: r.spending.sources, per_m2_estimates: r.spending.estimates },
    yearly: r.yearly.map((y) => ({ year: y.year, income: Math.round(y.income), net: Math.round(y.net), cumulative: Math.round(y.cumulative), exit_value: Math.round(y.exitValue) })),
    legal: r.legal,
    warnings: r.warnings.map((w) => `${w.level}: ${w.text}`),
  };
}

async function analyze(input, notes, mode) {
  const market = mode === 'market';
  const result = compactResult(Rules.calculate(input));
  if (market) {
    delete result.legal;
    result.warnings = result.warnings.filter((w) => !/§|BGB|Mietpreisbremse|Zweckentfremd|permission|legal|cap/i.test(w));
  }
  const system = market ? SYSTEM_MARKET : SYSTEM;
  const payload = {
    inputs: input,
    listing_notes: notes || null,
    rules_engine_result: result,
  };
  const userMsg = `Analyse this sublet business case:\n\n${JSON.stringify(payload, null, 2)}`;
  const r = await askJson({ system, schema: Analysis, content: userMsg });
  return { ...r, analysis: { ...r.data, mode: market ? 'market' : 'full' } };
}

// One structured call to Claude. `content` is a string or an array of content blocks (text, images).
// Anthropic: native structured outputs. OpenRouter: the schema goes in the prompt and zod validates the answer.
async function askJson({ system, schema, content, maxTokens = 16000 }) {
  const messages = [{ role: 'user', content }];
  let response; let data;
  if (PROVIDER === 'openrouter') {
    response = await getClient().messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      system: `${system}\n\nAnswer with one JSON object only (no markdown, no text around it) that matches this JSON Schema:\n${JSON.stringify(z.toJSONSchema(schema))}`,
      messages,
    });
  } else {
    response = await getClient().messages.parse({
      model: MODEL, max_tokens: maxTokens, output_config: { effort: 'high', format: zodOutputFormat(schema) }, system, messages,
    });
  }
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('The AI declined this request.'), { status: 422 });
  }
  if (response.stop_reason === 'max_tokens') {
    throw Object.assign(new Error('The AI answer was incomplete. Please try again.'), { status: 502 });
  }
  if (PROVIDER === 'openrouter') {
    const text = response.content.filter((x) => x.type === 'text').map((x) => x.text).join('');
    let json = null;
    try { json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { /* handled below */ }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw Object.assign(new Error('The AI answer was not in the expected format. Please try again.'), { status: 502 });
    data = parsed.data;
  } else {
    data = response.parsed_output;
    if (!data) throw Object.assign(new Error('The AI answer was incomplete. Please try again.'), { status: 502 });
  }
  return { data, model: response.model || MODEL, usage: response.usage };
}

// ---------------------------------------------------------------------------
// Listing import: fetch a listing page (and its photos, which usually include the
// floor plan) and let Claude extract the numbers and the room layout.
// ---------------------------------------------------------------------------
const ROOM_TYPES = Object.keys(Rules.PARAMS.roomTypes);
const ListingData = z.object({
  title: z.string().describe('Short name for this apartment, e.g. "Heimsbrunner Str. 18, 2 Zi maisonette"'),
  address: z.string().describe('Street, house number, postcode, Berlin. Empty if not given'),
  landlord: z.string(),
  size_m2: z.number(),
  rooms_listed: z.number().describe('Number of rooms (Zimmer) as stated in the listing'),
  cold_rent: z.number().describe('Kaltmiete €/month'),
  service_charges: z.number().describe('Nebenkosten €/month without heating'),
  heating: z.number().describe('Heizkosten €/month; 0 if included in Nebenkosten'),
  deposit: z.number().describe('Kaution €'),
  agent_fee: z.number().describe('Provision €, 0 if none'),
  available_from: z.string(),
  kitchen_fitted: z.boolean().describe('True only if a complete fitted kitchen (Einbauküche) is included'),
  furnished: z.boolean(),
  renovation_level: z.enum(['none', 'light', 'heavy']).describe('What the new tenant must do: none, light (painting, small fixes), heavy (floors, bathroom)'),
  floor_plan_found: z.boolean().describe('True if one of the images is a floor plan (Grundriss)'),
  plan: z.array(z.object({
    name: z.string().describe('As labelled in the floor plan, e.g. "Zimmer 1", "Küche", "Flur"'),
    type: z.enum(ROOM_TYPES).describe('bedroom/living = room that could be private; living_kitchen = room with an open kitchen; kitchen; bath; hall (incl. stairs); storage; other. Balconies are not listed.'),
    m2: z.number().describe('From the floor plan; estimate if not written, so the total roughly matches the living space'),
    level: z.string().describe('Floor, e.g. "EG", "OG", "1. OG"'),
    door: z.boolean().describe('True only if the room has its own door to a hallway or shared space. False for walk-through rooms or rooms openly connected to the hallway (dashed line / no wall)'),
  })).describe('Every space in the apartment except balconies'),
  layout_notes: z.string().describe('How the layout works for subletting: which rooms are private, walk-through rooms, open kitchen, stairs, floors'),
  summary: z.string().describe('3-5 sentences: the apartment, condition, what the tenant must do, location'),
  uncertain: z.array(z.string()).describe('Values you had to guess or could not find'),
});

const LISTING_SYSTEM = `You read Berlin rental listings (Exposés) for a business that rents apartments and sublets them furnished.
Extract the facts exactly as written: rents and deposit in euros as numbers (German format "1.122,16 €" is 1122.16).
Read the floor plan image carefully if there is one: list every space with its label, size, floor and whether it has its own door.
A dashed line or missing wall between a room and the hallway means the room is open to it (door = false). A room containing the kitchen units is living_kitchen if it is also a living room.
If there is no floor plan, build the most likely plan from the room count and size, and say so in uncertain.
Do not invent amenities. Write notes in clear, plain English.`;

function isPublicHttpUrl(raw) {
  let u; try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return null;
  if (/^(\d+\.){3}\d+$/.test(h) || h.includes(':') || h.startsWith('[')) return null; // no raw IPs
  return u;
}

async function fetchLimited(url, { maxBytes, accept }) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) sublet-calculator', Accept: accept, 'Accept-Language': 'de,en' },
    redirect: 'follow', signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Object.assign(new Error(`The listing site answered ${res.status}.`), { status: 502 });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw Object.assign(new Error('The page is too large.'), { status: 413 });
  return { buf, type: res.headers.get('content-type') || '' };
}

const decodeHtml = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (m, c) => String.fromCodePoint(parseInt(c, 16)))
  .replace(/&#(\d+);/g, (m, c) => String.fromCodePoint(+c))
  .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/\\u([0-9a-f]{4})/gi, (m, c) => String.fromCharCode(parseInt(c, 16))).replace(/\\\//g, '/');

function pageToTextAndImages(html, base) {
  const decoded = decodeHtml(html);
  const text = decoded
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|dd|dt)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  // Structured data inside scripts often holds the real values (address, costs), so keep JSON-looking chunks too.
  const data = (decoded.match(/\{"[^<]{200,}?\}(?=\s*[,\]}<])/g) || []).join('\n').slice(0, 15000);
  const urls = new Set();
  for (const m of decoded.matchAll(/(?:https?:)?\/\/[^\s"'<>()]+?\.(?:jpe?g|png|webp)(?:\?[^\s"'<>()]*)?/gi)) {
    try {
      const u = new URL(m[0].startsWith('//') ? 'https:' + m[0] : m[0], base);
      if (/logo|icon|favicon|sprite|placeholder|banner|gruenstrom|campaign|avatar/i.test(u.pathname)) continue;
      // Ask for a readable size and no cropping (crop would cut floor plans).
      u.searchParams.delete('crop'); if (u.searchParams.has('width')) u.searchParams.set('width', '1000');
      urls.add(u.toString());
    } catch { /* skip */ }
  }
  return { text: text.slice(0, 20000), data, images: [...urls].slice(0, 8) };
}

async function extractListing(rawUrl) {
  const url = isPublicHttpUrl(rawUrl);
  if (!url) throw Object.assign(new Error('Paste a full public listing link (https://…).'), { status: 400 });
  const page = await fetchLimited(url, { maxBytes: 5_000_000, accept: 'text/html' });
  const { text, data, images } = pageToTextAndImages(page.buf.toString('utf8'), url);
  const blocks = [];
  for (const img of images) {
    try {
      const u = isPublicHttpUrl(img); if (!u) continue;
      const { buf, type } = await fetchLimited(u, { maxBytes: 4_000_000, accept: 'image/*' });
      const media = (type.match(/image\/(jpeg|png|webp|gif)/) || [])[0];
      if (!media) continue;
      blocks.push({ type: 'image', source: { type: 'base64', media_type: media, data: buf.toString('base64') } });
    } catch { /* skip broken images */ }
  }
  blocks.push({ type: 'text', text: `Listing URL: ${url}\n\nVisible page text:\n${text}\n\nStructured data found in the page:\n${data || '(none)'}\n\nThe ${blocks.length} image(s) above are the listing photos. Extract the listing.` });
  const r = await askJson({ system: LISTING_SYSTEM, schema: ListingData, content: blocks, maxTokens: 8000 });
  return { listing: r.data, url: url.toString(), images: images.length, imagesRead: blocks.length - 1, model: r.model };
}

function errorStatus(err) {
  if (err instanceof Anthropic.AuthenticationError) return [401, `The API key in .env was rejected by ${PROVIDER === 'openrouter' ? 'OpenRouter. Check OPENROUTER_API_KEY' : 'Anthropic. Check ANTHROPIC_API_KEY'}.`];
  if (err instanceof Anthropic.RateLimitError) return [429, 'Rate limited by the API. Wait a moment and try again.'];
  if (err instanceof Anthropic.BadRequestError) return [400, `Bad request: ${err.message}`];
  if (err instanceof Anthropic.APIError && err.status === 402) return [402, 'No credits left on the API account. Top up at openrouter.ai/settings/credits (or your Anthropic console).'];
  if (err instanceof Anthropic.APIError) return [502, `API error ${err.status}: ${err.message}`];
  if (err instanceof Anthropic.APIConnectionError) return [503, 'Could not reach the API (offline?).'];
  return [err.status || 500, err.message || 'Unexpected error'];
}

// ---------------------------------------------------------------------------
// Apartment folders: data/apartments/<folder>/{apartment.json, spending.csv, projection.csv}
// plus data/apartments.csv as an overview of all saved apartments.
// ---------------------------------------------------------------------------
const DATA_DIR = path.join(here, 'data', 'apartments');
const INDEX_CSV = path.join(here, 'data', 'apartments.csv');
const SPENDING_COLS = ['category', 'room', 'item', 'qty', 'unit_price_eur', 'free', 'transport_eur', 'total_eur', 'status', 'link', 'notes'];

const slugify = (name) => String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const validSlug = (s) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(s);

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const toCsv = (cols, rows) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  return head ? body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? '']))) : [];
}

const spendingToRows = (items) => (items || []).map((it) => {
  const free = it.free === true;
  const qty = Number(it.qty) || 0; const price = Number(it.unitPrice) || 0; const transport = Number(it.transport) || 0;
  return { category: it.category, room: it.room, item: it.item, qty, unit_price_eur: price, free: free ? 'yes' : 'no',
    transport_eur: transport, total_eur: (free ? 0 : qty * price) + transport, status: it.status, link: it.link, notes: it.notes };
});
const rowsToSpending = (rows) => rows.map((r) => ({
  category: r.category || 'other', room: r.room || '', item: r.item || '', qty: Number(r.qty) || 1,
  unitPrice: Number(String(r.unit_price_eur).replace(',', '.')) || 0, free: /^(yes|true|1|ja|x)$/i.test(String(r.free).trim()),
  transport: Number(String(r.transport_eur).replace(',', '.')) || 0, status: r.status || 'planned', link: r.link || '', notes: r.notes || '',
}));

function readApartment(slug) {
  const dir = path.join(DATA_DIR, slug);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'apartment.json'), 'utf8'));
  let spending = meta.spending || [];
  try { spending = rowsToSpending(parseCsv(fs.readFileSync(path.join(dir, 'spending.csv'), 'utf8'))); } catch { /* no csv */ }
  return { ...meta, spending };
}

function listApartments() {
  if (!fs.existsSync(DATA_DIR)) return [];
  return fs.readdirSync(DATA_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && validSlug(d.name) && fs.existsSync(path.join(DATA_DIR, d.name, 'apartment.json')))
    .map((d) => { try { return readApartment(d.name); } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}

function rebuildIndex() {
  const rows = listApartments().map((a) => {
    const input = { ...a.fields, plan: a.plan, rooms: a.rooms, spending: a.spending };
    const r = Rules.calculate(input);
    return {
      name: a.name, folder: `data/apartments/${a.slug}`, address: a.fields.address, size_m2: a.fields.sizeM2,
      mode: a.fields.mode === 'whole' ? 'whole apartment' : 'per room', rooms_let: r.income.rooms.length,
      private_rooms: r.layout.lettableCount, warm_rent_eur: Math.round(r.opex.warmRent * 100) / 100, kitchen_there: a.fields.kitchenFurnished ? 'yes' : 'no',
      upfront_cash_eur: Math.round(r.upfront.totalCash), spending_list_eur: r.spending.total, saved_free_eur: r.spending.savedFree,
      monthly_profit_eur: Math.round(r.stabilisedMonthly.profit), break_even_month: r.breakEvenMonth ?? 'never',
      target_months: r.target.months, target_met: r.target.met ? 'yes' : 'no', gap_eur: r.target.gap,
      ai_verdict: a.analysis?.verdict ?? '', saved_at: a.savedAt,
    };
  });
  const cols = ['name', 'folder', 'address', 'size_m2', 'mode', 'rooms_let', 'private_rooms', 'warm_rent_eur', 'kitchen_there', 'upfront_cash_eur', 'spending_list_eur', 'saved_free_eur',
    'monthly_profit_eur', 'break_even_month', 'target_months', 'target_met', 'gap_eur', 'ai_verdict', 'saved_at'];
  fs.mkdirSync(path.dirname(INDEX_CSV), { recursive: true });
  fs.writeFileSync(INDEX_CSV, toCsv(cols, rows));
}

function saveApartment(body) {
  const name = String(body.name || '').trim().slice(0, 100);
  const slug = slugify(name);
  if (!validSlug(slug)) throw Object.assign(new Error('Give the apartment a name (letters or numbers).'), { status: 400 });
  const dir = path.join(DATA_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const fields = body.fields || {}; const rooms = body.rooms || []; const spending = body.spending || [];
  const plan = Array.isArray(body.plan) ? body.plan : [];
  const meta = { name, slug, savedAt: new Date().toISOString(), fields, plan, rooms, notes: body.notes || '', analysis: body.analysis || null };
  fs.writeFileSync(path.join(dir, 'apartment.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'spending.csv'), toCsv(SPENDING_COLS, spendingToRows(spending)));
  const r = Rules.calculate({ ...fields, plan, rooms, spending });
  fs.writeFileSync(path.join(dir, 'floorplan.csv'), toCsv(['space', 'type', 'm2', 'floor', 'own_door', 'let_as_room', 'lettable', 'rent_eur'],
    r.layout.spaces.map((p) => ({ space: p.name, type: p.type, m2: p.m2, floor: p.level, own_door: p.door ? 'yes' : 'no',
      let_as_room: p.sublet ? 'yes' : 'no', lettable: p.lettable ? 'yes' : `no (${p.reason})`, rent_eur: p.rent ?? '' }))));
  const pcols = ['month', 'income', 'own_rent', 'running_costs', 'variable_costs', 'one_off', 'cash', 'cumulative'];
  fs.writeFileSync(path.join(dir, 'projection.csv'), toCsv(pcols, r.months.map((m) => ({
    month: m.month, income: m.income.toFixed(2), own_rent: m.ownRent.toFixed(2), running_costs: m.fixed.toFixed(2),
    variable_costs: m.variable.toFixed(2), one_off: m.oneOff.toFixed(2), cash: m.cash.toFixed(2), cumulative: m.cumulative.toFixed(2) }))));
  rebuildIndex();
  return { slug, name, savedAt: meta.savedAt, folder: `data/apartments/${slug}` };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC = new Set(['index.html', 'css', 'js']);

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/status') return sendJson(res, 200, { ai: hasKey(), model: MODEL, provider: PROVIDER });

  if (url.pathname === '/api/listing' && req.method === 'POST') {
    if (!hasKey()) return sendJson(res, 400, { error: 'No API key yet. Add OPENROUTER_API_KEY to the .env file and restart the server.' });
    try {
      const { url: link } = JSON.parse(await readBody(req));
      return sendJson(res, 200, await extractListing(String(link || '').trim()));
    } catch (err) {
      const [status, message] = err.name === 'TimeoutError' ? [504, 'The listing site did not answer in time.'] : errorStatus(err);
      console.error('[listing]', status, err.message);
      return sendJson(res, status, { error: message });
    }
  }
  if (url.pathname === '/api/analyze' && req.method === 'POST') {
    if (!hasKey()) return sendJson(res, 400, { error: 'No API key yet. Add OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) to the .env file and restart the server.' });
    try {
      const { input, notes, mode } = JSON.parse(await readBody(req));
      return sendJson(res, 200, await analyze(input, typeof notes === 'string' ? notes.slice(0, 8000) : '', mode));
    } catch (err) {
      const [status, message] = errorStatus(err);
      console.error('[analyze]', status, err.message);
      return sendJson(res, status, { error: message });
    }
  }

  if (url.pathname === '/api/apartments' && req.method === 'GET') {
    return sendJson(res, 200, listApartments().map((a) => ({ slug: a.slug, name: a.name, savedAt: a.savedAt, address: a.fields?.address || '' })));
  }
  if (url.pathname === '/api/apartments' && req.method === 'POST') {
    try { return sendJson(res, 200, saveApartment(JSON.parse(await readBody(req, 2_000_000)))); }
    catch (err) { return sendJson(res, err.status || 500, { error: err.message }); }
  }
  const m = url.pathname.match(/^\/api\/apartments\/([a-z0-9-]+)$/);
  if (m && req.method === 'GET') {
    if (!validSlug(m[1])) return sendJson(res, 400, { error: 'Bad folder name' });
    try { return sendJson(res, 200, readApartment(m[1])); } catch { return sendJson(res, 404, { error: 'Apartment not found' }); }
  }

  // Static files (only the public parts of the project)
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(here, rel));
  if (!file.startsWith(here + path.sep) || !PUBLIC.has(rel.split('/')[0])) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Calculator running at http://localhost:${PORT}`);
  console.log(hasKey() ? `AI analysis enabled (${MODEL} via ${PROVIDER}).` : 'AI analysis disabled: add OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) to .env and restart.');
});
