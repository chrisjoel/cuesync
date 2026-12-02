# Cloud SQL for PostgreSQL, with optional read replicas (reads for rankings / venue discovery).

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

    ip_configuration {
      ipv4_enabled    = false # no public IP
      private_network = var.network_self_link
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
    }
  }
}

resource "google_sql_database_instance" "replica" {
  count                = var.read_replicas
  name                 = "${var.name}-replica-${count.index + 1}"
  project              = var.project_id
  region               = var.region
  database_version     = "POSTGRES_16"
  master_instance_name = google_sql_database_instance.primary.name
  deletion_protection  = true

  replica_configuration {
    failover_target = false
  }

  settings {
    tier = var.tier
    ip_configuration {
      ipv4_enabled    = false
      private_network = var.network_self_link
      ssl_mode        = "ENCRYPTED_ONLY"
    }
  }
}

output "primary_connection_name" { value = google_sql_database_instance.primary.connection_name }
