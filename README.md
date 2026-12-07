# Retail Store Inventory Intelligence - Aurel StockSense

An inventory redistribution demo for Aurel, a fictional 100-store fashion retailer in India. It finds best-sellers about to run out and stock sitting idle, recommends transfers with freight and net value, and simulates the transfer orders end to end.

This folder is a static site for **GitHub Pages**. The same page runs in three ways:

- **In a browser:** open the GitHub Pages URL directly.
- **In Tableau Public (or Tableau Desktop):** as a dashboard extension via `aurel-stocksense.trex`.
- **In Tableau Cloud / Server:** if the workbook has the StockSense datasources, it queries them live; otherwise it uses the snapshot below.

All data is **synthetic** and lives in `data/` (100 stores, 800 SKU variants, ~35.7k store-SKU rows, 416 past transfers). Transfer orders are simulated and saved only in each viewer's browser.

## Published on GitHub Pages: 

 open `https://aashishcherian.github.io/aurel-stocksense/`. The app should load on its own.

If you use a different repository name, the URL changes to match; update it in step 2 below too.



Viewers are asked to allow the extension the first time they open it.

## Notes

- Tableau Public does not support viz extensions, so this version is a **dashboard extension** (a web page in a dashboard object). It does not read the workbook's data; it loads `data/*.csv` from this site.
- No external services: fonts, map and the Tableau Extensions API library are all served from this repository.
- The India map follows Survey of India boundaries, including Jammu & Kashmir, Ladakh, the North-East, Andaman & Nicobar Islands and Lakshadweep.
- To reset demo orders, clear the site data for the `github.io` page in your browser.
- Fonts (Marcellus, Jost, JetBrains Mono) are under the SIL Open Font License; see `fonts/OFL-*.txt`.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | The page |
| `src/app.js` | App and recommendation engine |
| `src/styles.css` | Aurel styling |
| `src/tableau.extensions.1.latest.min.js` | Tableau Extensions API library |
| `data/*.csv` | Synthetic data snapshot |
| `img/india-map.svg`, `img/icon.png` | Map and icon |
| `fonts/` | Bundled fonts and licences |
| `aurel-stocksense.trex` | Dashboard extension manifest for Tableau |
| `.nojekyll` | Tells GitHub Pages to serve files as they are |
