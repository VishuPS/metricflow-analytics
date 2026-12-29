# Metrillix API

Companies call the API from their backend. A single bearer key authorizes Compare, Validate, Extract, Convert, and Clean against the same monthly quota on the hosted API. Set `METRILLIX_API_URL` to `https://metrillix-api.onrender.com` and keep `METRILLIX_API_KEY` in the company's server environment. An automation platform can use the same HTTP method, bearer authorization, and multipart fields.

## API plans and checkout

| Plan         | Requests per UTC calendar month | EUR per month |
| ------------ | ------------------------------: | ------------: |
| Free         |                             200 |             0 |
| Starter      |                           2,000 |          9.99 |
| Professional |                          10,000 |         24.99 |
| Business     |                          50,000 |         59.99 |

Send an authenticated `GET /v1/billing/plan` to read the current plan, remaining allowance, and checkout availability. Send `POST /v1/billing/checkout` with `{"plan":"starter"}` (or `professional` or `business`) and open the returned Stripe URL. For an existing subscription, `POST /v1/billing/portal` returns the Stripe customer portal URL. Billing requests do not use processing quota. The owner key bypasses the customer allowance and still shares the service's processing slots.

The Stripe setup belongs to the API quota Worker. In Stripe, create three distinct prices for this API with EUR, a monthly interval, and the amounts above. Configure the API Worker with `API_STRIPE_STARTER_PRICE`, `API_STRIPE_PROFESSIONAL_PRICE`, and `API_STRIPE_BUSINESS_PRICE`. Set `API_STRIPE_KEY` as a Worker secret with access to read prices and subscriptions and create customers, Checkout Sessions, and customer portal sessions. Enable the Stripe customer portal and configure its supported subscription actions for those API prices.

Create a Stripe webhook at the quota Worker's `/stripe/webhook` for `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Set `API_STRIPE_WEBHOOK_SECRET` as another Worker secret. Use matching Stripe modes and separate data for sandbox and live configurations. Set `API_BILLING_RETURN_URL` to the public API's `/v1/billing/return` URL and enable `API_BILLING_ENABLED=true` when the catalog and webhook are ready. The D1 allowance changes only after the Worker verifies Stripe's signature and rechecks the subscription on Stripe.

## Convert and clean files

Use Convert when the next system expects another format. The response is the converted file. Choose `csv`, `tsv`, `xlsx`, or `json`.

```bash
curl --fail-with-body --request POST "${METRILLIX_API_URL}/v1/convert" \
  --header "Authorization: Bearer ${METRILLIX_API_KEY}" \
  --form 'file=@supplier.xlsx' \
  --form-string 'format=csv' \
  --output supplier.csv
```

Clean applies the steps in the order you specify and returns JSON with `table` and `summary` fields.

```bash
curl --fail-with-body --request POST "${METRILLIX_API_URL}/v1/clean" \
  --header "Authorization: Bearer ${METRILLIX_API_KEY}" \
  --form 'file=@supplier.csv' \
  --form-string 'steps=[{"op":"trim","columns":["Name"]},{"op":"remove_empty"},{"op":"dedupe","columns":["SKU"]}]'
```

- `trim` trims leading and trailing whitespace in the text columns you name.
- `remove_empty` drops rows with no stored values. Trim selected whitespace-only fields first when needed.
- `dedupe` keeps the first row for each exact typed key. Omit `columns` to use the whole row. Blank keys can match other blank keys, so review the key columns before running the step.

Both operations accept UTF-8 CSV, TSV, JSON, or XLSX. Supply a one-based `sheet` when an XLSX workbook has several sheets. Request bodies are limited to 15 MiB. Converted files and cleaned table data have a 4 MiB output limit. CSV and TSV outputs protect formula-like cells by prefixing an apostrophe. Extract handles one page of a supplied text-based PDF per request. Images and scans need OCR.

## Compare and validate supplier files

A purchasing system can send two price lists to Compare, show the changes to a buyer, and validate the new file before importing it.

```bash
curl --fail-with-body --request POST "${METRILLIX_API_URL}/v1/compare" \
  --header "Authorization: Bearer ${METRILLIX_API_KEY}" \
  --form 'before=@supplier-old.csv' \
  --form 'after=@supplier-new.csv' \
  --form-string 'key=SKU'

curl --fail-with-body --request POST "${METRILLIX_API_URL}/v1/validate" \
  --header "Authorization: Bearer ${METRILLIX_API_KEY}" \
  --form 'file=@supplier-new.csv' \
  --form-string 'rules=[{"column":"SKU","required":true,"unique":true},{"column":"Price","required":true,"type":"decimal","min":0}]'
```

Compare returns row counts under `summary`, schema changes under `schema`, and cell-level changes under `differences`. Repeat the `key` field for a composite key. Key values are compared exactly and duplicate nonempty keys are rejected.

