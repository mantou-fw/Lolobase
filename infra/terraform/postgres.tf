# Provisions PostgreSQL + pgvector inside the managed LXC container.
# Existing containers imported into state are not recreated; rerun the same
# script via SSH/pct exec if provisioning was added after creation.
resource "terraform_data" "postgres_provision" {
  count = var.provision_postgres ? 1 : 0

  triggers_replace = [
    proxmox_virtual_environment_container.wiki_kb.vm_id,
    var.postgres_db_name,
    var.postgres_db_user,
    var.postgres_backup_retention_days,
    sha256(var.postgres_db_password)
  ]

  connection {
    type        = "ssh"
    host        = try(proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"], var.ct_ipv4_address)
    user        = var.ct_ssh_user
    private_key = var.ct_ssh_private_key_path != "" ? file(var.ct_ssh_private_key_path) : null
    agent       = var.ct_ssh_private_key_path == ""
    timeout     = "10m"
  }

  provisioner "file" {
    source      = "${path.module}/../../scripts/provision-postgres.sh"
    destination = "/tmp/provision-postgres.sh"
  }

  provisioner "remote-exec" {
    inline = [
      "chmod +x /tmp/provision-postgres.sh",
      "PG_DB_NAME='${var.postgres_db_name}' PG_DB_USER='${var.postgres_db_user}' PG_DB_PASSWORD='${var.postgres_db_password}' PG_BACKUP_RETENTION_DAYS='${var.postgres_backup_retention_days}' bash /tmp/provision-postgres.sh",
      "rm -f /tmp/provision-postgres.sh"
    ]
  }
}
