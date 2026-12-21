# RepoSense

[![CI](https://github.com/YashKrTripathi/mern-project-frigga/actions/workflows/ci.yml/badge.svg)](https://github.com/YashKrTripathi/mern-project-frigga/actions/workflows/ci.yml)
**MongoDB Atlas · Express · React · Node.js · TypeScript**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/unisync-ai-logo-dark.svg">
  <img align="right" width="132" alt="UniSync AI" src="docs/assets/unisync-ai-logo-light.svg">
</picture>

When you join a project, you often know what you want to change before you know which file to open. RepoSense indexes a GitHub repository and answers questions about its code. Each source card links to the relevant file and line range so you can check the answer yourself.

> [!IMPORTANT]
> **RepoSense runs on my self-hosted UniSyncAI API.** I host UniSyncAI on my own server and use **Qwen** to answer questions about code. RepoSense calls the OpenAI-compatible API from Express. The browser never receives the API key.
>
> The deployed app uses `unisync-embedding` to turn code chunks and questions into vectors for MongoDB Atlas. It sends the question and retrieved code to Qwen through the `HINDVI` chat alias. [See the integration](#unisyncai-integration).

[Code0 development log](.code0/docs/CODE0-DEVELOPMENT-LOG.md) · [Demo](#demo) · [Deployment](#ubuntu-deployment) · [Run locally](#run-locally) · [Tests](#testing)

## Working with Code0

**[Read the full Code0 development log](.code0/docs/CODE0-DEVELOPMENT-LOG.md)** | [Download the original Word log](https://raw.githubusercontent.com/YashKrTripathi/mern-project-frigga/main/.code0/docs/CODE0-DEVELOPMENT-LOG.docx)

The December 20 log records 181 tests at that stage. The [submission build](#testing) passed 195 tests on December 21.

I used the [Code0 VS Code extension](https://marketplace.visualstudio.com/items?itemName=frigga.code0) during the original development phases. The [approved task list](.code0/tasks/6b26cf3c18b0984e7713e330.md) and [phase notes](docs/phase1.md) record the starting scope. These are five examples of the work and how I checked it.

| Activity | How Code0 helped | Independent check and outcome |
| --- | --- | --- |
| Planning | Split the application into ingestion, retrieval, API, UI and testing milestones. | Compared the plan with the route and service boundaries. The [indexing job](server/src/services/ingester.ts) runs separately from the HTTP response, so the browser can follow progress. |
| Atlas integration | Drafted the vector search pipeline and its projection. | Inspected the [pipeline tests](server/tests/retriever.test.ts) for the repository filter and excluded embedding field. The API returns evidence without raw vectors. |
| API debugging | Traced why validated values reached controllers as undefined. | Followed a real URL and repository ID through the middleware. [HTTP tests](server/tests/api.test.ts) now assert the arguments received by database methods, catching a mistake a status-only test missed. |
| React state | Helped build the repository list, polling hook and answer cards. | Compared the [server status enum](server/src/models/Repo.ts) with [the client hook](client/src/useRepos.ts). Polling now tracks pending jobs and stops on ready or failed. |
| Provider configuration | Moved model names and the API base URL into configuration. | Re-ran the suite with a different model name and found a hard-coded test expectation. The [embedding test](server/tests/embedder.test.ts) now checks the outgoing model and 1,536 dimensions. |

Codex also assisted with later GitHub integration, the UI refresh, deployment troubleshooting and browser tests. The Code0 examples above describe the earlier work.

## Demo

![RepoSense workspace with public URL input, GitHub picker and example repositories](docs/screenshots/workspace.png)

1. Paste [sindresorhus/escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp) into **Public URL** and click **Index repository**. No login is required for this path.
2. When the status changes from **Queued** to **Ready**, ask **How does escapeStringRegexp handle a hyphen and why? Cite index.js.**
3. Compare the answer with the linked [implementation](https://github.com/sindresorhus/escape-string-regexp/blob/HEAD/index.js). It handles a hyphen separately because a simple backslash escape can be invalid under Unicode rules.
4. Select **Remove** and confirm to delete this index, its chunks and its query audit records. The GitHub repository is unchanged.

![Answer to the hyphen question with the tools used, cited lines and source code](docs/screenshots/answer.png)

For private code, choose **My GitHub**, sign in using the device code, and grant the GitHub App access to selected repositories. Refresh the picker after installing the app. Signing in opens an account library separate from the guest library.

## Ubuntu deployment

**8 vCPUs · 15 GiB RAM · 391 GiB root filesystem** on an Ubuntu 24.04.4 LTS virtual machine. These are the resources visible to the shared CRM host. RepoSense runs in its own Compose project.

| Layer | Deployed configuration |
| --- | --- |
| Compute | KVM, full virtualization, x86-64, QEMU Virtual CPU 2.5+, two virtual sockets with four cores each |
| Runtime | Docker Engine 29.9.3, Docker Compose 5.7.0, Node.js 22 Alpine and nginx 1.27 Alpine |
| Routing | Cloudflare Quick Tunnel → nginx on port 80 → Express on port 4000. The tunnel override removes all published host ports. |
| Data | MongoDB Atlas stores indexes, redacted code chunks and query records. A 512 MiB tmpfs holds working files in the API container. |
| Readiness | Compose waits for the API database check before starting nginx. The deploy script checks the public readiness response after the tunnel starts. |

**Deployment issue resolved.** Both images built, but the API kept restarting because it could not connect to Atlas. After checking the CRM server's outbound access and updating the Atlas IP access list, the existing images started successfully. A browser test then exercised the public HTTPS route through to a cited answer and deletion.

### How I got the public demo URL

I used a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) to share the Ubuntu deployment over HTTPS without buying a domain or opening an inbound port. Once nginx was healthy, [Docker Compose](compose.tunnel.yaml) started the `cloudflared` container with this command.

```sh
cloudflared tunnel --no-autoupdate --url http://client:80
```

Inside the Docker network, `client` is the nginx service. The tunnel connects outbound to Cloudflare, which assigns a random `*.trycloudflare.com` subdomain and prints the HTTPS URL in the container logs. My [deployment script](scripts/deploy-crm.mjs) reads that URL and checks `/api/readyz` through the public route to confirm the API can reach MongoDB.

The subdomain is temporary. Restarting the tunnel can change the URL, so I share the current link separately from the repository.

[Deployment instructions](docs/DEPLOYMENT.md) cover the CRM deployment, recovery and a single-service hosting alternative. Server login details and credentials stay outside Git.

## How it works

```mermaid
flowchart LR
  UI[React workspace] -->|Same-origin API| API[Express + Node.js]
  API -->|Download archive| GH[GitHub]
  API -->|202 Accepted| Job[In-process indexing]
  Job -->|Redact and chunk| AI[UniSyncAI embeddings]
  AI -->|Vectors| Job
  Job -->|Chunks and vectors| DB[(MongoDB Atlas)]
  API -->|Question| Agent[Tool loop]
  Agent -->|Filter by repoId| DB
  Agent -->|Evidence| Chat[Qwen via UniSyncAI]
  Chat -->|Answer| Agent
  Agent -->|Answer and sources| UI
```

- **Indexing.** The [ingester](server/src/services/ingester.ts) extracts supported files, redacts common secret patterns before splitting text into overlapping chunks, and writes embeddings in batches. The UI polls while indexing is pending.
- **Retrieval.** The [retriever](server/src/services/retriever.ts) filters Atlas Vector Search by repository ID before ranking. The browser receives source text and line ranges. Embeddings stay server-side.
- **Answers.** The [agent](server/src/services/agent.ts) can search, list files or read a file for up to five iterations. Repeated evidence shares a citation number. When it finds no usable evidence it returns an insufficient-context response.
- **Access.** [Session middleware](server/src/routes/github.ts) assigns guest or GitHub workspaces. The API checks ownership for status, chat and removal. For a GitHub selection, it verifies the repository ID and current read access before indexing and answering.

### UniSyncAI integration

I run the model service separately from the MERN application. That lets me change the model behind the API without changing the React client or the retrieval logic.

| Server setting | Value in the Ubuntu deployment | Where it is used |
| --- | --- | --- |
| `OPENAI_BASE_URL` | `https://unisyncai.dypiu.ac.in:443/v1` | OpenAI-compatible endpoint for both services |
| `OPENAI_CHAT_MODEL` | `HINDVI` | The [agent](server/src/services/agent.ts) calls Qwen through this alias to select tools and compose an answer. |
| `OPENAI_EMBEDDING_MODEL` | `unisync-embedding` | The [embedder](server/src/services/embedder.ts) checks that each vector has 1,536 dimensions, matching the Atlas index. |

The `OPENAI_*` variable names follow the SDK convention. Running a local copy requires your own provider credentials. You can use a compatible endpoint without access to my server.

## Run locally

Use Node.js 22 or 24, npm, MongoDB Atlas with Vector Search, and an OpenAI-compatible provider with a chat model and a 1,536-dimensional embedding model.

```bash
git clone https://github.com/YashKrTripathi/mern-project-frigga.git
cd mern-project-frigga
npm ci
cp server/.env.example server/.env
```

1. Set `MONGODB_URI` and `OPENAI_API_KEY` in `server/.env`. For another provider, also set `OPENAI_BASE_URL`, `OPENAI_CHAT_MODEL` and `OPENAI_EMBEDDING_MODEL`. See the [configuration template](server/.env.example).
2. In Atlas, allow the application's outbound IP. Create a **Vector Search** index named `vector_index` on `reposense.codechunks` using [this JSON definition](docs/atlas-vector-search-index.json). If the connection string names a different database, use that database. Wait for the index to become ready.
3. Optionally register a GitHub App, enable Device Flow, disable webhooks and grant read-only Contents and Metadata. Set `GITHUB_CLIENT_ID` and `GITHUB_APP_SLUG`. Install the app on selected repositories. Keep any generated private key outside the project.
4. Run `npm run dev` and open [localhost:5173](http://localhost:5173). Vite forwards API calls to Express on port 4000. [Readiness](http://localhost:4000/api/readyz) returns 200 when MongoDB is connected.



## Testing

| Command | Coverage |
| --- | --- |
| `npm test` | 195 Vitest and Supertest tests across 11 files. Includes archive validation, retrieval filters, GitHub session isolation, revoked access and citation numbering. External services are mocked. |
| `npm run typecheck` | TypeScript checks for both workspaces |
| `npm run build` | Server compilation and Vite production bundle |
| `npm audit --omit=dev` | Production dependency advisories |
| `npm run test:demo` | Opt-in [Playwright workflow](e2e/demo.spec.mjs) with real GitHub, MongoDB and model calls |

[CI](.github/workflows/ci.yml) runs the offline checks on Node.js 22 and 24. The live test runs separately because it consumes provider quota and writes a temporary index. To run it locally, start the app, then open a second terminal.

```powershell
npx playwright install chromium
$env:DEMO_URL = 'http://localhost:5173'
npm run test:demo
```

**Verified on 21 December 2026.** The live guest workflow passed through the CRM tunnel and on a local single-service build. The test checked a 202 ingestion response, a 404 from a second isolated browser, a cited answer, deletion and a final 404. The local run indexed eight files in nine chunks. The screenshots above come from that local run. GitHub sign-in and revocation have automated tests with simulated GitHub responses. A complete private-repository walkthrough remains a manual check.

## Limits and data handling

- Indexing is an in-process job. A restart marks interrupted jobs failed. Retry them manually. Archives are limited to 25 MiB compressed and 50 MiB expanded with up to 2,000 files and 1 MiB per file. [Supported file types](server/src/services/github.ts) are intentionally limited.
- A GitHub link opens the current default branch. If the code changed after indexing, line numbers can drift. Reindex before relying on a citation. Generated answers can be wrong.
- Redaction is best effort. Code goes to Atlas and the configured AI provider. Index only repositories you have permission to share with both. The audit log retains a redacted excerpt of up to 200 characters per question.
- A guest cookie lasts seven days. GitHub tokens stay in server memory for at most eight hours. Restarting clears signed-in sessions. Signing out, switching workspaces or revoking access does not delete saved indexes. Remove unwanted indexes before leaving a guest workspace. Stored data has no automatic expiry.
- Guest use consumes the operator's AI quota. The default per-IP limits are five indexing attempts per hour and 30 questions per minute.

[API routes](server/src/routes) · [Database models](server/src/models) · [Client components](client/src/components) · [Historical debugging notes](docs/02-ERRORS-AND-FIXES.md)
