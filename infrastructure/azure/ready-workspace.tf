# Operator-only template for an already provisioned isolated VM.
# Coder Start/Stop controls access; Azure power remains an operator action until RBAC is granted.
terraform {
  required_providers {
    coder = {
      source  = "coder/coder"
      version = "2.19.0"
    }
  }
}
provider "coder" {}
data "coder_workspace" "me" {}

resource "coder_agent" "main" {
  arch = "amd64"
  os   = "linux"
  dir  = "/srv/editorlm/user/Documents"
  metadata {
    key          = "documents"
    display_name = "Document storage"
    script       = "df -h /srv/editorlm | tail -n 1 | awk '{print $3 \" / \" $2}'"
    interval     = 60
    timeout      = 5
  }
}

# Associate the agent with the separately provisioned VM in Coder's resource graph.
resource "terraform_data" "virtual_machine" {
  input = { agent_id = coder_agent.main.id }
}

resource "coder_metadata" "virtual_machine" {
  resource_id = terraform_data.virtual_machine.id
  item {
    key   = "Power management"
    value = "Administrator managed Azure VM"
  }
}

resource "coder_app" "editorlm" {
  count        = data.coder_workspace.me.start_count
  agent_id     = coder_agent.main.id
  slug         = "editorlm"
  display_name = "Open EditorLM"
  url          = "http://127.0.0.1:8080/"
  icon         = "/icon/code.svg"
  subdomain    = true
  share        = "owner"
  healthcheck {
    url       = "http://127.0.0.1:8080/healthz"
    interval  = 10
    threshold = 6
  }
}
