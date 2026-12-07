# Retail Store Inventory Intelligence - Aurel StockSense

An inventory redistribution demo for Aurel, a fictional 100-store fashion retailer in India. It finds best-sellers about to run out and stock sitting idle, recommends transfers with freight and net value, and simulates the transfer orders end to end.

This folder is a static site for **GitHub Pages**. The same page runs in three ways:

- **In a browser:** open the GitHub Pages URL directly.
- **In Tableau Public (or Tableau Desktop):** as a dashboard extension via `aurel-stocksense.trex`.
- **In Tableau Cloud / Server:** if the workbook has the StockSense datasources, it queries them live; otherwise it uses the snapshot below.

All data is **synthetic** and lives in `data/` (100 stores, 800 SKU variants, ~35.7k store-SKU rows, 416 past transfers). Transfer orders are simulated and saved only in each viewer's browser.

## 1. Publish on GitHub Pages

1. Create a **public** repository named `aurel-stocksense`.
2. Upload everything in this folder to the root of the repository, including the hidden `.nojekyll` file.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. After a minute or two, open `https://YOUR-GITHUB-USERNAME.github.io/aurel-stocksense/`. The app should load on its own.

If you use a different repository name, the URL changes to match; update it in step 2 below too.

## 2. Point the extension manifest at your site

Open `aurel-stocksense.trex` in a text editor and replace:

- `YOUR-GITHUB-USERNAME` (two places) with your GitHub username;
- `you@example.com` with a contact email.

Keep the URL on `https://` and ending in `/`.

## 3. Add it to a Tableau Public dashboard

1. In **Tableau Public** (desktop app), connect to a data source. `data/stores.csv` works; Tableau Public needs one for the workbook.
2. Build any simple sheet, then create a **Dashboard**. Set its size (for example *Fixed* 1400 × 900, or *Automatic*).
3. Drag the **Extension** object onto the dashboard, choose **Access Local Extensions**, and select `aurel-stocksense.trex`.
4. When prompted, **Allow** the extension. StockSense loads inside the dashboard object.
5. Hide the helper sheet if you like, then **File → Save to Tableau Public**.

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
