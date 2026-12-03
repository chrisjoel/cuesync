#!/usr/bin/env bash
# Create a local Kubernetes cluster, build the images, load them in and deploy CueSync.
# Requires: docker, kind, kubectl.   Usage: ./scripts/kind-up.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v docker  >/dev/null || { echo "docker is required";  exit 1; }
command -v kind    >/dev/null || { echo "kind is required (https://kind.sigs.k8s.io)"; exit 1; }
command -v kubectl >/dev/null || { echo "kubectl is required"; exit 1; }
command -v node    >/dev/null || { echo "node is required to generate local credentials"; exit 1; }

secret_file=infra/k8s/overlays/local/kind-secrets.env
mkdir -p "$(dirname "$secret_file")"
if [[ ! -f "$secret_file" ]]; then
  umask 077
  db_password="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
  printf '%s\n' \
    'ORIGIN_SHARED_SECRET=local-dev-secret' \
    'COMPTOIR_DATABASE_URL=postgres://postgres@postgres:5432/cuesync?sslmode=disable' \
    "COMPTOIR_DATABASE_PASSWORD=$db_password" \
    'MIGRATIONS_DATABASE_URL=postgres://postgres@postgres:5432/cuesync?sslmode=disable' \
    "MIGRATIONS_DATABASE_PASSWORD=$db_password" > "$secret_file"
  chmod 600 "$secret_file"
fi
grep -Eq '^COMPTOIR_DATABASE_PASSWORD=[0-9a-f]{64}$' "$secret_file" || {
  echo "Local Kind secret file is invalid: $secret_file"
  exit 1
}

kind get clusters | grep -qx cuesync || kind create cluster --config infra/k8s/local/kind-config.yaml

echo ">> building images"
docker build -f services/sync-service/Dockerfile    -t sync-service:dev .
docker build -f services/ranking-service/Dockerfile -t ranking-service:dev .
docker build -f services/tournament-service/Dockerfile -t tournament-service:dev .
docker build -f services/comptoir/Dockerfile        -t comptoir-service:dev .

echo ">> loading images into the cluster (kind has its own image store, it cannot see your local one)"
kind load docker-image sync-service:dev ranking-service:dev tournament-service:dev comptoir-service:dev --name cuesync

echo ">> applying manifests"
kubectl apply -f infra/k8s/base/namespace.yaml
kubectl -n cuesync delete job comptoir-migrations --ignore-not-found=true
kubectl apply -k infra/k8s/overlays/local
kubectl -n cuesync rollout status deployment/postgres --timeout=120s
kubectl -n cuesync wait --for=condition=complete job/comptoir-migrations --timeout=300s
kubectl -n cuesync rollout status deployment/comptoir --timeout=300s
kubectl -n cuesync rollout status deployment/sync-service --timeout=120s
kubectl -n cuesync rollout status deployment/ranking-service --timeout=120s
kubectl -n cuesync rollout status deployment/tournament-service --timeout=120s

cat <<'EOF'

CueSync is running. Try:
  kubectl -n cuesync get pods -o wide
  kubectl -n cuesync port-forward svc/ranking-service 8081:80 &
  curl -s localhost:8081/healthz
  curl -s -X POST localhost:8081/v1/elo/compute -H 'x-origin-secret: local-dev-secret' \
       -d '{"a":{"rating":1500,"games":100},"b":{"rating":1500,"games":100},"winner":"a"}'

  kubectl -n cuesync port-forward svc/tournament-service 8082:80 &
  curl -s -X POST localhost:8082/v1/brackets -H 'x-origin-secret: local-dev-secret' \
       -d '{"format":"single","players":["amina","brice","carine","david","estelle"]}'
EOF
