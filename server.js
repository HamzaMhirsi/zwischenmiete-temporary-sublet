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
const MODEL = 'claude-opus-5-5';

const hasKey = () => Boolean(process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY.includes('your-key'));
let client = null;
const getClient = () => (client ??= new Anthropic());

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
});

const SYSTEM = `You review rent-and-sublet business cases for apartments in Berlin, Germany.
The user rents an apartment as main tenant, furnishes it (often with used furniture from Kleinanzeigen) and sublets it per room (WG) or as a whole, all-inclusive.

You get the user's inputs and the output of a deterministic rules engine (market estimates by distance zone, furnishing cost per m², setup month, multi-year projection, legal checks).
Your job, before the numbers are shown as final:
- Check the inputs for mistakes or unrealistic values (room sizes vs. total size, rents vs. Berlin market for that distance, occupancy, furnishing budgets, missing costs).
- Judge the business case: is the profit real and robust, what breaks it, how sensitive is it.
- Take German rental law seriously: landlord permission for subletting (§540/§553 BGB), Mietpreisbremse applying to subtenants (§556d ff. BGB) incl. a reasonable furniture surcharge, deposit cap (§551 BGB), Zweckentfremdungsverbot for short-term rentals. Large-landlord leases (Vonovia, Deutsche Wohnen, etc.) rarely allow commercial subletting.
- Use any extra listing notes the user provides.

Write in clear, plain English. Use euro amounts. Be direct and specific to these numbers; don't pad. This is not legal or tax advice, but don't repeat that disclaimer.`;

function compactResult(r) {
  return {
    location: { km: r.location.km, zone: r.location.zone.id, zone_name: r.location.zone.name },
    areas: r.areas,
    income: { gross_monthly: r.income.grossMonthlyIncome, occupancy: r.income.occupancy, rooms: r.income.rooms },
    upfront: r.upfront,
    furnishing: r.furnishing,
    monthly_running_costs: r.opex,
    stabilised_month: r.stabilisedMonthly,
    break_even_month_incl_deposit: r.breakEvenMonth,
    break_even_month_cash_only: r.cashBreakEvenMonth,
    yearly: r.yearly.map((y) => ({ year: y.year, income: Math.round(y.income), net: Math.round(y.net), cumulative: Math.round(y.cumulative), exit_value: Math.round(y.exitValue) })),
    legal: r.legal,
    warnings: r.warnings.map((w) => `${w.level}: ${w.text}`),
  };
}

async function analyze(input, notes) {
  const result = Rules.calculate(input);
  const payload = {
    inputs: input,
    listing_notes: notes || null,
    rules_engine_result: compactResult(result),
  };
  const response = await getClient().messages.parse({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'high', format: zodOutputFormat(Analysis) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Analyse this sublet business case:\n\n${JSON.stringify(payload, null, 2)}` }],
  });
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('The AI declined to analyse this request.'), { status: 422 });
  }
  if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
    throw Object.assign(new Error('The AI answer was incomplete. Please try again.'), { status: 502 });
  }
  return { analysis: response.parsed_output, model: response.model, usage: response.usage };
}

function errorStatus(err) {
  if (err instanceof Anthropic.AuthenticationError) return [401, 'The API key in .env was rejected. Check ANTHROPIC_API_KEY.'];
  if (err instanceof Anthropic.RateLimitError) return [429, 'Rate limited by the API. Wait a moment and try again.'];
  if (err instanceof Anthropic.BadRequestError) return [400, `Bad request: ${err.message}`];
  if (err instanceof Anthropic.APIError) return [502, `API error ${err.status}: ${err.message}`];
  if (err instanceof Anthropic.APIConnectionError) return [503, 'Could not reach the API (offline?).'];
  return [err.status || 500, err.message || 'Unexpected error'];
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

  if (url.pathname === '/api/status') return sendJson(res, 200, { ai: hasKey(), model: MODEL });

  if (url.pathname === '/api/analyze' && req.method === 'POST') {
    if (!hasKey()) return sendJson(res, 400, { error: 'No API key yet. Add ANTHROPIC_API_KEY to the .env file and restart the server.' });
    try {
      const { input, notes } = JSON.parse(await readBody(req));
      return sendJson(res, 200, await analyze(input, typeof notes === 'string' ? notes.slice(0, 8000) : ''));
    } catch (err) {
      const [status, message] = errorStatus(err);
      console.error('[analyze]', status, err.message);
      return sendJson(res, status, { error: message });
    }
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
  console.log(hasKey() ? `AI analysis enabled (${MODEL}).` : 'AI analysis disabled: add ANTHROPIC_API_KEY to .env and restart.');
});
