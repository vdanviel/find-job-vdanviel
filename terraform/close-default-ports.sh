#!/usr/bin/env bash
# Close the default inbound ports (TCP 22 + TCP 80) that Lightsail opens on
# Ubuntu blueprints, then print any ports still open.
#
# Run this immediately AFTER `terraform apply` creates the instance:
#   ./close-default-ports.sh [instance-name] [region]
# Defaults match terraform.tfvars.example (find-job-vdanviel / us-east-1).
#
# Requires: AWS CLI v2 with credentials that can call Lightsail
# (AWS_PROFILE or environment credentials of the Terraform caller).
# Idempotent: closing an already-closed port succeeds; safe to re-run.
# Note: closing TCP 22 also disables the Lightsail console SSH client
# (intentional: this module uses SSM, no SSH/inbound).

set -euo pipefail

INSTANCE_NAME="${1:-find-job-vdanviel}"
REGION="${2:-us-east-1}"

echo "Closing default inbound ports on '${INSTANCE_NAME}' (${REGION})..."

for PORT in 22 80; do
  aws lightsail close-instance-public-ports \
    --instance-name "${INSTANCE_NAME}" \
    --port-info "fromPort=${PORT},toPort=${PORT},protocol=tcp" \
    --region "${REGION}" \
    --query 'operation.status' \
    --output text >/dev/null
  echo "  closed tcp/${PORT}"
done

echo "Remaining open ports:"
aws lightsail get-instance-port-states \
  --instance-name "${INSTANCE_NAME}" \
  --region "${REGION}" \
  --query 'portStates[?state==`open`].[fromPort,toPort,protocol]' \
  --output table

echo "Done. If the table shows no rows, all inbound ports are closed."
