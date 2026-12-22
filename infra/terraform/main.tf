provider "proxmox" {
  endpoint  = var.proxmox_endpoint
  api_token = var.proxmox_api_token
  insecure  = var.proxmox_insecure
}

resource "proxmox_virtual_environment_container" "wiki_kb" {
  node_name     = var.proxmox_node
  vm_id         = var.ct_id
  description   = "Lolobase (SvelteKit + PostgreSQL + MCP)"
  tags          = var.ct_tags
  unprivileged  = true
  start_on_boot = true
  started       = true

  features {
    nesting = true
    keyctl  = true
  }

  cpu {
    architecture = "amd64"
    cores        = var.ct_cores
  }

  memory {
    dedicated = var.ct_memory_mb
    swap      = var.ct_swap_mb
  }

  disk {
    datastore_id = var.ct_datastore
    size         = var.ct_disk_gb
  }

  operating_system {
    template_file_id = var.ct_template_id
    type             = "debian"
  }

  network_interface {
    name        = "eth0"
    bridge      = var.ct_bridge
    mac_address = var.ct_mac_address != "" ? var.ct_mac_address : null
  }

  initialization {
    hostname = var.ct_hostname

    ip_config {
      ipv4 {
        address = var.ct_ipv4_address
        gateway = var.ct_ipv4_address == "dhcp" ? null : var.ct_ipv4_gateway
      }
    }

    dynamic "user_account" {
      for_each = length(var.ct_ssh_public_keys) > 0 ? [1] : []
      content {
        keys = var.ct_ssh_public_keys
      }
    }
  }

  lifecycle {
    # Prevent accidental destruction or recreation of existing LXC holding PostgreSQL data
    prevent_destroy = true
    ignore_changes = [
      operating_system,
      initialization[0].user_account
    ]
    precondition {
      condition     = !var.enforce_encrypted_storage || var.ct_datastore_encrypted
      error_message = "Encrypted storage is enforced but ct_datastore_encrypted is false. Put the LXC disk on LUKS/encrypted ZFS storage and attest ct_datastore_encrypted = true, or disable enforce_encrypted_storage for non-production labs."
    }
  }
}
