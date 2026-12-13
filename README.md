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

## Public API

KBOB data is public: `GET` reads under `/api/` work without a key, with open CORS. The exceptions: `GET /api/cron/kbob` needs `CRON_SECRET` or an admin key, and `/api/kbob/versions` fills `pendingVersion` only for an admin key. New integrations should use the versioned contract in [docs/kbob-dataset-v1.md](docs/kbob-dataset-v1.md) (`/api/v1/kbob/versions`, `/api/v1/kbob/materials`, `/api/v1/kbob/datasets/<id>.json`). The flat `/api/kbob/*` routes stay for existing consumers. Rate limiting is best effort: about 300 requests per 15 minutes per IP, counted per server instance.

## KBOB Data Ingestion

All of it lives in `app/lib/kbob/` behind one interface (`kbob()` in `app/lib/kbob/index.ts`); the API routes only call it.

1. **Check** (daily Vercel cron, `GET /api/cron/kbob`): reads the KBOB download page, takes the highest version, downloads the xlsx and hashes it.
2. **Parse and validate**: the header block must match the known KBOB layout column by column, or the import fails. Fewer than 200 materials also fails. Smaller problems (no unit, duplicate UUID) become warnings stored with the dataset.
3. **Store** as *pending*: the dataset is written once to Blob under `kbob/v1/<version>-<sha256>/`. Nothing is served yet.
4. **Approve or reject** in Slack (buttons) or with `POST /api/kbob/approve-version`. Approving makes the version current; approving an older stored version is the rollback.

Each stored file is a record `<version>-<sha256 prefix>`. If KBOB replaces a file without changing its version label, the check stores the new file as a separate pending record and says so in Slack; the approved one keeps being served until the new one is approved. Slack buttons only act on pending records, and approving an older label from Slack publishes it without making it current, so a click cannot roll back the current version. Approve and reject by label act on the pending record for that label first; unpublishing an approved record needs its record id. Every daily check posts a reminder to Slack for each record still pending. Until a version is approved, the read routes answer with an error rather than an empty list. Blob URLs (including pending ones linked from Slack) are public but unlisted; the API only serves approved records.

Admin routes (`ADMIN_API_KEYS` key as `Authorization: Bearer <key>`):

| Route | Body | Effect |
|---|---|---|
| `POST /api/kbob/check-new-version` | | Run the daily check now |
| `POST /api/kbob/ingest` | `{ "version": "8.02" }` | Store a listed KBOB release as pending |
| `POST /api/kbob/approve-version` | `{ "action": "approve" \| "reject", "version": "9.0", "current": true }` | Publish (and by default make current) or reject |

The same commands run locally against a directory store:

```bash
KBOB_STORE_DIR=.kbob-store npm run kbob -- check
KBOB_STORE_DIR=.kbob-store npm run kbob -- approve 9.0
npm test
```

### First deploy of this store

The store uses new keys (`kbob:v1:*` in KV, `kbob/v1/` in Blob) and does not read the old ones, so the read routes answer 500 until a version is approved. The old deployment never reads the new keys, so seed them **before** deploying:

```bash
vercel env pull .env.local --environment=production   # the CLI loads .env.local
npm run kbob -- check && npm run kbob -- approve 9.0
for v in 8.02 8.0 7.0 6.2 6.0 5.0; do npm run kbob -- ingest $v && npm run kbob -- approve $v --not-current; done
```

The loop keeps `?version=<label>` working for the older labels KBOB still lists. 4.0 is no longer on the KBOB page and is not restored.

## License

This project is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0) - see the [LICENSE](LICENSE) file for details.

## Deploy on Vercel

The easiest way to deploy this app is to use the [Vercel Platform](https://vercel.com/new) from the creators of Next.js.

Check out the [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Slack Integration

1. Create a Slack app at [api.slack.com/apps](https://api.slack.com/apps).
2. Enable Incoming Webhooks; set the webhook URL as `SLACK_WEBHOOK_URL`.
3. Enable Interactivity with the request URL `https://www.lcadata.ch/api/slack/interactive`.
4. Set the app's signing secret as `SLACK_SIGNING_SECRET`. Unsigned requests are refused.
