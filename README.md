# Swiss LCA Data

A web application providing access to environmental impact data for construction materials, sourced from KBOB (Koordinationskonferenz der Bau- und Liegenschaftsorgane der öffentlichen Bauherren).

## Features

- **Material Search**: Search and filter construction materials by various criteria
- **Data Explorer**: Interactive visualization of environmental impact data
- **BIM Integration**: Tools for integrating LCA data with BIM software
- **API Access**: RESTful API for programmatic access to the data
- **Automated Data Updates**: Daily checks for new KBOB data versions with approval workflow

## Prerequisites

- Node.js 24 (see `.nvmrc`; Vercel builds use `engines.node`)
- npm or yarn
- Vercel account (for KV storage)
- Clerk account (for authentication)
- GitHub Actions (daily KBOB check and its approval gate)

## Environment Variables

Create a `.env.local` file:

```bash
# Vercel KV + Blob (KBOB version state and datasets)
KV_REST_API_URL=...
KV_REST_API_TOKEN=...
BLOB_READ_WRITE_TOKEN=...

# Clerk
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=...
CLERK_SECRET_KEY=...

# Admin keys for ingest/approve/check (comma-separated). GET reads are public and
# need no key. Old API_KEYS values that clients still send are ignored.
ADMIN_API_KEYS=admin1

# KBOB update path
CRON_SECRET=...            # the GitHub workflow sends it to /api/cron/kbob; without it the check is refused

# Local development without Vercel storage
KBOB_STORE_DIR=.kbob-store
```

## Getting Started

1. Clone the repository:

```bash
git clone https://github.com/louistrue/swisslcadata.git
cd swisslcadata
```

2. Install dependencies:

```bash
npm install
# or
yarn install
```

3. Run the development server:

