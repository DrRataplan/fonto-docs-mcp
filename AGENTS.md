# fonto-docs-mcp

MCP server (and plain HTTP API) that makes [Fonto XML documentation](https://documentation.fontoxml.com/) readable by AI tools. The Fonto docs site is a JS SPA — this server fetches the underlying XML files directly and converts them to Markdown on demand.

## Commands

```bash
npm start        # production server (port 8080 or $PORT)
npm run dev      # auto-restart on file changes
npm test         # unit tests via Node.js built-in test runner
```

## Source files

| File | Responsibility |
|---|---|
| `src/fonto.js` | Fetches XML from `documentation.fontoxml.com/static/xml/latest/<slug>.xml`, parses it with slimdom + fontoxpath, and renders it to Markdown. Also calls the Fonto search API, and resolves API symbol names to pages via exact title match against the catalog (`findApiMatches`, `lookupApi`). |
| `src/mcp.js` | MCP protocol handler. Defines tools (`search_fonto_docs`, `get_fonto_page`, `lookup_api`, `list_pages`), the `fonto://catalog` resource, and the `fonto://page/{slug}` resource template. Routes requests to `fonto.js`. |
| `src/server.js` | HTTP server. Routes: `POST /mcp`, `GET /search`, `GET /page/:slug`, `GET /api/:name`, `GET /catalog`, `GET /openapi.json`, `GET /llms.txt`, `GET /robots.txt`, `GET /sitemap.xml`, `GET /.well-known/mcp/server-card.json`, `GET /health` (not `/healthz` — reserved by GCP; exempt from rate limiting), `GET /`, `GET /privacy`. |
| `src/static/` | Files served by `server.js`: `index.html` (landing page; `{{SECTION_GRID}}` is filled from `SECTIONS` in `server.js`), `privacy.html`, `llms.txt`, `favicon.svg`, `og-image.svg`. `og-image.png` and `favicon.png` are rendered from the SVGs during the Docker build. The favicon doubles as the MCP server icon (`SERVER_ICONS` in `mcp.js`, also in `server.json`). |
| `src/fonto.test.js` | Unit tests for `xmlToMarkdown`, `lookup_api` name matching, and the MCP handler in `mcp.js`, using Node.js built-in test runner (no extra dependencies). |

## XML → Markdown pipeline

Fonto XML has three document shapes:

- **API pages** — root element is `<type>`. Rendered by `renderApiPage()`: extracts members, parameters, return types, descriptions, code examples, and cross-references.
- **Operation pages** — root element is `<operation> | <operation-step>`. Rendered by `renderOperationPage()`: extracts name, summary, description, user-facing UI metadata, typed arguments (operation data), return type, steps, code examples, and cross-references.
- **DITA pages** — root element is `topic | task | concept | reference`. Rendered by `renderDitaPage()`: extracts title, shortdesc, body sections, steps, and code examples.

`xmlToMarkdown(xml, slug)` is the entry point — it dispatches based on root element name. While rendering it logs WARNING-severity diagnostics as structured JSON on stdout (picked up by Cloud Logging): `empty_page` when a page renders to nothing beyond the title/source header, and `element_skipped` whenever an element carrying text is dropped.

## Caching

Page content (`get_fonto_page`) is cached in-process for 10 minutes (max 200 entries, expired entries evicted on overflow) to absorb same-session refetches. The page catalog (`list_pages`, `fonto://catalog`) is fetched once from the Fonto search index on first use and held in the `catalogCache` module variable for the lifetime of the process. Tests that hit the network are slow and fragile — prefer unit tests with fixture XML.

## Deployment

Deployed to Google Cloud Run via `.github/workflows/deploy.yml` using Workload Identity Federation (no stored service account keys). The live server is at `https://fonto-docs.elliat.nl/`.

Every push to `main` triggers these pipelines after the test gate:
1. **deploy-gcp** — builds a Docker image, pushes to Artifact Registry, deploys to Cloud Run
2. **release-npm** — runs semantic-release on Node 26 (pinned; `latest` breaks semantic-release), publishes to npm via OIDC (no stored token)
3. **publish-mcp-registry** — publishes `server.json` to the MCP Registry once deploy-gcp and release-npm succeed

## Commit conventions

This repo uses [Conventional Commits](https://www.conventionalcommits.org/). semantic-release reads commit messages to decide whether to cut a new npm release:

| Prefix | npm release |
|---|---|
| `feat:` | minor (0.x.0) |
| `fix:`, `perf:`, `revert:` | patch (0.0.x) |
| `feat!:` or `BREAKING CHANGE:` in body | major (x.0.0) |
| `chore:`, `ci:`, `docs:`, `refactor:`, `style:`, `test:` | **none** |

Use `chore:` or `ci:` for housekeeping commits that should not trigger a release.
