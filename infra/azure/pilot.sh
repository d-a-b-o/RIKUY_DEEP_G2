#!/usr/bin/env bash
set -euo pipefail

[[ "$AZURE_PREFIX" =~ ^[a-z][a-z0-9]{2,9}$ ]]
[[ "$(az account show --query id -o tsv)" == "$AZURE_SUBSCRIPTION_ID" ]]
[[ "$(az group show -n "$AZURE_RESOURCE_GROUP" --query tags.purpose -o tsv)" == rikuy-293-pilot ]]
group=$AZURE_RESOURCE_GROUP
deployment="$AZURE_PREFIX-core"

postgres_name() {
  az resource list -g "$group" --resource-type Microsoft.DBforPostgreSQL/flexibleServers \
    --query "[?tags.workload=='rikuy-293-pilot' && tags.pilot=='$AZURE_PREFIX'].name" -o tsv
}

stop_database() {
  local name state
  name=$(postgres_name)
  [[ -z "$name" ]] && return 0
  [[ "$name" =~ ^$AZURE_PREFIX-[a-z0-9]+$ ]]
  for attempt in {1..12}; do
    state=$(az postgres flexible-server show -g "$group" -n "$name" --query state -o tsv)
    case "$state" in
      Stopped) echo "PostgreSQL $name: Stopped"; return 0 ;;
      Ready) az postgres flexible-server stop -g "$group" -n "$name" --only-show-errors -o none ;;
      *) sleep 15 ;;
    esac
  done
  echo "No se pudo confirmar el apagado de PostgreSQL" >&2
  return 1
}

case "${1:-}" in
  stop) stop_database; exit ;;
  idle)
    app="$AZURE_PREFIX-web"
    revision=$(az containerapp show -g "$group" -n "$app" --query properties.latestReadyRevisionName -o tsv)
    [[ -n "$revision" ]]
    for attempt in {1..18}; do
      replicas=$(az containerapp replica list -g "$group" -n "$app" --revision "$revision" --query 'length(@)' -o tsv)
      if [[ "$replicas" == 0 ]]; then
        echo "Revisión $revision: 0 réplicas."
        curl --fail --silent --show-error --max-time 120 --output /dev/null \
          --write-out 'Reactivación HTTP %{http_code} en %{time_total} s\n' "$SITE_URL/api/health"
        exit
      fi
      sleep 30
    done
    echo "No se observó el escalado a cero en nueve minutos" >&2
    exit 1
    ;;
  deploy|plan) ;;
  *) exit 2 ;;
esac

[[ -n "$POSTGRES_PASSWORD" && "$POSTGRES_PASSWORD" != '$('* ]]
umask 077
parameters=$(mktemp)
trap 'rm -f -- "$parameters"' EXIT
python - "$parameters" <<'PY'
import json, os, sys
with open(sys.argv[1], "w") as f:
    json.dump({"parameters": {"postgresPassword": {"value": os.environ["POSTGRES_PASSWORD"]}}}, f)
PY
core_args=(-g "$group" -n "$deployment" --template-file infra/azure/core.bicep
  --parameters "@$parameters" "prefix=$AZURE_PREFIX" "location=$AZURE_LOCATION")
if [[ "$1" == plan ]]; then
  az deployment group what-if "${core_args[@]}" --result-format ResourceIdOnly
  exit
