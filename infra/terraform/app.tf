resource "terraform_data" "app_bootstrap" {
  triggers_replace = [
    proxmox_virtual_environment_container.wiki_kb.vm_id,
    var.wiki_node_major
  ]

  connection {
    type        = "ssh"
    host        = try(proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"], var.ct_ipv4_address)
    user        = var.ct_ssh_user
    private_key = var.ct_ssh_private_key_path != "" ? file(var.ct_ssh_private_key_path) : null
    agent       = var.ct_ssh_private_key_path == ""
    timeout     = "10m"
  }

  # Create a root-only working directory first so file uploads never land in a
  # predictable world-writable /tmp path. Secret file is chmod 600 then removed.
  provisioner "remote-exec" {
    inline = [
      "install -d -o root -g root -m 0700 /root/wiki-kb-provision",
      "rm -f /root/wiki-kb-provision/provision-app-host.sh"
    ]
  }

  provisioner "file" {
    source      = "${path.module}/../../scripts/provision-app-host.sh"
    destination = "/root/wiki-kb-provision/provision-app-host.sh"
  }

  provisioner "remote-exec" {
    inline = [
      "trap 'rm -f /root/wiki-kb-provision/provision-app-host.sh' EXIT",
      "chmod 700 /root/wiki-kb-provision/provision-app-host.sh",
      "WIKI_NODE_MAJOR='${var.wiki_node_major}' bash /root/wiki-kb-provision/provision-app-host.sh"
    ]
  }

  depends_on = [proxmox_virtual_environment_container.wiki_kb]
}
