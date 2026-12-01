# Zwischenmiete: Berlin Sublet Calculator

A web calculator for one business idea: **rent an apartment in Berlin, furnish it, and sublet it** (room by room as a WG, or as a whole furnished apartment). Enter the apartment's details to see how much cash you need upfront, how much you make each month, and what the investment is worth after 1, 2, 5 or more years.

It is built as **rules as code**: every price, cost and legal rule is a named rule in one file ([`js/rules.js`](js/rules.js)), and the results page shows which rule produced each number.

## Features

- **Guided steps.** The page walks you through 7 steps: listing → floor plan → condition → spending list → rent → running costs → results. A bar at the bottom shows upfront cash, monthly profit and the break-even goal while you fill it in, and you can jump to any step.
- **Floor plan decides the model.** List every space from the Grundriss (type, m², floor, own door). A room only counts as a WG room if it has its own door from a shared space (not a walk-through room), is at least 9 m², and is not the living room with the open kitchen. If fewer than 2 such rooms exist (for example a 2-room maisonette with an open kitchen), only **whole apartment** is allowed. "Start from the listing" makes a first draft from Zimmer and m² for you to correct.
- **Address → distance to center.** Type the address and it is looked up on OpenStreetMap. The straight-line distance to Alexanderplatz sets the location zone, and the zone sets market prices.
- **Market value for subletting.** Each room's rent is estimated from the zone and its size (or you type your own). You can also sublet the whole apartment at €/m².
- **Furnishing cost per m²**, separately for bedrooms, living areas and the kitchen, depending on whether the furniture is **all from Kleinanzeigen**, a mix, or all new. Already furnished apartments and fitted kitchens (Einbauküche) are taken into account.
- **Setup period.** The first month(s) are empty while you get the place ready: you pay rent and earn nothing. The deposit (Kaution), agent fee, Ablöse, renovation and furniture all count as upfront costs.
- **Multi-year projection:** occupancy, yearly price increases on both your lease and the sublet, running costs, a repairs reserve, a furniture replacement reserve, and optional tax.
- **Results:** upfront cash, monthly profit, year 1 result, break-even month, value after N years (cash + deposit back + furniture value), a cumulative cash chart, a year-by-year table and a CSV export.
- **Break-even goal:** break even within **6 months if the kitchen is already there, 9 months if you have to buy one** (deposit counted as money you get back). If you miss it, the page shows how much you're short, the most you can spend, or how much more rent you'd need. You can change the goal in section 7.
- **Spending list:** every purchase with category, room, quantity, price, transport cost, status (planned / found / bought) and a Kleinanzeigen link. Tick **Free** when you find something for free: it then costs nothing (only transport), and the page shows how much free finds saved you. Each part with items (furniture, kitchen, renovation, other) replaces its €/m² estimate. "Fill with starter list" adds a typical shopping list for the apartment.
- **Saved apartments as folders:** give each apartment you research a name and click **Save**. It becomes a folder you can share (see below).
- **AI from a listing link (side panel):** click **AI from a listing link** at the top, paste the link and click **Analyse listing**. The AI reads the page and its photos, including the floor plan (Grundriss), fills in every step (address, rents, deposit, rooms with sizes, floors and doors, kitchen, renovation), runs the calculator, reviews the deal (full or market-only), and saves it as a new apartment folder. A progress bar shows each stage. It costs about €0.40 per listing and takes 1½–2½ minutes. Always check step 2 afterwards: sizes not written on the plan are estimated.
- **AI review (optional add-on, step 7):** one click sends your inputs and the calculated results to Claude, which checks for unrealistic numbers, flags risks (including German rental law), gives a go / caution / no-go verdict and its own realistic monthly profit. You can add listing text as extra context.
- **Market only (ignore legal):** a second AI button that leaves rent caps and landlord rules out and gives the hard market numbers: low / typical / high rent per room, the whole-flat alternative, the real cost of the big purchases, and the monthly, year-1 and 5-year profit at market prices. Check the legal side separately before you sign.
- **Legal checks:** landlord's sublet permission (§540 BGB), deposit cap (§551 BGB), a rough **Mietpreisbremse** limit for your subtenants, and Zweckentfremdungsverbot for short-term rentals.

## Run it

### 1. Install (once)