fi
[[ ${#BETTER_AUTH_SECRET} -ge 32 && "$BETTER_AUTH_SECRET" != '$('* ]]
[[ ${#SEED_DEMO_PASSWORD} -ge 12 && "$SEED_DEMO_PASSWORD" != '$('* ]]
[[ -n "${ROLLBACK_BUILD_ID:-}" || "$MODEL_SOURCE_URL" == https://* ]]
if [[ -z "${ROLLBACK_BUILD_ID:-}" ]]; then
  python -m infra.azure.sync_models --check-source
fi

echo '##vso[task.setvariable variable=PilotAttempted]yes'
name=$(postgres_name)
if [[ -n "$name" ]]; then
  [[ "$name" =~ ^$AZURE_PREFIX-[a-z0-9]+$ ]]
  if [[ "$(az postgres flexible-server show -g "$group" -n "$name" --query state -o tsv)" == Stopped ]]; then
    az postgres flexible-server start -g "$group" -n "$name" --only-show-errors -o none
  fi
fi
outputs=$(az deployment group create "${core_args[@]}" --query properties.outputs -o json)
output() { jq -er --arg key "$1" '.[$key].value' <<< "$outputs"; }
export MANIFEST_URL STORAGE_NAME SITE_URL POSTGRES_HOST
MANIFEST_URL=$(output manifestUrl)
STORAGE_NAME=$(output storageName)
SITE_URL=$(output siteUrl)
POSTGRES_HOST=$(output postgresHost)
registry=$(output registryName)
server=$(output registryServer)

if [[ -n "${ROLLBACK_BUILD_ID:-}" ]]; then
  [[ -z "${PILOT_MODEL_VERSION:-}" ]]
  [[ "$ROLLBACK_BUILD_ID" =~ ^[0-9]+$ ]]
  build=$ROLLBACK_BUILD_ID
else
  python -m infra.azure.sync_models
  build=$BUILD_BUILDID
  image="$server/rikuydeep:$build"
  az acr login -n "$registry"
  docker build --build-arg "NEXT_PUBLIC_SITE_URL=$SITE_URL" \
    --build-arg "NEXT_PUBLIC_MODEL_MANIFEST_URL=$MANIFEST_URL" -t "$image" apps/web
  docker push "$image"
fi
digest=$(az acr repository show -n "$registry" --image "rikuydeep:$build" --query digest -o tsv)
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]

python - "$parameters" <<'PY'
import json, os, sys
from urllib.parse import quote

env = os.environ
password = quote(env["POSTGRES_PASSWORD"], safe="")
settings = {
    "DATABASE_URL": f"postgresql://rikuyadmin:{password}@{env['POSTGRES_HOST']}:5432/postgres?sslmode=require",
    "BETTER_AUTH_SECRET": env["BETTER_AUTH_SECRET"],
    "SEED_DEMO_PASSWORD": env["SEED_DEMO_PASSWORD"],
    "NEXT_PUBLIC_SITE_URL": env["SITE_URL"],
    "NEXT_PUBLIC_MODEL_MANIFEST_URL": env["MANIFEST_URL"],
}
for key in ("R2_ENDPOINT_URL", "R2_IMAGES_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
    if env.get(key) and not env[key].startswith("$("):
        settings[key] = env[key]
with open(sys.argv[1], "w") as f:
    json.dump({"parameters": {"settings": {"value": settings}}}, f)
PY

workload=(-g "$group" --template-file infra/azure/workload.bicep --parameters
  "@$parameters" "location=$AZURE_LOCATION" "prefix=$AZURE_PREFIX"
  "environmentId=$(output environmentId)" "registryServer=$server"
  "pullIdentityId=$(output pullIdentityId)" "image=$server/rikuydeep@$digest")

if [[ -z "${ROLLBACK_BUILD_ID:-}" ]]; then
  az deployment group create "${workload[@]}" deployWeb=false --only-show-errors -o none
  job="$AZURE_PREFIX-migrate"
  execution=$(az containerapp job start -g "$group" -n "$job" --query name -o tsv)
  status=
  for attempt in {1..30}; do
    status=$(az containerapp job execution show -g "$group" -n "$job" \
      --job-execution-name "$execution" --query properties.status -o tsv)
    case "$status" in
      Succeeded) break ;;
      Failed|Stopped) break ;;
      *) sleep 10 ;;
    esac
  done
  echo "Migraciones $execution: $status"
  [[ "$status" == Succeeded ]]
fi
az deployment group create "${workload[@]}" deployWeb=true --only-show-errors -o none
printf '##vso[task.setvariable variable=PilotSiteUrl]%s\n' "$SITE_URL"
printf '##vso[task.setvariable variable=PilotManifestUrl]%s\n' "$MANIFEST_URL"
printf 'Sitio: %s\nImagen: %s\n' "$SITE_URL" "$digest"
