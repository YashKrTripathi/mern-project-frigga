# Deployment guide

## Ubuntu VM with Docker Compose

The [deployment script](../scripts/deploy-crm.mjs) targets a separate Compose project named `reposense-demo` in the SSH user's home directory. It sends an allowlist of source files and the operator's `server/.env` over SSH. Use a trusted account with Docker access. Keep the configuration file private and verify the SSH host key before the first deployment.

The workstation needs Node.js 22+, OpenSSH, tar and Docker Compose for the local check. The remote Ubuntu server needs Docker Engine and Compose 2.24.4 or newer. The server must reach GitHub, Atlas, the AI provider and Cloudflare. Allow its outbound IP in the correct Atlas project and confirm that the vector index is ready.

From the repository root in PowerShell, set the target and validate the package first.

```powershell
$env:CRM_SSH_TARGET = 'user@your-ubuntu-host'
node scripts/deploy-crm.mjs --check
node scripts/deploy-crm.mjs
```

The deployment uses the following services.

| Service | Role and readiness |
| --- | --- |
| server | Non-root Node process. The HTTP readiness endpoint checks Mongoose connectivity. Temporary storage is mounted at /tmp and capped at 512 MiB. |
| client | nginx serves the Vite bundle, proxies /api requests to server:4000 and resolves the upstream through Docker DNS. Its health check loads the root page. |
| tunnel | cloudflared connects outbound to Cloudflare and forwards browser traffic to client:80. No application ports are bound on the host. |

The [tunnel override](../compose.tunnel.yaml) sets two trusted proxy hops for the Cloudflare and nginx path. The base Compose file alone publishes port 8080. Use the two files together for this deployment. Production cookies require HTTPS.

## Recovery

Run these commands on the Ubuntu server to inspect the containers. Review logs locally and remove sensitive information before sharing them.

```bash
cd ~/reposense-demo
docker compose -p reposense-demo --env-file server/.env -f docker-compose.yml -f compose.tunnel.yaml ps
docker logs --tail 30 reposense-demo-server-1
docker logs --tail 30 reposense-demo-tunnel-1
```

- If the API restarts with a server selection error, check Atlas network access, DNS, outbound connectivity and the cluster state. Verify the server's egress IP instead of assuming it matches the IP used for SSH.
- After fixing connectivity, run `node scripts/deploy-crm.mjs --resume` on the workstation. This reuses the installed files and images. Run the full deployment when code or environment values change.
- If the tunnel just started and the browser reports NXDOMAIN, allow time for DNS caches to expire. Check the latest hostname in the tunnel logs. A [Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) is temporary.
- A successful readiness check confirms the database connection. Use the [browser test](../e2e/demo.spec.mjs) to verify the model provider, vector search, UI and deletion together.

To stop this demo, run the following in the remote project directory. MongoDB data and configuration remain in place.

```bash
docker compose -p reposense-demo --env-file server/.env -f docker-compose.yml -f compose.tunnel.yaml down
```

## Optional stable subdomain on Render

For a named demo without buying a domain, [create a Render Blueprint](https://dashboard.render.com/blueprints) from the public repository and select [render.yaml](../render.yaml). The service requests the name `reposense-yash`. Render assigns the final available onrender.com address. This is a separate deployment option. The current CRM server uses Docker.

1. Use a separate database for the hosted copy. Two independent API processes sharing a database could mark each other's running indexing jobs as interrupted at startup. Create the same [Atlas index](atlas-vector-search-index.json).
2. Confirm the free plan and fill the prompted environment values using the [example configuration](../server/.env.example). Keep keys in the dashboard. Allow the [service's outbound IP ranges](https://render.com/docs/outbound-ip-addresses) in Atlas and use a database user scoped to this database.
3. The build installs development tools and builds both workspaces. With `SERVE_CLIENT=true`, Express serves only the generated client directory alongside the API. This keeps the browser and session cookie on one origin.
4. Open the assigned HTTPS address, check `/api/readyz`, then test the guest workflow. [Free instances](https://render.com/docs/free) sleep after 15 idle minutes, so allow for a cold start. The in-memory sign-in session can be lost when a process stops.

To keep the application on Ubuntu under a permanent custom domain instead, configure a [named tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) with a domain you control and route its public hostname to `http://client:80` on the same Docker network.
