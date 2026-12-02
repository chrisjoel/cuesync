terraform {
  required_version = ">= 1.6"

  backend "gcs" {
    bucket = "REPLACE_ME-cuesync-tfstate"
    prefix = "production"
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.52"
    }
  }
}

variable "project_id" { type = string }
variable "region" {
  type    = string
  default = "europe-west1"
}
variable "cloudflare_api_token" {
  type      = string
  sensitive = true
}
variable "cloudflare_zone_id" { type = string }
variable "domain" {
  type    = string
  default = "cuesync.app"
}
variable "origin_ip" { type = string }
variable "github_repository" {
  description = "owner/repo allowed to deploy through Workload Identity Federation"
  type        = string
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

# Workload Identity Federation is created once (production env owns it) and reused by staging.
module "wif" {
  source            = "../../modules/wif"
  project_id        = var.project_id
  github_repository = var.github_repository
}

module "gke" {
  source     = "../../modules/gke"
  project_id = var.project_id
  region     = var.region
  name       = "cuesync-production"
}

# module "cloudsql" {
#   source            = "../../modules/cloudsql"
#   project_id        = var.project_id
#   region            = var.region
#   name              = "cuesync-production-pg"
#   network_self_link = "projects/${var.project_id}/global/networks/default"
#   high_availability = true
#   read_replicas     = 2
# }

module "edge" {
  source    = "../../modules/cloudflare"
  zone_id   = var.cloudflare_zone_id
  domain    = var.domain
  subdomain = "api"
  origin_ip = var.origin_ip
}

output "wif_provider" { value = module.wif.provider_name }
output "build_sa" { value = module.wif.build_sa_email }
output "deploy_sa" { value = module.wif.deploy_sa_email }
