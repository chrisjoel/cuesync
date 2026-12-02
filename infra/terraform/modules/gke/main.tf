# GKE Autopilot: Google manages the nodes for you; you only declare pods and pay per pod resources.
# Good fit for learning and for small teams: no node pools to size or patch.

variable "project_id" { type = string }
variable "region" { type = string }
variable "name" { type = string }

resource "google_container_cluster" "this" {
  name     = var.name
  project  = var.project_id
  location = var.region

  enable_autopilot    = true
  deletion_protection = true

  # Private nodes: no public IPs. The control plane endpoint stays reachable for CI.
  private_cluster_config {
    enable_private_nodes = true
  }

  # Workload Identity: pods get Google identities without any JSON key files.
  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  # Dataplane V2 enforces Kubernetes NetworkPolicies (needed by infra/k8s/base/networkpolicy.yaml).
  datapath_provider = "ADVANCED_DATAPATH"

  release_channel {
    channel = "REGULAR"
  }
}

output "name" { value = google_container_cluster.this.name }
output "endpoint" { value = google_container_cluster.this.endpoint }
