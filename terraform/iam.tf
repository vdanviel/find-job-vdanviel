data "aws_partition" "current" {}
data "aws_caller_identity" "current" {}

# App IAM User with inline least-privilege policy for SQS + Bedrock
resource "aws_iam_user" "app" {
  name          = "${var.name_prefix}-app"
  path          = "/"
  force_destroy = false

  tags = merge(local.common_tags, {
    Name = "${var.name_prefix}-app-user"
  })
}

data "aws_iam_policy_document" "app_user" {
  statement {
    sid    = "FindJobVdanvielMainQueue"
    effect = "Allow"

    actions = [
      "sqs:SendMessage",
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:PurgeQueue",
    ]

    resources = [aws_sqs_queue.main.arn]
  }

  statement {
    sid    = "FindJobVdanvielDeadLetterQueue"
    effect = "Allow"

    actions = [
      "sqs:SendMessage",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
    ]

    resources = [aws_sqs_queue.dlq.arn]
  }

  dynamic "statement" {
    for_each = var.enable_bedrock ? [1] : []

    content {
      sid       = "FindJobVdanvielBedrockConverse"
      effect    = "Allow"
      actions   = ["bedrock:InvokeModel"]
      resources = local.bedrock_policy_resource_arns
    }
  }
}

resource "aws_iam_user_policy" "app" {
  name   = "${var.name_prefix}-least-privilege"
  user   = aws_iam_user.app.name
  policy = data.aws_iam_policy_document.app_user.json
}

# SSM Hybrid Service Role
data "aws_iam_policy_document" "ssm_hybrid_assume_role" {
  statement {
    sid     = "AllowSSMServiceAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ssm.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ssm_hybrid" {
  name               = "${var.name_prefix}-ssm-hybrid"
  assume_role_policy = data.aws_iam_policy_document.ssm_hybrid_assume_role.json
  description        = "Service role for SSM hybrid managed instances (Lightsail)"

  tags = merge(local.common_tags, {
    Name = "${var.name_prefix}-ssm-hybrid"
  })
}

resource "aws_iam_role_policy_attachment" "ssm_hybrid_core" {
  role       = aws_iam_role.ssm_hybrid.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# GitHub OIDC Provider
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # GitHub OIDC leaf CA thumbprints (AWS no longer enforces thumbprint validation
  # for this issuer; kept for explicitness and provider compatibility).
  thumbprint_list = [
    "6938fd4d98bab03faadb97b34396831e3780aea1",
    "1c58a3a8518e8759bf075b76b750d4f2df264fcd",
  ]
}

# GitHub Actions Deploy Role
data "aws_iam_policy_document" "github_deploy_assume_role" {
  statement {
    sid     = "AllowGitHubActionsAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_repository}:ref:refs/heads/${var.github_deploy_branch}",
        "repo:${split("/", var.github_repository)[0]}@*/${split("/", var.github_repository)[1]}@*:ref:refs/heads/${var.github_deploy_branch}",
      ]
    }
  }
}

data "aws_iam_policy_document" "github_deploy" {
  statement {
    sid    = "AllowSSMSendCommand"
    effect = "Allow"

    actions = [
      "ssm:SendCommand",
      "ssm:GetCommandInvocation",
      "ssm:CancelCommand"
    ]

    resources = [
      "arn:${data.aws_partition.current.partition}:ssm:${var.region}::document/AWS-RunShellScript",
      "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:managed-instance/mi-*",
      "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:instance/i-*",
      "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:command/*",
      "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:*"
    ]
  }
}

resource "aws_iam_role" "github_deploy" {
  name               = "${var.name_prefix}-github-deploy"
  assume_role_policy = data.aws_iam_policy_document.github_deploy_assume_role.json
  description        = "Role assumed by GitHub Actions to deploy via SSM"

  tags = merge(local.common_tags, {
    Name = "${var.name_prefix}-github-deploy"
  })
}

resource "aws_iam_role_policy" "github_deploy" {
  name   = "${var.name_prefix}-github-deploy-policy"
  role   = aws_iam_role.github_deploy.name
  policy = data.aws_iam_policy_document.github_deploy.json
}