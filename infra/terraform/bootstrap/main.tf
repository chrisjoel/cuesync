# Human apply, once, from a laptop. The pipeline validates this directory and does not apply it.
# It creates the identity the pipeline later assumes, so the pipeline cannot be the thing that creates it.
# Remote state bucket is passed at init time. There is no bucket name in this file.
#
#   terraform init -backend-config="bucket=YOUR_STATE_BUCKET" -backend-config="prefix=bootstrap"
#   terraform apply

terraform {
  required_version = ">= 1.6"

  backend "gcs" {}

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

variable "project_id" { type = string }
variable "region" {
  type    = string
  default = "europe-west1"
}
variable "github_repository" {
  description = "owner/repo allowed to deploy through Workload Identity Federation"
  type        = string
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_project_service" "required" {
  for_each = toset([
    "compute.googleapis.com",
    "container.googleapis.com",
    "artifactregistry.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "cloudresourcemanager.googleapis.com",
  ])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

module "wif" {
  source            = "../modules/wif"
  project_id        = var.project_id
  github_repository = var.github_repository

  depends_on = [google_project_service.required]
}

module "registry" {
  source     = "../modules/registry"
  project_id = var.project_id
  region     = var.region

  depends_on = [google_project_service.required]
}

output "wif_provider" { value = module.wif.provider_name }
output "build_sa" { value = module.wif.build_sa_email }
output "deploy_sa" { value = module.wif.deploy_sa_email }
output "image_prefix" { value = module.registry.image_prefix }
