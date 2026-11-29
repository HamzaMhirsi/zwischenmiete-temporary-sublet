# Berlin Sublet Calculator

Calculates what renting a Berlin apartment and subletting it (per room or as a whole) is worth over the years.

## Run

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765. Inputs are saved in the browser automatically.

## Files

- `js/rules.js`: **all rules and default assumptions** (rules as code). Change prices, zones and €/m² rates in `PARAMS`.
- `js/app.js`: the web form and results display only. It contains no calculations.
- `tests/rules.test.js`: run with `node --test tests/rules.test.js`.

## Rules

| Rule | What it does |
|---|---|
| R1 Distance | Straight-line km from the address (geocoded via OpenStreetMap) to Alexanderplatz |
| R2 Zone | A < 5 km, B < 8 km, C < 13 km, D beyond. Sets market prices and the Mietspiegel |
| R3/R4 Market rent | Room rent by zone ± €15 per m² vs. a 14 m² room, or whole apartment €/m² |
| R5 Furnishing | €/m² for bedrooms / common areas / kitchen, by source (new, mix, Kleinanzeigen), min per room |
| R6 Renovation | €/m² of total area |
| R7 Growth | Yearly sublet price, own-lease and running-cost increases |
| R8 Exit value | Cumulative cash + deposit back + furniture residual (5-year linear) |
| R9 Setup | First N months: you pay rent, no income |
| R10 Tax | Optional flat % on profit after furniture depreciation |
| L1–L4 Legal | Sublet permission, deposit cap (§551), Mietpreisbremse estimate, Zweckentfremdung |

All defaults are rough estimates, not legal or tax advice.
