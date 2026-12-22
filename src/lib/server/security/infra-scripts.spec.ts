import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function read(relativePath: string): string {
	return readFileSync(path.resolve(relativePath), 'utf8').replaceAll('\r\n', '\n');
}

describe('QA batch B infrastructure and deploy hardening invariants', () => {
	it('H-06/H-08: runs only root-owned provisioning scripts and bootstraps wiki + Node/pnpm on fresh LXC', () => {
		const remote = read('scripts/remote-install.sh');
		const host = read('scripts/provision-app-host.sh');
		expect(remote).toContain('/usr/local/lib/wiki-kb');
		expect(remote).toContain('assert_root_script');
		expect(remote).toContain('SOURCE_HASH');
		expect(remote).toContain('INSTALLED_HASH');
		expect(remote).toContain('bash "$PROVISION_SCRIPT"');
		expect(remote).not.toContain('bash "$APP_DIR/scripts/provision-postgres.sh"');
		expect(remote).not.toMatch(/chown -R wiki:wiki "\$APP_DIR"/);
		expect(remote).toContain('chown -R root:root "$APP_DIR/build.next" "$APP_DIR/scripts.next"');
		expect(remote).toContain('Node.js >=22.15 is required');
		expect(remote).toContain('OS user \'${SERVICE_USER}\' is missing');

		expect(host).toContain('useradd --system --gid "$SERVICE_GROUP"');
		expect(host).toContain('deb.nodesource.com/setup_${NODE_MAJOR}.x');
		expect(host).toContain('npm install -g pnpm@10');
		expect(host).toContain('MIN_NODE_MINOR=15');
		expect(host).toContain('node_satisfies_engine');
		expect(host).toContain('Node.js >=22.15');
		const packageJson = JSON.parse(read('package.json'));
		expect(packageJson.engines.node).toBe('>=22.15');
		expect(read('infra/terraform/variables.tf')).toContain('>=22.15');
		expect(read('infra/terraform/terraform.tfvars.example')).toContain('Node >=22.15');
		expect(read('infra/terraform/README.md')).toContain('>=22.15');
	});

	it('H-07: backup runs as postgres-compatible owner, uses custom pg_dump, logs, traps, off-host copy, and docs restore', () => {
		const pg = read('scripts/provision-postgres.sh');
		expect(pg).toContain('chown root:postgres "$BACKUP_BIN"');
		expect(pg).toContain('chmod 750 "$BACKUP_BIN"');
		expect(pg).toMatch(/15 2 \* \* \* postgres \/usr\/local\/bin\/wiki-kb-pg-backup/);
		expect(pg).toContain('pg_dump -Fc');
		expect(pg).not.toContain('pg_dump -U postgres -d "$DB_NAME" | gzip');
		expect(pg).toContain('trap cleanup EXIT');
		expect(pg).toContain('TMP_OUT');
		expect(pg).toContain('BACKUP_LOG');
		expect(pg).toContain('OFFHOST_DIR');
		expect(pg).toContain('-mtime +"$RETENTION_DAYS" -delete');
		expect(pg).toContain('install -d -m 700 -o postgres -g postgres "$BACKUP_DIR"');

		const terraformReadme = read('infra/terraform/README.md');
		expect(terraformReadme).toContain('pg_restore --list');
		expect(terraformReadme).toContain('restore drill');
		expect(terraformReadme).toContain('postgres_backup_offhost_dir');
		expect(terraformReadme).toMatch(/not\*\* an off-host copy/);
	});

	it('H-08/M-11: Terraform provisions the host, avoids password argv, adds firewall/TLS/encryption/off-host docs, and has valid references', () => {
		const appTf = read('infra/terraform/app.tf');
		const postgresTf = read('infra/terraform/postgres.tf');
		const firewallTf = read('infra/terraform/firewall.tf');
		const variablesTf = read('infra/terraform/variables.tf');
		const example = read('infra/terraform/terraform.tfvars.example');
		const terraformReadme = read('infra/terraform/README.md');
		const mainTf = read('infra/terraform/main.tf');

		expect(appTf).toContain('provision-app-host.sh');
		expect(appTf).toContain('wiki_node_major');
		expect(postgresTf).toContain('depends_on = [');
		expect(postgresTf).toContain('terraform_data.app_bootstrap');
		expect(postgresTf).not.toContain("PG_DB_PASSWORD='${var.postgres_db_password}'");
		expect(postgresTf).toContain("PG_DB_PASSWORD_FILE='/root/wiki-kb-provision/pg-password'");
		expect(postgresTf).toContain('content     = var.postgres_db_password');
		expect(postgresTf).toContain('install -d -o root -g root -m 0700 /root/wiki-kb-provision');
		expect(postgresTf).toContain('chmod 600 /root/wiki-kb-provision/pg-password');
		expect(postgresTf).not.toContain('/tmp/wiki-kb');
		expect(postgresTf).toContain('PG_SSL_MODE=');
		expect(appTf).toContain('/root/wiki-kb-provision/provision-app-host.sh');
		expect(appTf).not.toContain('/tmp/wiki-kb-provision-app-host.sh');
		expect(variablesTf).toMatch(/variable "postgres_db_name"[\s\S]*?can\(regex\("\^\[A-Za-z_\]\[A-Za-z0-9_\]\*\$/);
		expect(variablesTf).toMatch(/variable "postgres_db_user"[\s\S]*?can\(regex\("\^\[A-Za-z_\]\[A-Za-z0-9_\]\*\$/);
		expect(variablesTf).toContain('var.postgres_backup_retention_days >= 1');

		expect(firewallTf).toContain('proxmox_virtual_environment_firewall_options');
		expect(firewallTf).toContain('proxmox_virtual_environment_firewall_rules');
		expect(firewallTf).toContain('container_id');
		expect(firewallTf).toContain('dport   = "5432"');
		expect(firewallTf).toContain('action  = "DROP"');
		expect(firewallTf).toContain('postgres_allowed_source');
		expect(variablesTf).toMatch(/variable "proxmox_insecure"[\s\S]*?default\s*=\s*false/);
		expect(example).toContain('proxmox_insecure  = false');
		expect(example).not.toMatch(/pveum user token add root@pam terraform-wiki --privsep=0/);
		expect(example).toContain('--privsep=1');
		expect(mainTf).toContain('enforce_encrypted_storage');
		expect(variablesTf).toContain('ct_datastore_encrypted');
		expect(variablesTf).toContain('postgres_backup_offhost_dir');
		expect(variablesTf).toContain('postgres_ssl_mode');
		expect(terraformReadme).toContain('terraform -chdir=infra/terraform validate');
		expect(terraformReadme).toContain('terraform -chdir=infra/terraform plan');
		expect(terraformReadme).toContain('LUKS');
		expect(terraformReadme).toContain('PG_SSL_MODE');
		expect(terraformReadme).not.toContain('PG_DB_PASSWORD=<secret>');

		// Static HCL sanity: braces balance and every var.* reference is declared.
		const varDefs = new Set(
			[...variablesTf.matchAll(/variable\s+"([A-Za-z0-9_]+)"/g)].map((match) => match[1])
		);
		for (const file of [
			'infra/terraform/main.tf',
			'infra/terraform/app.tf',
			'infra/terraform/postgres.tf',
			'infra/terraform/firewall.tf',
			'infra/terraform/outputs.tf',
			'infra/terraform/variables.tf'
		]) {
			const text = read(file);
			const opens = (text.match(/\{/g) || []).length;
			const closes = (text.match(/\}/g) || []).length;
			expect(opens, `${file} has balanced braces`).toBe(closes);
			if (!file.endsWith('variables.tf')) {
				for (const match of text.matchAll(/\bvar\.([A-Za-z0-9_]+)/g)) {
					expect(varDefs.has(match[1]), `${file} references declared var.${match[1]}`).toBe(true);
				}
			}
		}
	});

	it('M-13/M-14: deploy handles null LASTEXITCODE, fixed lock hash, per-port ORIGIN/env perms, rollback, and no secret argv', () => {
		const deploy = read('scripts/deploy-proxmox.ps1');
		const remote = read('scripts/remote-install.sh');
		const pg = read('scripts/provision-postgres.sh');

		expect(deploy).toContain('$global:LASTEXITCODE = 0');
		expect(deploy).toContain('$null -ne $exitCode');
		expect(deploy).toContain('WIKI_PORT=$Port');
		expect(deploy).not.toContain('Zero-downtime deploy succeeded');

		expect(remote).toContain('lock_hash()');
		expect(remote).toMatch(/\(cd "\$1" && sha256sum package\.json pnpm-lock\.yaml \| sha256sum/);
		expect(remote).toContain('detect_ct_ip()');
		expect(remote).toContain('refusing to write malformed ORIGIN');
		expect(remote).toContain('ORIGIN=http://${CT_IP}:${WIKI_PORT_VALUE}');
		expect(remote).toContain('rollback_release()');
		expect(remote).toContain('build.prev');
		expect(remote).toContain('scripts.prev');
		expect(remote).toContain('restart_and_check');
		expect(remote).toContain('systemctl restart wiki-kb');
		expect(remote).toContain('rm -rf "$APP_DIR/build.prev"');

		expect(remote).toContain('umask 077');
		expect(remote).toContain('write_env_file()');
		expect(remote).toContain('chmod 640 "$tmp"');
		expect(remote).toContain('PG_DB_PASSWORD_FILE="$PG_PASSWORD_TEMP"');
		expect(remote).not.toContain('process.argv[1]');
		expect(remote).not.toMatch(/node -e .*EXISTING_DB_URL/);
		expect(pg).toContain('PG_DB_PASSWORD_FILE');
		expect(pg).toContain('upsert_env_default PG_SSL_MODE');
		expect(pg).not.toMatch(/upsert_env PG_SSL_MODE/);
		expect(pg).toContain('chmod 640 "$ENV_FILE"');
		expect(pg).not.toContain('chown root:root "$BACKUP_BIN"');

		const smokeDoc = read('docs/smoke-test.md');
		expect(smokeDoc).toContain('pnpm smoke');
		expect(smokeDoc).not.toContain('smoke_access_token_2026');
		expect(smokeDoc).not.toContain('wkb_smoke_test_token_2026');
		expect(read('infra/terraform/README.md')).not.toContain('PG_DB_PASSWORD=<secret>');
	});
});