```bash
npm run dev
# or
yarn dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## API Documentation

For detailed API documentation, visit `/api-access` in the web application.

## Contributing

Contributions are welcome! Please read our [Contributing Guidelines](CONTRIBUTING.md) before submitting a pull request.

## Data Sources

- **KBOB**: This application uses data from KBOB (Koordinationskonferenz der Bau- und Liegenschaftsorgane der öffentlichen Bauherren). The data is not created or verified by us. For more information, visit [KBOB: Ökobilanzdaten im Baubereich](https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich).
- **ÖKOBAUDAT**: This application also mirrors pinned official CSV releases of [BMWSB / BBSR ÖKOBAUDAT](https://www.oekobaudat.de/) byte-for-byte without modification. lcadata.ch is not affiliated with BMWSB or BBSR. See [ÖKOBAUDAT Terms of Use](https://www.oekobaudat.de/en/guidance/data-users.html) (data is primarily intended for performing life cycle assessment of buildings, not of building products).

## Unmodified ÖKOBAUDAT releases

- `GET /api/oekobaudat/releases`: JSON index of hosted releases with `release`, `uuid`, `releaseDate`, `retrievedAt`, `sha256`, `sizeBytes`, `gzipSizeBytes`, `sourceName`, `sourceUrl`, `termsUrl`, `scopeNote`, and `affiliationNotice`.
- `GET /api/oekobaudat/releases/<release>` (e.g. `OBD_2024_III`): serves the official ÖKOBAUDAT CSV **unmodified, byte-for-byte** with CORS (`Access-Control-Allow-Origin: *`), immutable caching (`public, max-age=31536000, s-maxage=31536000, immutable`), `ETag`, provenance headers (`X-Oekobaudat-*`), and compressed transfer (`Content-Encoding: gzip`) when the client accepts `gzip`. Pass `?meta=1` for that release's JSON metadata record.
- No ÖKOBAUDAT data files are committed to Git. Upload a pinned release into Vercel Blob + KV (or a local store via `OEKOBAUDAT_STORE_DIR` / `KBOB_STORE_DIR`) with:

```bash
npm run oekobaudat -- upload OBD_2024_III --file /path/to/OBD_2024_III.csv
npm run oekobaudat -- list
```

The uploader verifies the SHA-256 against the pinned digest in `app/lib/oekobaudat/releases.ts` and verifies lossless gzip round-trip identity before writing to storage.

## Dataset documents for clients

`GET /api/kbob/datasets/<key>` serves one KBOB edition as a `lcadata/dataset@1` document, the shape `@ifc-lite/lca` reads with `parseDataset`. `<key>` is a KBOB label (`9.0`), the long edition key (`2009-1-2022-v9.0`, that is `2009-1-2022-v` plus the label), or `current` / `latest`. The document's `version` is always the long key, which `@ifc-lite/lca` pins on; `kbobVersion` is KBOB's label. Rows without a supported unit or a complete set of factors are left out and listed in `excluded` (6 in 9.0). It carries the `attribution` clients must show; see [/terms](https://www.lcadata.ch/terms). Responses have an ETag and are cacheable for minutes, not forever: a label can be re-published.

Only records read by the current `PARSER_REVISION` are served; an older record answers 503 until its file is re-ingested and approved. The daily check does that for KBOB's newest file. For older labels: `npm run kbob -- ingest 8.02 && npm run kbob -- approve 8.02 --not-current`. A later parser revision of the same file takes the label from the earlier one.

Check it against `@ifc-lite/lca`'s bundled file: `npm run kbob:parity -- <kbob-2009-1-2022-v9.0.json> [<document URL>]` (without a URL it builds the document from `test/fixtures/kbob-v9.0.xlsx`).

## KBOB Data Ingestion

All of it lives in `app/lib/kbob/` behind `kbob()` (`app/lib/kbob/index.ts`); the API routes only call it.

1. **Check** (daily GitHub workflow `kbob-update`, `GET /api/cron/kbob`): reads the KBOB download page, downloads the newest xlsx and hashes it.
2. **Parse and validate**: the header block must match the known KBOB layout, the version the file declares must match its label on the KBOB page, every material ID must match its group heading, and there must be at least 200 materials, or the import fails. Smaller problems become warnings stored with the dataset.
3. **Store** as *pending* under `kbob/v1/<version>-<sha256 prefix>/<ingest id>/` in Blob. Nothing is served yet.
4. **Approve or reject** in GitHub (below) or with `POST /api/kbob/approve-version`. Approving makes the version current; approving an older stored version is the rollback.

A file KBOB replaces under the same label becomes a separate pending record. So does a known file after a parser fix: bumping `PARSER_REVISION` (`app/lib/kbob/workbook.ts`) gives it a new record id ending in `-r<n>`, and the next check offers it for approval like a re-upload. The GitHub approval only acts on pending records and never moves current backwards. A label in approve or reject means its pending record; unpublishing an approved record takes its record id (`9.0-9ae2dfecbbc1`). Reads fail until a version is approved, so clients never cache an empty list. Blob URLs, pending ones included, are public but unlisted; the API serves only approved records.

Admin routes take an `ADMIN_API_KEYS` key as `Authorization: Bearer <key>`:

| Route | Body | Effect |
|---|---|---|
| `GET /api/cron/kbob` | | Run the daily check now |
| `POST /api/kbob/ingest` | `{ "version": "8.02" }` | Store a listed KBOB release as pending |
| `POST /api/kbob/approve-version` | `{ "action": "approve" \| "reject", "version": "9.0", "current": true \| false \| "unless-older", "onlyPending": false }` | Publish (and by default make current) or reject |

### Approval in GitHub

`.github/workflows/kbob-update.yml` runs every morning:

1. **check** calls `GET /api/cron/kbob`. A new file is stored as pending, and the run page shows its version, material count, warnings and what it changes against the current dataset.
2. **approve** waits in the `kbob-approval` environment. GitHub notifies the required reviewers (email, web, mobile app). *Approve and deploy* publishes exactly the record the check stored; *Reject* leaves it pending, and the next morning asks again. A newer run replaces a waiting one.
3. To reject a file for good, run the workflow by hand with the record id (`9.0-9ae2dfecbbc1`) as the `reject` input. That also needs a reviewer.

When KBOB's newest file is already decided, the check offers the newest pending record of a label with nothing approved (a backfill) instead, unless a later file came in under that label. A failed check fails the run and offers nothing, and GitHub emails about failed scheduled runs. GitHub disables scheduled workflows after 60 days without repository activity and emails first; re-enable it on the Actions tab. All steps are in `scripts/kbob-gh.sh`, which runs the same way locally.

Setup, once:

- Repository secret `KBOB_CRON_SECRET`: the same value as `CRON_SECRET` in Vercel.
- Environment `kbob-approval`: add the required reviewers, allow only the `main` branch, and add the environment secret `KBOB_ADMIN_KEY`, one of the `ADMIN_API_KEYS` values. Only approved jobs can read it.
- Optional repository variable `KBOB_API_URL` to point the workflow elsewhere (default `https://www.lcadata.ch`).

`.github/workflows/kbob-e2e.yml` runs the unit tests and tests all of this on pull requests that touch the paths it lists: it builds the app, starts it with a throwaway file store, and runs `scripts/kbob-e2e.sh` against the live KBOB site through the same script.

The same commands run locally against a directory store:

```bash
KBOB_STORE_DIR=.kbob-store npm run kbob -- check
KBOB_STORE_DIR=.kbob-store npm run kbob -- approve 9.0
npm test
```

### Seeding a new store

A new store (such as the first deploy of `kbob:v1:*`) serves nothing until something is approved. Seed it before deploying:

```bash
vercel env pull .env.local --environment=production   # the CLI loads .env.local
npm run kbob -- ingest 9.0 && npm run kbob -- approve 9.0 &&
for v in 8.02 8.0 7.0 6.2 6.0 5.0; do   # stops at the first failure; rerun from there
  npm run kbob -- ingest $v && npm run kbob -- approve $v --not-current || { echo "Failed at $v"; break; }
done
```

## License

This project is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0) - see the [LICENSE](LICENSE) file for details.

## Deploy on Vercel

The easiest way to deploy this app is to use the [Vercel Platform](https://vercel.com/new) from the creators of Next.js.

Check out the [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
