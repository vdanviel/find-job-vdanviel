variable "region" {
  description = "AWS region for SQS, Lightsail, SSM, Bedrock IAM resources, and app AWS_REGION."
  type        = string
  default     = "us-east-1"

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.region))
    error_message = "region must be a non-empty AWS region name."
  }
}

variable "name_prefix" {
  description = "Prefix/name for AWS resources. Main queue uses this name; DLQ appends '-dlq'. Lightsail instance and IAM resources use this prefix."
  type        = string
  default     = "find-job-vdanviel"

  validation {
    condition     = can(regex("^[A-Za-z0-9_-]{1,75}$", var.name_prefix))
    error_message = "name_prefix must be 1-75 ASCII letters, numbers, underscores, or hyphens; '-dlq' must still fit SQS's 80-character queue name limit."
  }
}

variable "environment" {
  description = "Deployment environment tag, e.g. production."
  type        = string
  default     = "production"

  validation {
    condition     = length(trimspace(var.environment)) > 0
    error_message = "environment must not be empty."
  }
}

variable "tags" {
  description = "Extra tags merged into all created resources. Do not put secrets in tag values."
  type        = map(string)
  default     = {}
}

variable "availability_zone" {
  description = "Lightsail availability zone (e.g., us-east-1a). Must be in the same region as var.region."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9-]+[a-z]$", var.availability_zone))
    error_message = "availability_zone must be a valid Lightsail availability zone in the configured region."
  }
}

variable "blueprint_id" {
  description = "Lightsail blueprint ID for the instance OS. Default: ubuntu_24_04."
  type        = string
  default     = "ubuntu_24_04"

  validation {
    condition     = length(trimspace(var.blueprint_id)) > 0
    error_message = "blueprint_id must not be empty."
  }
}

variable "bundle_id" {
  description = "Lightsail bundle ID (instance size). Default: nano_3_0 (1 vCPU, 1 GB RAM, 40 GB SSD)."
  type        = string
  default     = "nano_3_0"

  validation {
    condition     = length(trimspace(var.bundle_id)) > 0
    error_message = "bundle_id must not be empty."
  }
}

variable "key_pair_name" {
  description = "Optional existing Lightsail key pair name for browser SSH during initial setup. The module opens no inbound rules; Lightsail's default TCP 22/80 are closed by ./close-default-ports.sh after apply."
  type        = string
  default     = ""

  validation {
    condition     = var.key_pair_name == "" || length(trimspace(var.key_pair_name)) > 0
    error_message = "key_pair_name must be empty or a non-empty existing Lightsail key pair name."
  }
}

variable "ssm_activation_registration_limit" {
  description = "Maximum number of managed instances that can register with the SSM activation."
  type        = number
  default     = 5

  validation {
    condition = (
      var.ssm_activation_registration_limit >= 1 &&
      var.ssm_activation_registration_limit <= 1000 &&
      floor(var.ssm_activation_registration_limit) == var.ssm_activation_registration_limit
    )
    error_message = "ssm_activation_registration_limit must be a whole number from 1 to 1000."
  }
}

variable "ssm_activation_expiration_days" {
  description = "SSM activation expiration in days from creation."
  type        = number
  default     = 30

  validation {
    condition = (
      var.ssm_activation_expiration_days >= 1 &&
      var.ssm_activation_expiration_days <= 365 &&
      floor(var.ssm_activation_expiration_days) == var.ssm_activation_expiration_days
    )
    error_message = "ssm_activation_expiration_days must be a whole number from 1 to 365."
  }
}

variable "github_repository" {
  description = "GitHub repository in owner/repo format for OIDC trust condition (e.g., 'owner/repo')."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "github_repository must be in owner/repo format."
  }
}

variable "github_deploy_branch" {
  description = "GitHub branch to deploy from. Default: main."
  type        = string
  default     = "main"

  validation {
    condition     = length(trimspace(var.github_deploy_branch)) > 0
    error_message = "github_deploy_branch must not be empty."
  }
}

variable "visibility_timeout_seconds" {
  description = "SQS visibility timeout; app SQS_VISIBILITY_TIMEOUT."
  type        = number
  default     = 600

  validation {
    condition = (
      var.visibility_timeout_seconds >= 0 &&
      var.visibility_timeout_seconds <= 43200 &&
      floor(var.visibility_timeout_seconds) == var.visibility_timeout_seconds
    )
    error_message = "visibility_timeout_seconds must be a whole number from 0 to 43200."
  }
}

variable "receive_wait_time_seconds" {
  description = "SQS long-polling wait time; app SQS_WAIT_TIME_SECONDS."
  type        = number
  default     = 20

  validation {
    condition = (
      var.receive_wait_time_seconds >= 0 &&
      var.receive_wait_time_seconds <= 20 &&
      floor(var.receive_wait_time_seconds) == var.receive_wait_time_seconds
    )
    error_message = "receive_wait_time_seconds must be a whole number from 0 to 20."
  }
}

variable "max_receive_count" {
  description = "Maximum receives before SQS redrive to DLQ; app SQS_MAX_RECEIVE_COUNT."
  type        = number
  default     = 3

  validation {
    condition = (
      var.max_receive_count >= 1 &&
      var.max_receive_count <= 1000 &&
      floor(var.max_receive_count) == var.max_receive_count
    )
    error_message = "max_receive_count must be a whole number from 1 to 1000."
  }
}

variable "enable_bedrock" {
  description = "Add optional bedrock:InvokeModel permission for app LLM_PROVIDER=amazon-bedrock. Does not create or enable any Bedrock model."
  type        = bool
  default     = false
}

variable "bedrock_model_id" {
  description = "Value passed to app BEDROCK_MODEL_ID. Default resource derivation assumes a foundation-model id; set bedrock_resource_arns explicitly for inference profiles."
  type        = string
  default     = "anthropic.claude-3-5-sonnet-20241022-v2:0"

  validation {
    condition     = !var.enable_bedrock || length(trimspace(var.bedrock_model_id)) > 0
    error_message = "bedrock_model_id must not be empty when enable_bedrock is true."
  }
}

variable "bedrock_resource_arns" {
  description = "Explicit bedrock:InvokeModel resource ARNs. Non-empty overrides derivation. For inference profiles, include verified profile + required underlying foundation-model ARNs."
  type        = list(string)
  default     = []

  validation {
    condition = (
      alltrue([for arn in var.bedrock_resource_arns : startswith(arn, "arn:")]) &&
      alltrue([for arn in var.bedrock_resource_arns : length(trimspace(arn)) > 0])
    )
    error_message = "bedrock_resource_arns must contain only non-empty AWS ARNs."
  }
}