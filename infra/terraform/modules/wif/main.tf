# Workload Identity Federation: lets GitHub Actions authenticate to Google Cloud WITHOUT a stored
# service-account key. GitHub gives each workflow run a short-lived signed token (OIDC); Google
# checks it and trades it for temporary credentials - only if it comes from YOUR repo and branch.

variable "project_id" { type = string }
variable "github_repository" { type = string } # "owner/repo"
variable "deploy_branch" {
  type    = string
  default = "refs/heads/master"
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }
  # Staging CI only runs from master; reject other repositories and refs at the provider boundary.
  attribute_condition = "assertion.repository == \"${var.github_repository}\" && assertion.ref == \"${var.deploy_branch}\""

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

# Build SA: may push staging images, only from the staging deployment branch.
resource "google_service_account" "build" {
  project      = var.project_id
  account_id   = "gha-build"
  display_name = "GitHub Actions - build images"
}

# Deploy SA: may change staging resources. ONLY usable from the deploy branch (master).
resource "google_service_account" "deploy" {
  project      = var.project_id
  account_id   = "gha-deploy"
  display_name = "GitHub Actions - deploy"
}

resource "google_service_account_iam_member" "build" {
  service_account_id = google_service_account.build.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.ref/${var.deploy_branch}"
}

resource "google_service_account_iam_member" "deploy" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  # We match on the `ref` claim (not the `sub` claim): when a job uses a GitHub Environment, `sub`
  # becomes "repo:owner/repo:environment:production" and no longer contains the branch. The repository
  # is already pinned by the provider's attribute_condition above.
  member = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.ref/${var.deploy_branch}"
}

resource "google_project_iam_member" "build_artifact_writer" {
  project = var.project_id
  role    = "roles/artifactregistry.writer"
  member  = "serviceAccount:${google_service_account.build.email}"
}

resource "google_project_iam_member" "deploy_gke" {
  project = var.project_id
  role    = "roles/container.developer"
  member  = "serviceAccount:${google_service_account.deploy.email}"
}

output "provider_name" { value = google_iam_workload_identity_pool_provider.github.name }
output "build_sa_email" { value = google_service_account.build.email }
output "deploy_sa_email" { value = google_service_account.deploy.email }
