output "sqs_queue_url" {
  description = "Main SQS queue URL; app SQS_QUEUE_URL."
  value       = aws_sqs_queue.main.id
}

output "sqs_dlq_url" {
  description = "Dead-letter queue URL; app SQS_DLQ_URL."
  value       = aws_sqs_queue.dlq.id
}

output "sqs_queue_arn" {
  description = "Main SQS queue ARN."
  value       = aws_sqs_queue.main.arn
}

output "sqs_dlq_arn" {
  description = "Dead-letter queue ARN."
  value       = aws_sqs_queue.dlq.arn
}

output "aws_region" {
  description = "AWS region; app AWS_REGION."
  value       = var.region
}

output "lightsail_instance_name" {
  description = "Lightsail instance name."
  value       = aws_lightsail_instance.app.name
}

output "lightsail_instance_public_ip" {
  description = "Lightsail instance public IP (if assigned)."
  value       = aws_lightsail_instance.app.public_ip_address
}

output "iam_user_arn" {
  description = "App IAM user ARN. Access keys must be created externally and delivered securely to the instance."
  value       = aws_iam_user.app.arn
}

output "iam_user_name" {
  description = "App IAM user name."
  value       = aws_iam_user.app.name
}

output "ssm_activation_id" {
  description = "SSM hybrid activation ID (non-sensitive). Use with activation code (sensitive, not output) to register instance."
  value       = aws_ssm_activation.hybrid.id
}

output "ssm_activation_expiration_date" {
  description = "SSM hybrid activation expiration date."
  value       = aws_ssm_activation.hybrid.expiration_date
}

output "ssm_hybrid_role_arn" {
  description = "SSM hybrid service role ARN."
  value       = aws_iam_role.ssm_hybrid.arn
}

output "github_oidc_provider_arn" {
  description = "GitHub OIDC provider ARN."
  value       = aws_iam_openid_connect_provider.github.arn
}

output "github_deploy_role_arn" {
  description = "GitHub Actions deploy role ARN. Set as GitHub variable AWS_DEPLOY_ROLE_ARN."
  value       = aws_iam_role.github_deploy.arn
}

output "app_env" {
  description = "Non-secret app environment values matching find-job-vdanviel; merge into .env and add secrets separately."
  value = merge(
    {
      AWS_REGION             = var.region
      SQS_QUEUE_URL          = aws_sqs_queue.main.id
      SQS_DLQ_URL            = aws_sqs_queue.dlq.id
      SQS_VISIBILITY_TIMEOUT = tostring(var.visibility_timeout_seconds)
      SQS_MAX_RECEIVE_COUNT  = tostring(var.max_receive_count)
      SQS_WAIT_TIME_SECONDS  = tostring(var.receive_wait_time_seconds)
    },
    var.enable_bedrock ? {
      LLM_PROVIDER     = "amazon-bedrock"
      BEDROCK_MODEL_ID = var.bedrock_model_id
    } : {},
  )
}