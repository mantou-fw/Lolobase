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

  # Create a root-only staging directory before uploads (never predictable /tmp).
  provisioner "remote-exec" {
    inline = [
      "install -d -o root -g root -m 0700 /root/wiki-kb-provision",
      "rm -f /root/wiki-kb-provision/provision-postgres.sh /root/wiki-kb-provision/pg-password"
    ]
  }

  provisioner "file" {
    source      = "${path.module}/../../scripts/provision-postgres.sh"
    destination = "/root/wiki-kb-provision/provision-postgres.sh"
  }

  # Password is uploaded inside the root-only directory and passed by file path;
  # it never appears in remote-exec arguments or process argv, and is removed on exit.
  provisioner "file" {
    content     = var.postgres_db_password
    destination = "/root/wiki-kb-provision/pg-password"
  }

  provisioner "remote-exec" {
    inline = [
      "trap 'rm -f /root/wiki-kb-provision/provision-postgres.sh /root/wiki-kb-provision/pg-password' EXIT",
      "chmod 700 /root/wiki-kb-provision/provision-postgres.sh",
      "chmod 600 /root/wiki-kb-provision/pg-password",
      "PG_DB_NAME='${var.postgres_db_name}' PG_DB_USER='${var.postgres_db_user}' PG_DB_PASSWORD_FILE='/root/wiki-kb-provision/pg-password' PG_BACKUP_RETENTION_DAYS='${var.postgres_backup_retention_days}' PG_BACKUP_OFFHOST_DIR='${var.postgres_backup_offhost_dir}' PG_SSL_MODE='${var.postgres_ssl_mode}' bash /root/wiki-kb-provision/provision-postgres.sh"
    ]
  }

  depends_on = [
    proxmox_virtual_environment_container.wiki_kb,
    terraform_data.app_bootstrap
  ]
}
