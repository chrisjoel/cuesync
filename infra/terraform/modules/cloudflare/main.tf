# Cloudflare edge configuration as code: DNS + WAF custom rules + a rate limit on the API.
# (Provider v4 syntax. The Worker itself is deployed by `wrangler deploy` from the pipeline.)

terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.52"
    }
  }
}

variable "zone_id" { type = string }
variable "domain" { type = string }    # e.g. cuesync.app
variable "subdomain" { type = string } # e.g. "api" or "api-staging"
variable "origin_ip" { type = string } # public IP / LB of the cluster ingress (proxied, so it stays hidden)

resource "cloudflare_record" "api" {
  zone_id = var.zone_id
  name    = var.subdomain
  type    = "A"
  content = var.origin_ip
  proxied = true # traffic goes THROUGH Cloudflare: WAF, DDoS protection and caching apply
}

# --- WAF custom rules (evaluated before the request reaches your Worker) ---
resource "cloudflare_ruleset" "waf_custom" {
  zone_id     = var.zone_id
  name        = "cuesync custom WAF rules"
  description = "Block obvious abuse before it costs money"
  kind        = "zone"
  phase       = "http_request_firewall_custom"

  rules {
    action      = "block"
    description = "Block requests with an unexpected HTTP method on the API"
    expression  = "(http.host eq \"${var.subdomain}.${var.domain}\" and not http.request.method in {\"GET\" \"POST\" \"PUT\" \"PATCH\" \"DELETE\" \"OPTIONS\" \"HEAD\"})"
    enabled     = true
  }

  rules {
    action      = "managed_challenge"
    description = "Challenge likely bots on write endpoints"
    expression  = "(http.host eq \"${var.subdomain}.${var.domain}\" and http.request.method eq \"POST\" and cf.bot_management.score lt 30 and not cf.bot_management.verified_bot)"
    enabled     = true
  }
}

# --- Rate limiting: protects login and sync endpoints from brute force / floods ---
resource "cloudflare_ruleset" "rate_limit" {
  zone_id = var.zone_id
  name    = "cuesync rate limiting"
  kind    = "zone"
  phase   = "http_ratelimit"

  rules {
    action      = "block"
    description = "Max 300 API requests / minute / IP"
    expression  = "(http.host eq \"${var.subdomain}.${var.domain}\")"
    enabled     = true
    ratelimit {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 60
      requests_per_period = 300
      mitigation_timeout  = 60
    }
  }
}
