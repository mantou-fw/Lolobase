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
    var.postgres_backup_offhost_dir,
    var.postgres_ssl_mode,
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
    destination = "/tmp/wiki-kb-provision-postgres.sh"
  }

  # Password is uploaded as a root-only file and passed by file path; it never
  # appears in remote-exec arguments, process argv, or shell history.
  provisioner "file" {
    content     = var.postgres_db_password
    destination = "/tmp/wiki-kb-pg-password"
  }

  provisioner "remote-exec" {
    inline = [
      "trap 'rm -f /tmp/wiki-kb-provision-postgres.sh /tmp/wiki-kb-pg-password' EXIT",
      "chmod 700 /tmp/wiki-kb-provision-postgres.sh",
      "chmod 600 /tmp/wiki-kb-pg-password",
      "PG_DB_NAME='${var.postgres_db_name}' PG_DB_USER='${var.postgres_db_user}' PG_DB_PASSWORD_FILE='/tmp/wiki-kb-pg-password' PG_BACKUP_RETENTION_DAYS='${var.postgres_backup_retention_days}' PG_BACKUP_OFFHOST_DIR='${var.postgres_backup_offhost_dir}' PG_SSL_MODE='${var.postgres_ssl_mode}' bash /tmp/wiki-kb-provision-postgres.sh"
    ]
  }

  depends_on = [
    proxmox_virtual_environment_container.wiki_kb,
    terraform_data.app_bootstrap
  ]
}