HTTP 200 from Validate means the checks ran. Check `valid` before importing, and use `issues` to show the rows and columns that need review. A rule can specify `required`, `unique`, `type`, `min`, `max`, `allowed`, `pattern`, and `dateFormat`. Supported types are `any`, `string`, `integer`, `decimal`, `boolean`, `date`, `email`, and `url`. Use `allowExtra=false` to flag columns without a declared rule.

Both operations accept UTF-8 CSV, TSV, JSON, or XLSX in a multipart request up to 15 MiB in total. Spreadsheet files use the first row as headers. With a multisheet workbook, choose a one-based worksheet using `beforeSheet` or `afterSheet` for Compare, or `sheet` for Validate. CSV and TSV values stay as text, including leading zeros. Report row numbers start at 1 for the first data row. Reports that exceed 4 MiB of schema and change events or validation issues return an error so callers can split the input.

## Send a PDF

```bash
curl --fail-with-body --request POST "${METRILLIX_API_URL}/v1/extract?page=1" \
  --header "Authorization: Bearer ${METRILLIX_API_KEY}" \
  --header 'Content-Type: application/pdf' \
  --data-binary '@supplier-prices.pdf'
```

By default, the API picks a range from the page and uses its first line for column names. To choose a range explicitly, send both `firstLine` and `lastLine` as one-based, inclusive source line numbers. Use `header=none` for generated column names. The Extract web workspace can show the numbered source lines for the same PDF. The response includes the selected page, source line range, column names, an array of rows, and review warnings. Read rows by column position and route ambiguous results for review before importing.

The pilot accepts up to 15 MiB per file, 100 pages per document, 500 source lines per page, and 30 columns per table. Scanned pages without selectable text and password-protected documents return a descriptive error. See the [OpenAPI contract](openapi.yaml) for schemas and error responses.

## Run a pilot instance

Run these commands from `crypto-frontend` with Node.js 24 or later and the project's pnpm dependencies installed.

```bash
pnpm install --frozen-lockfile
pnpm extract:api:build
pnpm extract:api:key acme 100
```

The key command generates one random bearer key and a client configuration record. Give the bearer key to the pilot customer's server operator privately. Set `EXTRACT_API_CLIENTS` to a JSON array containing the returned `client` records. The service needs the hashes in those records. Keep the same client ID when rotating a key so its existing usage count carries over.

| Environment variable       | Purpose                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `EXTRACT_API_CLIENTS`      | Required JSON array of client records with `id`, `keyHash`, and `dailyLimit`                   |
| `EXTRACT_API_USAGE_DB`     | SQLite file path on a writable persistent volume when using SQLite                             |
| `METRILLIX_D1_ACCOUNT_ID`  | Cloudflare account ID when using D1                                                            |
| `METRILLIX_D1_DATABASE_ID` | Dedicated Cloudflare D1 database ID                                                            |
| `METRILLIX_D1_TOKEN`       | API token with D1 Write for the account containing the quotas database                         |
| `HOST`                     | Defaults to `127.0.0.1`. Set `0.0.0.0` behind a hosting platform's HTTPS ingress when required |
| `PORT`                     | Defaults to `8789`. Accepts the port assigned by the hosting platform                          |

Start with `pnpm extract:api`. The health check is `GET /healthz`. Use `http://127.0.0.1:8789` as the base URL for local testing. Choose SQLite or D1 for usage storage. At most two requests can hold processing slots at a time per instance. Clients can read `X-RateLimit-Remaining` and check `Retry-After` on a busy or quota response.

Hosted quotas reset at the start of the next UTC calendar month. A request uses one unit when it passes authentication and the initial request checks and receives a processing slot, including files that fail during processing. The hosted quota Worker uses a monthly D1 counter by client ID. The standalone SQLite and direct D1 adapters retain their legacy daily counters. The application processes files and results in memory and keeps them out of its logs and database. Configure HTTPS and disable request and response body logging at the hosting layer before accepting customer uploads.

### Free-tier hosting

For a free hosted pilot, run the web service on a Free plan and choose D1 for counters. The API initializes its quota table on startup. Keep the token in the hosting provider's secret environment, scope it to the designated Cloudflare account with D1 Write, and use an account dedicated to quotas if the token must be isolated from unrelated D1 databases. The API sends only usage parameters to D1. If D1 is unavailable, the API returns a retryable 503.

On Render, set the service root to `crypto-frontend`, use Node.js 24, and use `pnpm install --frozen-lockfile && pnpm extract:api:build` as the build command. Set `pnpm extract:api` as the start command, `/healthz` as the health check, and `HOST=0.0.0.0`. Render Free services can sleep and are subject to workspace bandwidth and build allowances. Check workspace billing settings before enabling public traffic. [Render Free limits](https://render.com/docs/free) · [Cloudflare D1 allowances](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 query API](https://developers.cloudflare.com/api/d1/methods/query/)

Run `pnpm extract:api:test` to verify the three operations, authentication, and shared quota persistence.
