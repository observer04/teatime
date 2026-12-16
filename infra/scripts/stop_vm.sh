#!/bin/bash
# Stop the GCP VM to save credits (disk and static IP are kept)
gcloud compute instances stop "${GCP_VM_NAME:-teatime-vm}" \
  --project "${GCP_PROJECT_ID:-teatime-eea331}" \
  --zone "${GCP_ZONE:-asia-south1-a}" \
  --quiet
