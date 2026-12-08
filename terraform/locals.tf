locals {
  common_tags = merge(
    var.tags,
    {
      Project     = var.name_prefix
      Environment = var.environment
      ManagedBy   = "terraform"
    },
  )

  bedrock_foundation_model_arn = format(
    "arn:%s:bedrock:%s::foundation-model/%s",
    data.aws_partition.current.partition,
    var.region,
    var.bedrock_model_id,
  )

  bedrock_policy_resource_arns = (
    length(var.bedrock_resource_arns) > 0
    ? var.bedrock_resource_arns
    : [local.bedrock_foundation_model_arn]
  )

  lightsail_instance_name          = var.name_prefix
  ssm_managed_instance_name_prefix = "${var.name_prefix}-managed"
}