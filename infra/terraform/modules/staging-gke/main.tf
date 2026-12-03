variable "project_id" { type = string }
variable "region" { type = string }
variable "name" { type = string }
variable "network" { type = string }
variable "subnetwork" { type = string }
variable "pods_range_name" { type = string }
variable "services_range_name" { type = string }

resource "google_container_cluster" "this" {
  name       = var.name
  project    = var.project_id
  location   = var.region
  network    = var.network
  subnetwork = var.subnetwork

  enable_autopilot    = true
  deletion_protection = true

  private_cluster_config {
    # GitHub-hosted deployment runners need the public control-plane endpoint; use a private runner before enabling it.
    enable_private_nodes = true
  }

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  datapath_provider = "ADVANCED_DATAPATH"

  ip_allocation_policy {
    cluster_secondary_range_name  = var.pods_range_name
    services_secondary_range_name = var.services_range_name
  }

  release_channel {
    channel = "REGULAR"
  }
}

output "name" { value = google_container_cluster.this.name }
output "endpoint" { value = google_container_cluster.this.endpoint }
