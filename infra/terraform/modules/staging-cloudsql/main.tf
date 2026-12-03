variable "project_id" { type = string }
variable "region" { type = string }
variable "name" { type = string }
variable "tier" {
  type    = string
  default = "db-custom-2-7680"
}
variable "read_replicas" {
  type    = number
  default = 0
}
variable "high_availability" {
  type    = bool
  default = false
}
variable "network_self_link" {
  description = "VPC used for private IP"
  type        = string
}
variable "app_password" {
  type      = string
  sensitive = true
}
variable "admin_password" {
  type      = string
  sensitive = true
}
variable "database_name" {
  type    = string
  default = "cuesync"
}

resource "google_sql_database_instance" "primary" {
  name                = var.name
  project             = var.project_id
  region              = var.region
  database_version    = "POSTGRES_16"
  deletion_protection = true

  settings {
    tier              = var.tier
    availability_type = var.high_availability ? "REGIONAL" : "ZONAL"
    disk_autoresize   = true
    database_flags {
      name  = "log_connections"
      value = "on"
    }
    ip_configuration {
      ipv4_enabled    = false
      private_network = var.network_self_link
      ssl_mode        = "ENCRYPTED_ONLY"
    }
    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
    }
  }
}

resource "google_sql_database" "app" {
  project  = var.project_id
  instance = google_sql_database_instance.primary.name
  name     = var.database_name
}

resource "google_sql_user" "app" {
  project  = var.project_id
  instance = google_sql_database_instance.primary.name
  name     = "cuesync_app"
  password = var.app_password
}

resource "google_sql_user" "postgres" {
  project  = var.project_id
  instance = google_sql_database_instance.primary.name
  name     = "postgres"
  password = var.admin_password
}

output "primary_connection_name" { value = google_sql_database_instance.primary.connection_name }
output "database_name" { value = google_sql_database.app.name }
