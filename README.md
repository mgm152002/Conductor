<div align="center">

<img width="128" height="128" alt="Conductor" src="assets/brand/icon.svg" />

# Conductor

*One control plane for every AI coding agent, local and cloud.*

[![Quality](https://github.com/mgm152002/Conductor/actions/workflows/quality.yml/badge.svg)](https://github.com/mgm152002/Conductor/actions/workflows/quality.yml)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-3c873a?style=flat-square)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-macOS%20%2B%20Linux%20Cloud-lightgrey?style=flat-square)](#requirements)
[![Version](https://img.shields.io/badge/version-0.15.0-blue?style=flat-square)](package.json)

[Website](https://mgm152002.github.io/Conductor/) • [Platform](#platform-highlights) • [Hybrid Cloud](#per-thread-cloud-delegation--remote-hosts) • [Sandboxes & Flows](#sandbox-agents--flows) • [Getting Started](#getting-started) • [Architecture](#architecture) • [Security](#security-model)

</div>

<p align="center">
  <img src="site/screenshots/work.webp" alt="Work thread showing keyboard navigation changes, passing tests, and Git controls." width="100%" />
  <br><em>Conductor in light mode. The screenshots use sample projects and data.</em>
</p>

**Conductor** is an open-source, local-first macOS desktop application with one-click Cloud delegation that orchestrates **Codex CLI**, **Claude Code**, **OpenCode**, **Antigravity CLI**, and **Kiro CLI** from a single interface. Run parallel engineering waves on your Mac, delegate individual threads, browser sandboxes, or scheduled flows to your own Linux/macOS Cloud VMs with shared Mem0 + Qdrant memory, and review every diff before it lands.

> [!NOTE]
> Conductor runs directly on your Mac and your own Cloud VMs using your existing CLI subscriptions — no third-party proxy sits in front of your source code or API keys.

---

## Platform Highlights

| Capability | What Conductor does |
| --- | --- |
| **5 Native CLIs** | Orchestrates Codex, Claude Code, OpenCode, Antigravity, and Kiro with parallel Plan-mode waves and automatic quota failover. |
| **Per-Thread Cloud Delegation** | Stay in your Mac app while Thread A runs on a Cloud VM and Thread B runs locally in the same repository — syncing files, Docker volumes, and artifacts automatically. |
| **Sandboxed Browser Agents** | Isolated Docker containers with Chromium, terminal, persistent workspaces, saved logins, live **Watch** via noVNC, and a **Cloud sandboxes** fleet bar with RAM & Stop controls. |
| **Shared Memory (Mem0 + Qdrant)** | Auto-deployed on Cloud VMs with an authenticated `/api/mem0/*` proxy and 1-click **Link Shared Memory** across Local, Cloud, Spaces, Projects, and Agents. |
| **Scheduled Flows & Reply Steps** | Visual multi-agent DAG pipelines with cron schedules, per-step CLI/model/effort controls, and human-in-the-loop pause points over AgentMail or Slack. |
| **Unified MCP & Telemetry** | Install an MCP server once to sync across all local CLIs and Cloud hosts; track token spend and live quota windows per provider. |

---

## Product Tour

### Multi-Agent Work & Per-Thread Cloud Delegation

Describe a task once. Conductor breaks it into dependency-aware waves, assigns each step to the right CLI and model inside an isolated Git worktree, and hands off automatically if a provider hits rate limits. Toggle any thread between **Local** and **Cloud** without switching out of your desktop UI — project files sync over SSH and updated diffs pull back automatically on completion.

### Mini Apps

Ask an agent to build a local dashboard or tracker. Switch between Preview, Code, and Data to see how changes affect the app.

<p align="center">
  <img src="site/screenshots/mini-apps.webp" alt="Product analytics dashboard showing visitor trends, revenue, acquisition channels, and recent orders." width="100%" />
</p>

### Sandboxed Browser Agents & Cloud Fleet Control

Give specialized agents their own [AIO Sandbox](https://github.com/agent-infra/sandbox) container with Chromium, shell, and persistent volumes. Monitor running containers and Docker memory across both your Mac and every Cloud host in the sidebar, with one-click **Watch** (live noVNC browser), **Clear logins**, and **Stop** controls. PDFs, resumes, and other generated files mirror directly into local storage so you can preview and download them immediately.

### Scheduled Flows with Human-in-the-Loop Replies

<p align="center">
  <img src="site/screenshots/flows.webp" alt="Launch checklist flow showing a web researcher and a QA tester completing connected steps." width="100%" />
</p>

Chain sandboxed agents into visual flows that run on demand or on a schedule. Insert a **Wait for reply** step to email or Slack you a summary and resume automatically when you answer — or delegate the entire flow to a headless Cloud VM so it runs 24/7 while your laptop sleeps.

### Pipelines

Define dependencies between steps, require approval before a release, and revisit saved versions or previous runs.

<p align="center">
  <img src="site/screenshots/pipelines.webp" alt="Release review pipeline with three steps, an approval gate, and two saved versions." width="100%" />
</p>

### Shared MCP Servers

Open **Connections → MCP servers** to see which agent CLIs have each server installed. Sync selected tools manually or enable automatic sync.

<p align="center">
  <img src="site/screenshots/mcp.webp" alt="GitHub and Atlassian MCP server installation status across five agent CLIs." width="100%" />
</p>

### One-Click SSH Cloud Hosts & Remote CLI Auth

Open **Settings → Connections → Remote hosts**, enter any Linux or macOS SSH target, and click **Deploy**. Conductor provisions Docker, `bubblewrap` + unprivileged user namespaces, Node 22, Mem0 + Qdrant, ngrok, and your selected agent CLIs automatically. Sign into remote CLIs directly from your local browser via automatic SSH localhost callback forwarding, then click **Link Shared Memory** or **Sync local MCPs** in one click.

---

## Requirements

- **macOS (Apple Silicon)** for the desktop app (prebuilt DMG available in [Releases](https://github.com/mgm152002/Conductor/releases/latest))
- **[Node.js](https://nodejs.org) 22+** and `npm`
- At least one supported agent CLI installed and signed in (`codex`, `claude`, `opencode`, `agy`, or `kiro`)
- **[Docker Desktop](https://www.docker.com/products/docker-desktop/)** for local sandbox agents and local Mem0 (or deploy a Cloud VM via One-Click SSH Setup)
- Optional: **[ngrok](https://ngrok.com)** for remote Cloud hosts & Phone control, and **[AgentMail](https://agentmail.to)** for email reply steps

---

## Getting Started

### Desktop App (macOS)

```sh
git clone https://github.com/mgm152002/Conductor.git
cd Conductor
npm ci
npm run dev
```

Or download the latest macOS DMG from [GitHub Releases](https://github.com/mgm152002/Conductor/releases/latest). Because the DMG is unsigned, clear the quarantine attribute on first launch:

```sh
xattr -cr /Applications/Conductor.app
```

### Updating desktop and Cloud

Open **Settings → Updates** to check the current device. To update a Cloud host, connect to it through Remote Conductor first. Finish active work before installing. The selected app or server restarts, and you may need to reconnect to Cloud.

The first installation with lightweight updates requires a full DMG and a fresh deployment of the headless host. Subsequent compatible releases use signed, cumulative packages. You can skip versions. A failed startup leaves the previous working version selected for the next launch. Updates do not roll back user data.

The Quality workflow compares each version tag with the latest full installer. It builds changed components and signs separate desktop and Cloud packages using the GitHub Actions secret `CONDUCTOR_UPDATE_KEY`. The corresponding Ed25519 public key ships with the launcher. Dependency, packaging, launcher and database changes trigger a full build. Install that DMG and re-provision Cloud hosts, or redeploy the matching headless build from source. The latest full installer remains the default GitHub download.

### Headless Remote Host (Linux & macOS)

Run the pure-Node Conductor backend on any remote VM without Electron or a display:

```sh
npm ci
npm run build
NGROK_AUTHTOKEN=<your-ngrok-token> CONDUCTOR_ACCESS_TOKEN=<secret> npm run start:headless
```

Useful flags (`npm run headless -- --help`):
- `--ngrok-domain <domain>` / `NGROK_DOMAIN` — bind a reserved static ngrok domain
- `--token <secret>` / `CONDUCTOR_ACCESS_TOKEN` — static access token for unattended restarts
- `--data-dir <path>` / `CONDUCTOR_DATA_DIR` — state directory (defaults to `~/.conductor`; uses an AES-256-GCM `0600` file vault on Linux automatically)
- `--no-ngrok --port 4789 --host 0.0.0.0` — expose behind your own reverse proxy, Tailscale, or SSH tunnel

### Optional: Local Shared Memory (Mem0 + Qdrant)

```sh
npm run mem0:configure
npm run mem0:up
npm run mem0:status   # npm run mem0:stop to stop it
```

See [docs/mem0.md](docs/mem0.md) for storage layout, credentials, and recovery.

---

## Sandbox Agents & Flows

Each sandbox agent runs in an isolated container bound to `127.0.0.1` with a random per-container key and three persistent Docker volumes that survive container restarts and travel with delegated agents:

| Volume | Contents | Visibility |
| --- | --- | --- |
| **Workspace** | The agent's own files and artifacts | That agent only |
| **Shared** | Common folder and shared markdown notebook with file locks | Every agent |
| **Browser profile** | Cookies and saved logins | That sandbox only |

---

## Architecture

```mermaid
flowchart LR
  UI[Local Mac App UI] --> IPC[Validated Electron IPC]
  IPC --> CORE[Orchestration Core & SQLite]
  CORE --> LOCAL[Local CLIs, Git Worktrees & Docker Sandboxes]
  CORE -. per-thread delegation .-> CLOUD[Headless Cloud VM — Pure Node 22]
  CLOUD --> RCLIS[Remote CLIs & Synced MCPs]
  CLOUD --> RSBX[Cloud Docker Sandboxes + /api/watch noVNC]
  CLOUD --> MEM0[Shared Mem0 + Qdrant /api/mem0]
  CORE -. linked .-> MEM0
  PHONE[Phone & Web Remote UI] --> CORE
```

- **Local control plane**: Electron's main process owns SQLite state, approval gates, Git worktrees, and CLI routing; the sandboxed renderer communicates through a strict preload bridge.
- **Per-thread Cloud transport**: Delegated Work threads, Chats, Sandbox Agents, Flows, and Workflows stream steps, replies, and artifact blobs back into the Local UI over HTTPS/SSE/WSS while syncing project files and Docker volumes over SSH.

More details in [docs/architecture.md](docs/architecture.md).

---

## Security Model

- **Local-first data**: Tasks, threads, artifacts, and settings stay in SQLite on your Mac or your own Cloud VM.
- **Encrypted secrets**: Stored in macOS Keychain on desktop and an AES-256-GCM encrypted `0600` file vault on headless Linux hosts. Agents reference secrets by name for browser form-fill without seeing raw values.
- **Explicit approval gates**: Choose read-only, assisted, or trusted profiles with per-tool approval for shell commands, file writes, and external actions.
- **Sandboxed isolation**: Work threads run in isolated Git worktrees; browser and shell agents run inside Docker containers.

---

## Development

```sh
npm run lint        # ESLint (zero warnings)
npm run typecheck   # TypeScript (main, preload, renderer)
npm test            # Vitest suite
npm run build       # Production build (main, headless, preload, renderer)
```

```text
src/main/       Electron & headless pure-Node main process: orchestration, adapters, remote Cloud, sandboxes, flows, storage
src/preload/    Sandboxed renderer IPC bridge
src/renderer/   React desktop interface
src/shared/     Shared schemas, contracts, and domain types
services/mem0/  Self-hosted Mem0 + Qdrant vector memory service
site/           GitHub Pages product website & screenshots
test/           Unit, integration, and UI tests
```
