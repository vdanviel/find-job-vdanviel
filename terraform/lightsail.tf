resource "aws_lightsail_instance" "app" {
  name              = var.name_prefix
  availability_zone = var.availability_zone
  blueprint_id      = var.blueprint_id
  bundle_id         = var.bundle_id

  key_pair_name = var.key_pair_name == "" ? null : var.key_pair_name

  user_data = filebase64("${path.module}/cloud-init.yaml")

  tags = merge(local.common_tags, {
    Name = var.name_prefix
    OS   = "Ubuntu-24.04"
  })
}

# NOTE: Lightsail Ubuntu blueprints open TCP 22 and TCP 80 to 0.0.0.0/0 by
# default, and aws_lightsail_instance_public_ports requires at least one
# port_info block (an empty "close all ports" list is not expressible).
# Run ./close-default-ports.sh immediately after terraform apply to close them.

resource "aws_ssm_activation" "hybrid" {
  name               = "${var.name_prefix}-hybrid-activation"
  description        = "SSM hybrid activation for ${var.name_prefix} Lightsail instance"
  iam_role           = aws_iam_role.ssm_hybrid.name
  registration_limit = var.ssm_activation_registration_limit
  expiration_date    = timeadd(timestamp(), format("%dh", var.ssm_activation_expiration_days * 24))
  tags               = local.common_tags
}