terraform {
  required_version = ">= 1.6"

  # Remote state: Terraform's memory of what exists. Create this bucket once, by hand, with versioning on.
  backend "gcs" {
    bucket = "REPLACE_ME-cuesync-tfstate"
    prefix = "staging"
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

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

module "gke" {
  source     = "../../modules/gke"
  project_id = var.project_id
  region     = var.region
  name       = "cuesync-staging"
}

# Uncomment once a VPC with private services access exists (see docs/05-cicd.md, "Going further").
# module "cloudsql" {
#   source            = "../../modules/cloudsql"
#   project_id        = var.project_id
#   region            = var.region
#   name              = "cuesync-staging-pg"
#   network_self_link = "projects/${var.project_id}/global/networks/default"
#   read_replicas     = 0
# }

module "edge" {
  source    = "../../modules/cloudflare"
  zone_id   = var.cloudflare_zone_id
  domain    = var.domain
  subdomain = "api-staging"
  origin_ip = var.origin_ip
}
