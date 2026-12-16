#!/usr/bin/env bash

set -euo pipefail

PROJECT="${GCP_PROJECT_ID:-teatime-eea331}"
ZONE="${GCP_ZONE:-asia-south1-a}"
VM_NAME="${GCP_VM_NAME:-teatime-vm}"
APP_URL="${TEATIME_APP_URL:-https://teatime.omm.engineer}"
DEPLOY_USER="${DEPLOY_USER:-teatime}"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: Google Cloud CLI (gcloud) is not installed." >&2
  exit 1
fi

# Use the dedicated "teatime" gcloud configuration when it exists, so the
# script works without changing the active configuration or account.
if [[ -z "${CLOUDSDK_ACTIVE_CONFIG_NAME:-}" ]] && gcloud config configurations describe teatime >/dev/null 2>&1; then
  export CLOUDSDK_ACTIVE_CONFIG_NAME=teatime
fi

if [[ -z "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ]]; then
  echo "Error: gcloud is not logged in. Run 'gcloud auth login' first." >&2
  exit 1
fi

GCLOUD=(gcloud --project "$PROJECT" --quiet)

vm_status() {
  "${GCLOUD[@]}" compute instances describe "$VM_NAME" \
    --zone "$ZONE" \
    --format='value(status)'
}

echo "================================================================"
echo "Starting TeaTime Demo Environment"
echo "================================================================"

CURRENT_STATE="$(vm_status)"
if [[ "$CURRENT_STATE" == "RUNNING" ]]; then
  echo "Virtual machine '$VM_NAME' is already running."
else
  echo "Starting virtual machine '$VM_NAME' in project '$PROJECT' ($ZONE)..."
  "${GCLOUD[@]}" compute instances start "$VM_NAME" --zone "$ZONE" >/dev/null
fi

FINAL_STATE="$(vm_status)"
if [[ "$FINAL_STATE" != "RUNNING" ]]; then
  echo "Error: expected 'RUNNING', got '${FINAL_STATE:-unknown}'." >&2
  exit 1
fi

IP_ADDRESS="$("${GCLOUD[@]}" compute instances describe "$VM_NAME" \
  --zone "$ZONE" \
  --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"

echo "================================================================"
echo "Demo Environment Started"
echo "----------------------------------------------------------------"
echo "VM Status:    $FINAL_STATE (billing active)"
echo "Public IP:    $IP_ADDRESS"
echo "Application:  $APP_URL"
echo "SSH Access:   ssh $DEPLOY_USER@$IP_ADDRESS"
echo "================================================================"
echo "Run ./scripts/turn-off.sh when finished."
