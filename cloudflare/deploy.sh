#!/usr/bin/env bash
# Deploys the benchmark-storage Worker and its D1 database with plain curl
# against the Cloudflare API (no wrangler). Idempotent.
# Credentials come from the environment and are never written to disk:
#   CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY   (or CLOUDFLARE_API_TOKEN)
#   CLOUDFLARE_ACCOUNT_ID                           (optional: first account is used)
set -euo pipefail
cd "$(dirname "$0")"
NAME=fable52-webgpu-wasm-bench
API=https://api.cloudflare.com/client/v4

if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  auth=(-H "Authorization: Bearer $CLOUDFLARE_API_TOKEN")
else
  auth=(-H "X-Auth-Email: $CLOUDFLARE_EMAIL" -H "X-Auth-Key: $CLOUDFLARE_GLOBAL_API_KEY")
fi
cf() { curl -sS --fail-with-body "${auth[@]}" "$@"; }
field() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const v=(0,eval)('(j)=>'+process.argv[1])(JSON.parse(s));console.log(v??'')})" "$1"; }

ACC=${CLOUDFLARE_ACCOUNT_ID:-$(cf "$API/accounts" | field 'j.result[0].id')}
BASE="$API/accounts/$ACC"

DB=$(cf "$BASE/d1/database?name=$NAME" | field "j.result.find(d=>d.name==='$NAME')?.uuid")
if [ -z "$DB" ]; then
  DB=$(cf -X POST "$BASE/d1/database" -H 'content-type: application/json' -d "{\"name\":\"$NAME\"}" | field 'j.result.uuid')
  echo "created D1 database $DB"
fi
node -e 'console.log(JSON.stringify({sql:require("fs").readFileSync("schema.sql","utf8")}))' \
  | cf -X POST "$BASE/d1/database/$DB/query" -H 'content-type: application/json' -d @- | field '"schema applied: "+j.success'

cat > /tmp/$NAME-metadata.json <<JSON
{"main_module":"worker.js","compatibility_date":"2026-01-01","bindings":[{"type":"d1","name":"DB","id":"$DB"}]}
JSON
cf -X PUT "$BASE/workers/scripts/$NAME" \
  -F "metadata=@/tmp/$NAME-metadata.json;type=application/json" \
  -F "worker.js=@worker.js;type=application/javascript+module" | field '"worker uploaded: "+j.success'
cf -X POST "$BASE/workers/scripts/$NAME/subdomain" -H 'content-type: application/json' -d '{"enabled":true}' | field '"workers.dev enabled: "+j.success'
echo "https://$NAME.$(cf "$BASE/workers/subdomain" | field 'j.result.subdomain').workers.dev"
