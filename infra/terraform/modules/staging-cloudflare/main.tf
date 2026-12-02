terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.52"
    }
  }
}

variable "zone_id" { type = string }
variable "domain" { type = string }
variable "subdomain" { type = string }
variable "origin_ip" { type = string }
variable "origin_subdomain" { type = string }
variable "enable_bot_management" {
  type    = bool
  default = false
}

resource "cloudflare_record" "api" {
  zone_id = var.zone_id
  name    = var.subdomain
  type    = "A"
  content = var.origin_ip
  proxied = true
}

resource "cloudflare_record" "origin" {
  zone_id = var.zone_id
  name    = var.origin_subdomain
  type    = "A"
  content = var.origin_ip
  proxied = false
}

resource "cloudflare_ruleset" "waf_custom" {
  zone_id     = var.zone_id
  name        = "cuesync staging custom WAF rules"
  description = "Block unexpected API methods and optionally challenge bots."
  kind        = "zone"
  phase       = "http_request_firewall_custom"

  rules {
    action      = "block"
    description = "Block unexpected methods on the staging API."
    expression  = "(http.host eq \"${var.subdomain}.${var.domain}\" and not http.request.method in {\"GET\" \"POST\" \"PUT\" \"PATCH\" \"DELETE\" \"OPTIONS\" \"HEAD\"})"
    enabled     = true
  }

  dynamic "rules" {
    for_each = var.enable_bot_management ? [true] : []
    content {
      action      = "managed_challenge"
      description = "Challenge likely bots on write endpoints."
      expression  = "(http.host eq \"${var.subdomain}.${var.domain}\" and http.request.method eq \"POST\" and cf.bot_management.score lt 30 and not cf.bot_management.verified_bot)"
      enabled     = true
    }
  }
}

resource "cloudflare_ruleset" "rate_limit" {
  zone_id = var.zone_id
  name    = "cuesync staging rate limiting"
  kind    = "zone"
  phase   = "http_ratelimit"

  rules {
    action      = "block"
    description = "Max 50 API requests per 10 seconds per IP."
    expression  = "(http.host eq \"${var.subdomain}.${var.domain}\")"
    enabled     = true
    ratelimit {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 10
      requests_per_period = 50
      mitigation_timeout  = 10
    }
  }
}
