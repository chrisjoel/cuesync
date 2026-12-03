$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

foreach ($tool in @('docker', 'kind', 'kubectl', 'node')) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool is required. Install it and retry."
  }
}

$secretFile = Join-Path $root 'infra\k8s\overlays\local\kind-secrets.env'
if (-not (Test-Path $secretFile)) {
  $dbPassword = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
  if ($LASTEXITCODE -ne 0 -or $dbPassword -notmatch '^[0-9a-f]{64}$') {
    throw 'Could not generate the local Kind database password.'
  }
  @(
    'ORIGIN_SHARED_SECRET=local-dev-secret'
    'COMPTOIR_DATABASE_URL=postgres://postgres@postgres:5432/cuesync?sslmode=disable'
    "COMPTOIR_DATABASE_PASSWORD=$dbPassword"
    'MIGRATIONS_DATABASE_URL=postgres://postgres@postgres:5432/cuesync?sslmode=disable'
    "MIGRATIONS_DATABASE_PASSWORD=$dbPassword"
  ) | Set-Content -Path $secretFile -Encoding Ascii
}
if (-not (Select-String -Path $secretFile -Pattern '^COMPTOIR_DATABASE_PASSWORD=[0-9a-f]{64}$' -Quiet)) {
  throw "Local Kind secret file is invalid: $secretFile"
}

$clusters = kind get clusters
if ($LASTEXITCODE -ne 0) { throw 'Could not list Kind clusters.' }
if ($clusters -notcontains 'cuesync') {
  kind create cluster --config infra/k8s/local/kind-config.yaml
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the CueSync Kind cluster.' }
}

$images = @(
  @{ File = 'services/sync-service/Dockerfile'; Tag = 'sync-service:dev' },
  @{ File = 'services/ranking-service/Dockerfile'; Tag = 'ranking-service:dev' },
  @{ File = 'services/tournament-service/Dockerfile'; Tag = 'tournament-service:dev' },
  @{ File = 'services/comptoir/Dockerfile'; Tag = 'comptoir-service:dev' }
)

foreach ($image in $images) {
  docker build -f $image.File -t $image.Tag .
  if ($LASTEXITCODE -ne 0) { throw "Image build failed: $($image.Tag)" }
}

kind load docker-image sync-service:dev ranking-service:dev tournament-service:dev comptoir-service:dev --name cuesync
if ($LASTEXITCODE -ne 0) { throw 'Could not load images into Kind.' }

kubectl apply -f infra/k8s/base/namespace.yaml
if ($LASTEXITCODE -ne 0) { throw 'Could not create the cuesync namespace.' }
kubectl -n cuesync delete job comptoir-migrations --ignore-not-found=true
if ($LASTEXITCODE -ne 0) { throw 'Could not refresh the comptoir migration job.' }
kubectl apply -k infra/k8s/overlays/local
if ($LASTEXITCODE -ne 0) { throw 'Could not apply the local Kubernetes overlay.' }

kubectl -n cuesync rollout status deployment/postgres --timeout=120s
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL did not become ready.' }
kubectl -n cuesync wait --for=condition=complete job/comptoir-migrations --timeout=300s
if ($LASTEXITCODE -ne 0) { throw 'Comptoir database migrations did not complete.' }

foreach ($deployment in @('comptoir', 'sync-service', 'ranking-service', 'tournament-service')) {
  kubectl -n cuesync rollout status "deployment/$deployment" --timeout=300s
  if ($LASTEXITCODE -ne 0) { throw "Deployment did not become ready: $deployment" }
}

Write-Host 'CueSync service stack is running in Kind.'
