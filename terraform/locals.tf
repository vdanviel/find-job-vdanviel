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

  # Converse requires bedrock:InvokeModel on the default project as well as on
  # the inference target; derived from the current caller so no manual ARN list
  # is needed when the app changes BEDROCK_MODEL_ID.
  bedrock_default_project_arn = format(
    "arn:%s:bedrock:%s:%s:project/default",
    data.aws_partition.current.partition,
    var.region,
    data.aws_caller_identity.current.account_id,
  )

  bedrock_policy_resource_arns = concat(
    length(var.bedrock_resource_arns) > 0
    ? var.bedrock_resource_arns
    : [local.bedrock_foundation_model_arn],
    [local.bedrock_default_project_arn],
  )

  lightsail_instance_name          = var.name_prefix
  ssm_managed_instance_name_prefix = "${var.name_prefix}-managed"
}