#!/usr/bin/env bash

set -euo pipefail

PROJECT="${GCP_PROJECT_ID:-teatime-eea331}"
ZONE="${GCP_ZONE:-asia-south1-a}"
VM_NAME="${GCP_VM_NAME:-teatime-vm}"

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
echo "Stopping TeaTime Demo Environment"
echo "================================================================"

CURRENT_STATE="$(vm_status)"
if [[ "$CURRENT_STATE" == "TERMINATED" ]]; then
  echo "Virtual machine '$VM_NAME' is already stopped."
else
  echo "Stopping virtual machine '$VM_NAME' in project '$PROJECT' ($ZONE)..."
  echo "This stops compute charges but keeps the disk and static IP."
  "${GCLOUD[@]}" compute instances stop "$VM_NAME" --zone "$ZONE" >/dev/null
fi

FINAL_STATE="$(vm_status)"
if [[ "$FINAL_STATE" != "TERMINATED" ]]; then
  echo "Error: expected 'TERMINATED', got '${FINAL_STATE:-unknown}'." >&2
  exit 1
fi

echo "================================================================"
echo "Demo Environment Stopped"
echo "----------------------------------------------------------------"
echo "VM Status:    $FINAL_STATE (compute billing paused)"
echo "Cost Note:    The persistent disk and the reserved static IP still incur charges while the VM is stopped."
echo "================================================================"
