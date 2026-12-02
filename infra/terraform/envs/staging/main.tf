terraform {
  required_version = ">= 1.6"

  backend "gcs" {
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
variable "cloudsql_app_password" {
  type      = string
  sensitive = true
}
variable "cloudsql_admin_password" {
  type      = string
  sensitive = true
}
variable "cloudsql_tier" {
  type    = string
  default = "db-custom-1-3840"
}
variable "slack_team" { type = string }
variable "slack_channel" { type = string }
variable "slack_auth_token" {
  type      = string
  sensitive = true
}
variable "cloudflare_enable_bot_management" {
  type    = bool
  default = false
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

resource "google_project_service" "required" {
  for_each = toset([
    "compute.googleapis.com",
    "container.googleapis.com",
    "artifactregistry.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "sqladmin.googleapis.com",
    "servicenetworking.googleapis.com",
    "monitoring.googleapis.com",
    "logging.googleapis.com",
  ])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

module "network" {
  source        = "../../modules/staging-network"
  project_id    = var.project_id
  region        = var.region
  name          = "cuesync-staging"
  subnet_cidr   = "10.40.0.0/20"
  pods_cidr     = "10.48.0.0/16"
  services_cidr = "10.49.0.0/20"
  depends_on    = [google_project_service.required]
}

resource "google_compute_global_address" "private_services" {
  project       = var.project_id
  name          = "cuesync-staging-private-services"
  address_type  = "INTERNAL"
  purpose       = "VPC_PEERING"
  network       = module.network.network_self_link
  prefix_length = 16
}

resource "google_service_networking_connection" "private_services" {
  network                 = module.network.network_self_link
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
  depends_on              = [google_project_service.required]
}

module "gke" {
  source              = "../../modules/staging-gke"
  project_id          = var.project_id
  region              = var.region
  name                = "cuesync-staging"
  network             = module.network.network_self_link
  subnetwork          = module.network.subnetwork_name
  pods_range_name     = module.network.pods_range_name
  services_range_name = module.network.services_range_name
  depends_on          = [google_project_service.required]
}

module "cloudsql" {
  source            = "../../modules/staging-cloudsql"
  project_id        = var.project_id
  region            = var.region
  name              = "cuesync-staging-pg"
  network_self_link = module.network.network_self_link
  high_availability = false
  read_replicas     = 0
  tier              = var.cloudsql_tier
  app_password      = var.cloudsql_app_password
  admin_password    = var.cloudsql_admin_password
  depends_on        = [google_service_networking_connection.private_services]
}

resource "google_compute_global_address" "api_origin" {
  project = var.project_id
  name    = "cuesync-staging-api-origin"
}

module "edge" {
  source                = "../../modules/staging-cloudflare"
  zone_id               = var.cloudflare_zone_id
  domain                = var.domain
  subdomain             = "api-staging"
  origin_subdomain      = "origin-api-staging"
  origin_ip             = google_compute_global_address.api_origin.address
  enable_bot_management = var.cloudflare_enable_bot_management
}

data "google_service_account" "gha_deploy" {
  project    = var.project_id
  account_id = "gha-deploy"
}

resource "google_project_iam_member" "staging_terraform" {
  for_each = toset([
    "roles/cloudsql.admin",
    "roles/compute.networkAdmin",
    "roles/compute.securityAdmin",
    "roles/container.admin",
    "roles/iam.serviceAccountAdmin",
    "roles/iam.serviceAccountUser",
    "roles/monitoring.editor",
    "roles/resourcemanager.projectIamAdmin",
    "roles/serviceusage.serviceUsageAdmin",
    "roles/serviceusage.serviceUsageConsumer",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${data.google_service_account.gha_deploy.email}"
}

resource "google_service_account" "comptoir" {
  project      = var.project_id
  account_id   = "cuesync-staging-comptoir"
  display_name = "CueSync staging comptoir Cloud SQL access"
}

resource "google_project_iam_member" "comptoir_cloudsql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.comptoir.email}"
}

resource "google_service_account_iam_member" "comptoir_workload_identity" {
  service_account_id = google_service_account.comptoir.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[cuesync/comptoir]"
}

resource "google_monitoring_notification_channel" "slack" {
  project      = var.project_id
  display_name = "CueSync staging Slack"
  type         = "slack"
  labels = {
    channel_name = var.slack_channel
    team         = var.slack_team
  }
  sensitive_labels {
    auth_token = var.slack_auth_token
  }
}

resource "google_monitoring_uptime_check_config" "api" {
  project      = var.project_id
  display_name = "CueSync staging product API"
  timeout      = "10s"
  period       = "60s"

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = "api-staging.${var.domain}"
    }
  }

  http_check {
    path         = "/produit/public/salles"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }
}

resource "google_monitoring_alert_policy" "api_uptime" {
  project      = var.project_id
  display_name = "CueSync staging API unavailable"
  combiner     = "OR"
  enabled      = true
  notification_channels = [
    google_monitoring_notification_channel.slack.name,
  ]

  conditions {
    display_name = "Public API uptime check is failing"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND resource.label.host=\"api-staging.${var.domain}\""
      duration        = "120s"
      comparison      = "COMPARISON_LT"
      threshold_value = 1
      trigger { count = 1 }
      aggregations {
        alignment_period   = "120s"
        per_series_aligner = "ALIGN_NEXT_OLDER"
      }
    }
  }
}

resource "google_monitoring_alert_policy" "comptoir_restarts" {
  project      = var.project_id
  display_name = "CueSync staging comptoir restarting"
  combiner     = "OR"
  enabled      = true
  notification_channels = [
    google_monitoring_notification_channel.slack.name,
  ]

  conditions {
    display_name = "Comptoir container restarts exceed three in five minutes"
    condition_threshold {
      filter          = "metric.type=\"kubernetes.io/container/restart_count\" AND resource.type=\"k8s_container\" AND resource.label.namespace_name=\"cuesync\" AND resource.label.container_name=\"comptoir\""
      duration        = "300s"
      comparison      = "COMPARISON_GT"
      threshold_value = 3
      trigger { count = 1 }
      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_DELTA"
      }
    }
  }
}

output "cluster_name" { value = module.gke.name }
output "origin_ip" { value = google_compute_global_address.api_origin.address }
output "cloudsql_connection_name" { value = module.cloudsql.primary_connection_name }
output "database_name" { value = module.cloudsql.database_name }
output "comptoir_service_account" { value = google_service_account.comptoir.email }
