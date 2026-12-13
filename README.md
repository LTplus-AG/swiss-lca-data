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
- Slack workspace (for notifications and approval workflow)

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
CRON_SECRET=...            # Vercel sends it to /api/cron/kbob; without it the cron is refused
SLACK_WEBHOOK_URL=...      # where "new version waits for approval" is posted
SLACK_SIGNING_SECRET=...   # verifies the Approve/Reject button clicks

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

## Data Source

This application uses data from KBOB (Koordinationskonferenz der Bau- und Liegenschaftsorgane der öffentlichen Bauherren). The data is not created or verified by us. For more information, visit [KBOB: Ökobilanzdaten im Baubereich](https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich).

## KBOB Data Ingestion

All of it lives in `app/lib/kbob/` behind `kbob()` (`app/lib/kbob/index.ts`); the API routes only call it.

1. **Check** (daily Vercel cron, `GET /api/cron/kbob`): reads the KBOB download page, downloads the newest xlsx and hashes it.
2. **Parse and validate**: the header block must match the known KBOB layout, the version the file declares must match its label on the KBOB page, every material ID must match its group heading, and there must be at least 200 materials, or the import fails. Smaller problems become warnings stored with the dataset.
3. **Store** as *pending* under `kbob/v1/<version>-<sha256 prefix>/<ingest id>/` in Blob. Nothing is served yet.
4. **Approve or reject** in Slack or with `POST /api/kbob/approve-version`. Approving makes the version current; approving an older stored version is the rollback.

A file KBOB replaces under the same label becomes a separate pending record. Slack buttons only act on pending records and never move current backwards. A label in approve or reject means its pending record; unpublishing an approved record takes its record id (`9.0-9ae2dfecbbc1`). Reads fail until a version is approved, so clients never cache an empty list. Blob URLs, pending ones included, are public but unlisted; the API serves only approved records.

Admin routes take an `ADMIN_API_KEYS` key as `Authorization: Bearer <key>`:

| Route | Body | Effect |
|---|---|---|
| `GET /api/cron/kbob` | | Run the daily check now |
| `POST /api/kbob/ingest` | `{ "version": "8.02" }` | Store a listed KBOB release as pending |
| `POST /api/kbob/approve-version` | `{ "action": "approve" \| "reject", "version": "9.0", "current": true }` | Publish (and by default make current) or reject |

Slack setup: create an app at [api.slack.com/apps](https://api.slack.com/apps), enable Incoming Webhooks (`SLACK_WEBHOOK_URL`) and Interactivity with the request URL `https://www.lcadata.ch/api/slack/interactive`, and set its signing secret as `SLACK_SIGNING_SECRET`.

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
