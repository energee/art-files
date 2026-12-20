# Captiva user guide

The Fumadocs site for using Captiva: masters, layers, preview, export, the generate CLI.

## Develop

```bash
# from the repository root. Always `npm ci`: an install that drifted from
# package-lock.json can fail `next build`.
npm ci --prefix docs-site
npm run dev --prefix docs-site

# or from this directory
npm ci
npm run dev
```

Open http://localhost:3000/art-files/guide/docs/. Development uses the same
`/art-files/guide` base path as hosting. `/art-files/guide/` forwards to the guide.

## Build and host

From this directory:

```bash
npm run types:check
npm run build
```

The Next.js static export writes `out/docs/index.html` and the remaining pages,
assets, search index, social images, sitemap, robots and Markdown endpoints under
`out/`. Publish the **contents** of `out/` at `/art-files/guide/`, alongside the app
at `/art-files/app/`. The guide home is
https://energ.ee/art-files/guide/docs/.

No Next.js server, proxy or API runtime is required. Serve directory `index.html`
files and keep `_next/` in the published output (GitHub Pages needs `.nojekyll` at
the published site's root). `next start` does not serve a static export; use
`npm run dev` for local development, or mount `out/` at `/art-files/guide/` with a
static web server to preview the built files.

Search uses Fumadocs' exported static index at `/art-files/guide/api/search`,
loaded and searched in the browser. Internal navigation and imported screenshots
retain the hosting prefix; public assets such as the logo include it explicitly.
The landing page uses an HTML refresh plus a normal link, so it also works on a
static host without redirect rules. Markdown is served at `llms.txt`,
`llms-full.txt` and `llms.mdx/docs/.../content.md`; content negotiation and `.md`
rewrites are not available on a static host.

Canonical metadata, social images, `sitemap.xml` and `robots.txt` default to the
public origin `https://energ.ee`. To use another origin, set `SITE_URL` **before
building**, for example `SITE_URL=http://localhost:3000 npm run build`. It is an
origin, not a path: the configured `/art-files/guide` prefix is added separately.

Pages live in [`content/docs`](content/docs). The root README keeps the small technical bits: install, generate, CMYK, layout.