You need [Node.js](https://nodejs.org) 20.12 or newer (check with `node -v`).

```bash
git clone https://github.com/HamzaMhirsi/zwischenmiete-temporary-sublet.git
cd zwischenmiete-temporary-sublet
npm install
```

### 2. Add your AI key (once)

The calculator works without a key; the key only turns on the **Analyse with AI** button.

1. Create a key at <https://openrouter.ai/settings/keys> (it starts with `sk-or-`) and add some credits at <https://openrouter.ai/settings/credits>.
2. Copy the template and open it:
   ```bash
   cp .env.example .env
   ```
3. Paste the key after the `=` sign and save:
   ```
   OPENROUTER_API_KEY=sk-or-v1-...
   ```

Optional settings in `.env`:

| Variable | What it does |
|---|---|
| `OPENROUTER_MODEL` | Model to use. Default `anthropic/claude-opus-5.5`. `anthropic/claude-sonnet-5.5` is about half the price. |
| `ANTHROPIC_API_KEY` | Use an Anthropic key (`sk-ant-…`, from <https://console.anthropic.com/settings/keys>) instead of OpenRouter. |
| `PORT` | Server port. Default `8765`. |

The key stays on your computer: the browser only talks to your local server, and `.env` is git-ignored, so it is never pushed to GitHub. Each analysis is one paid call (a few cents with Opus).

### 3. Start the server (every time)

```bash
npm start
```

Then open <http://localhost:8765>. The terminal prints `AI analysis enabled (anthropic/claude-opus-5.5 via openrouter)` if the key was found.

- **Stop the server:** press `Ctrl + C` in that terminal.
- **Changed `.env`?** Stop and start the server again; the key is only read at startup.
- **Port already in use?** Another copy is still running. Close it, or start on another port with `PORT=8766 npm start`.

Your form inputs are saved in the browser. **Reset** clears them.

### AI errors

| Message | Fix |
|---|---|
| AI is off: add your key | No key in `.env`, or the server was not restarted after adding it |
| Key was rejected | Typo in the key, or the key was deleted on OpenRouter |
| No credits left | Top up at <https://openrouter.ai/settings/credits> |
| Answer was not in the expected format | Click **Analyse with AI** again |

## Saved apartments (the local database)

Everything is stored as plain files you can open in Excel, Numbers or Google Sheets, zip up, or put in a shared Drive/Dropbox folder:

```
data/
├── apartments.csv                     ← overview of all apartments (one row each)
└── apartments/
    └── buckow-deutsche-wohnen-77m2/   ← one folder per apartment
        ├── apartment.json             ← all inputs, notes, last AI analysis
        ├── floorplan.csv              ← every space, its type, floor, and whether it can be let
        ├── spending.csv               ← the spending list (edit it by hand if you like)
        └── projection.csv             ← month-by-month cash projection
```

- `apartments.csv` is rebuilt on every save: address, sublet model (whole / per room), private rooms, rent, upfront cash, spending total, savings from free finds, monthly profit, break-even month, whether the goal is met, AI verdict.
- You can edit `spending.csv` directly (columns: `category, room, item, qty, unit_price_eur, free, transport_eur, total_eur, status, link, notes`; `free` is `yes`/`no`). Reopen the apartment on the page to load your changes.
- Files use commas. In German Excel, import via *Data → From Text/CSV* if everything lands in one column.

## Tests

```bash
npm test
```

## Project structure

| File | Purpose |
|---|---|
| `server.js` | Local server: serves the page, saves/opens apartment folders (`/api/apartments`), and `POST /api/analyze` (Claude review) |
| `index.html` | The input form, AI panel and results layout |
| `js/rules.js` | **All rules and default assumptions** (`PARAMS`) plus `calculate()` |
| `js/app.js` | Display only: reads the form, calls `Rules.calculate`, shows the results and AI analysis |
| `css/styles.css` | Styling (light and dark mode) |
| `tests/rules.test.cjs` | Unit tests for the rules |

## The rules

| Rule | What it does |
|---|---|
| R1 Distance | Straight-line km from the address to Alexanderplatz |
| R2 Zone | A < 5 km (inside the S-Bahn ring), B < 8 km, C < 13 km, D beyond |
| R3 Room rent | Zone base price for a 14 m² room, ±€15 for each m² above or below |
| R4 Whole apartment | Zone €/m² × size |
| R5 Furnishing | €/m² for bedrooms, common areas and kitchen, by furniture source, with a minimum per room and Kleinanzeigen transport |
| R6 Renovation | €/m² of total area (none, light or heavy) |
| R7 Growth | Yearly increases for sublet prices, your lease and running costs |
| R8 Exit value | Cumulative cash + deposit back + furniture residual value (5-year linear) |
| R9 Setup | First N months: you pay rent, no income |
| R10 Tax | Optional flat % on profit after furniture depreciation |
| R11 Spending list | Cost = qty × price unless found free, plus transport; a part with items replaces its €/m² estimate |
| R12 Starter list | Typical shopping list from rooms, kitchen, renovation level and furniture source |
| R13 Break-even goal | 6 months with kitchen, 9 without; shows the gap, max spending, or extra rent needed |
| R14 Floor plan | Which spaces are private rooms (own door, ≥ 9 m², not shared space); per room needs ≥ 2 of them, otherwise whole apartment only |
| L1–L4 Legal | Sublet permission, deposit cap, Mietpreisbremse estimate, Zweckentfremdung |

To change an assumption (for example room prices in a zone, or Kleinanzeigen €/m²), edit `PARAMS` at the top of `js/rules.js`.

## Disclaimer

All default prices are rough estimates for 2025/2026 and should be checked against real listings. This is not legal or tax advice. Subletting in Berlin is restricted by the Mietpreisbremse and needs the landlord's permission, so talk to a Mieterverein or a lawyer before signing a lease.
