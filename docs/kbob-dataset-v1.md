# KBOB dataset, schema v1

lcadata.ch republishes the KBOB Ökobilanzdaten im Baubereich ([kbob.admin.ch](https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich)) as JSON. The data comes from KBOB / ecobau / IPB unchanged; lcadata.ch only parses and structures it. The TypeScript types live in [`app/lib/kbob/dataset.ts`](../app/lib/kbob/dataset.ts).

No API key is needed. CORS is open (`*`).

## Endpoints

| Request | Returns | Cache |
|---|---|---|
| `GET /api/v1/kbob/versions` | Published versions, newest first | 5 min |
| `GET /api/v1/kbob/materials` | The current dataset | 5 min |
| `GET /api/v1/kbob/materials?version=9.0` | The dataset for a KBOB label | 5 min |
| `GET /api/v1/kbob/materials?version=9.0-9ae2dfecbbc1` | One exact dataset by id | 1 day |
| `GET /api/v1/kbob/datasets/9.0-9ae2dfecbbc1.json` | The same, as a file download | 1 day |

An unknown or unpublished version answers `404 {"error": "..."}`. Responses by id are cached for a day, so a dataset unpublished later can still be served from a cache for up to 24 hours.

**Pin by id.** An id is `<KBOB label>-<first 12 hex of the source file's sha256>`, and the content behind an id never changes. A label can point at a new id if KBOB replaces the file under the same label. `current` moves when a new version is approved.

### `/versions`

```json
{
  "schemaVersion": 1,
  "current": "9.0-9ae2dfecbbc1",
  "versions": [
    {
      "id": "9.0-9ae2dfecbbc1",
      "version": "9.0",
      "publishedAt": "2026-07-14",
      "ingestedAt": "2026-12-13T08:53:55.292Z",
      "sha256": "9ae2dfec…",
      "sourceUrl": "https://www.kbob.admin.ch/…/kbob-oekobilanzdaten-baubereich-v9.0.xlsx",
      "materialsCount": 352,
      "warnings": 10,
      "current": true,
      "download": "/api/v1/kbob/datasets/9.0-9ae2dfecbbc1.json"
    }
  ]
}
```

## Dataset

```ts
{
  schemaVersion: 1,
  id: "9.0-9ae2dfecbbc1",
  source: { publisher, title, version: "9.0", publishedAt: "2026-07-14", url, sha256 },
  ingestedAt: "2026-12-13T08:53:55.292Z",
  indicators: { GWP: { unit, description }, ... },  // see below
  modules: { "A1-A3": "...", C: "..." },
  warnings: string[],                                // problems found in the source file
  materials: KbobMaterial[],
}
```

### Material

Real entry from V9.0:

```json
{
  "uuid": "1300707c-f4f2-4fdc-af3b-e31f5840f18e",
  "kbobId": "03.011",
  "name": { "de": "Kies gebrochen 1", "fr": "Gravier concassé 1", "en": null },
  "group": { "id": "03", "name": { "de": "Andere Massivbaustoffe", "fr": "Autres matériaux massifs", "en": null } },
  "unit": "kg",
  "density": { "value": 1450, "min": 1400, "max": 1500, "basis": "midpoint", "unit": "kg/m3", "raw": "1'400 - 1'500" },
  "disposal": { "kbobId": "91.062", "name": { "de": "Entsorgung, Kies und Sand", "fr": "Élimination, gravier et sable" } },
  "modules": {
    "A1-A3": { "GWP": 0.00501, "UBP": 24.6, "PERE": 0.0055, "PERM": 0, "PERT": 0.0055, "PENRE": 0.0321, "PENRM": 0, "PENRT": 0.0321 },
    "C": { "GWP": 0.0126, "UBP": 40.2, "PERT": 0.00226, "PENRT": 0.0526 }
  },
  "totals": { "GWP": 0.0176, "UBP": 64.8, "PERT": 0.00776, "PENRT": 0.0847 },
  "biogenicCarbon": 0
}
```

| Field | Meaning |
|---|---|
| `uuid` | Lowercase. Stable across KBOB versions; use it as the key. |
| `kbobId` | KBOB "ID-Nummer". Three segments (`02.002.01`) mark a manufacturer-specific entry. |
| `name.en`, `group.name.en` | `null` until KBOB publishes English names. |
| `unit` | Declared unit (KBOB "Bezug"): `kg`, `m2`, `m`, `m3`, `Stk.` (as KBOB spells them). `null` when KBOB leaves it empty; such rows also appear in `warnings`. |
| `density.value` | The number to compute with. For a range it is the midpoint and `basis` is `"midpoint"`. `min`/`max` and `raw` keep what KBOB wrote. `basis: "none"` means no density. |
| `density.unit` | From the group heading, e.g. `kg/m3` or `kg/m2`. `null` when the group declares none. |
| `modules` | Values per declared unit, by EN 15804 module. |
| `totals` | KBOB's own total column, not recomputed. |
| `biogenicCarbon` | kg C stored in the product. Never netted into GWP. |

Any indicator value can be `null` when KBOB leaves the cell empty or writes text; text cells appear in `warnings`.

## Indicators and modules

| Key | Unit | Meaning |
|---|---|---|
| `GWP` | kg CO2-eq | IPCC GWP 100a as KBOB reports it. **Excludes biogenic CO2 uptake, so it is not EN 15804+A2 GWP-total.** |
| `UBP` | UBP'21 | Swiss ecological scarcity 2021. Not an EN 15804 indicator. |
| `PERE`, `PERM`, `PERT` | kWh oil-eq | Renewable primary energy: as energy carrier, as material, total. |
| `PENRE`, `PENRM`, `PENRT` | kWh oil-eq | Non-renewable primary energy: as energy carrier, as material, total (grey energy). |

| Module | KBOB column |
|---|---|
| `A1-A3` | Herstellung (production, cradle to gate). Has all eight indicators. |
| `C` | Entsorgung (end of life). KBOB does not split it into C1-C4. Has `GWP`, `UBP`, `PERT`, `PENRT`. |

KBOB publishes no B or D modules. Primary energy is in kWh oil-eq as KBOB publishes it; multiply by 3.6 for MJ.

## Versioning

`schemaVersion` changes only for a breaking change to this shape. New optional fields can appear within v1. When KBOB switches to full EN 15804 indicators (e.g. GWP-total, -fossil, -biogenic, more modules), that becomes schema v2 at `/api/v2/`, and v1 stays as it is.

## The older `/api/kbob/*` routes

`/api/kbob/materials` and the routes next to it keep their flat pre-v1 shape (`nameDE`, `gwpTotal`, `ubp21Total`, …) for existing consumers. New integrations should use v1.
