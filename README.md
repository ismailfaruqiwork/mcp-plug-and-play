# Plug-and-Play Database MCP Server, Config Portal & Chatbot

A Docker-ready full-stack application that exposes a strictly read-only SQL database over **MCP Streamable HTTP**, paired with an authenticated **Admin Configuration Portal** (AES-256-GCM encrypted credentials at rest) and a **Browser Chatbot** grounded in live MCP tool execution.

---

## Services & Endpoints

| Service | Default URL | Purpose |
|---|---|---|
| **Config Portal** (`config-portal`) | `http://localhost:3000` | Admin login, DB/MCP config UI, live `SELECT 1` tester, Connect MCP snippets & Live Tool Runner |
| **MCP Server** (`mcp-server`) | `http://localhost:3001/mcp` | Streamable HTTP MCP endpoint (`/health` for status) exposing `list_tables`, `describe_table`, `run_readonly_query` |
| **Browser Chatbot** (`chatbot-app`) | `http://localhost:3002` | Natural-language SQL chat UI connected to `mcp-server` and any OpenAI-compatible LLM |

---

## Project Structure

```text
mcp-plug-and-play/
├── .env.example                 # Environment variable template (never commit or bake .env into images)
├── .dockerignore
├── .gitignore
├── docker-compose.yml           # Orchestrates mcp-server, config-portal, chatbot-app
├── package.json                 # npm workspaces & build/test scripts
├── tsconfig.base.json           # Shared TypeScript configuration
├── shared/                      # @mcp-plug/shared: config store, AES-256-GCM crypto, SQL guard, DB adapters
│   └── src/
│       ├── types.ts
│       ├── crypto.ts
│       ├── config-store.ts
│       ├── sql-guard.ts
│       └── adapters/            # Plug-and-play SQL adapters (postgres, mysql, registry)
├── mcp-server/                  # @mcp-plug/mcp-server: Streamable HTTP MCP server (:3001/mcp)
│   ├── Dockerfile
│   └── src/
├── config-portal/               # @mcp-plug/config-portal: Auth, DB config UI, Connect MCP & Tool Runner (:3000)
│   ├── Dockerfile
│   ├── public/
│   └── src/
├── chatbot-app/                 # @mcp-plug/chatbot-app: MCP client + OpenAI-compatible LLM chat (:3002)
│   ├── Dockerfile
│   ├── public/
│   └── src/
├── db-init/                     # Reference SQL scripts for creating read-only DB users
│   ├── postgres-readonly.sql
│   └── mysql-readonly.sql
└── tests/                       # Unit & Streamable HTTP end-to-end tests
```

---

## Security & Read-Only Database Setup

1. **Create a dedicated read-only database user** with `SELECT` privileges only:
   - **PostgreSQL**: see [db-init/postgres-readonly.sql](db-init/postgres-readonly.sql) (also sets `default_transaction_read_only = on`). Note: if your database name contains uppercase letters (e.g. `"ITM_NEXUS_TMNXERA"`), wrap it in double quotes in `GRANT CONNECT ON DATABASE "..."`.
   - **MySQL / MariaDB**: see [db-init/mysql-readonly.sql](db-init/mysql-readonly.sql) (`GRANT SELECT ON app_db.*`).
2. **Defense-in-depth read-only enforcement**:
   - Every SQL query is validated by [shared/src/sql-guard.ts](shared/src/sql-guard.ts) (allows only a single `SELECT`, `WITH`, or `EXPLAIN` statement; blocks multiple statements, dollar-quoted blocks, `FOR UPDATE`/`FOR SHARE`, and mutating/DDL/administrative keywords).
   - Queries run inside database-level `READ ONLY` transactions (`BEGIN READ ONLY` / `START TRANSACTION READ ONLY`) with query timeouts and automatic row capping (`MCP_MAX_ROWS`, default `100`).
3. **Secrets & Session Security**:
   - `DB_PASSWORD` is encrypted at rest in `/app/data/config.json` using **AES-256-GCM** (`CONFIG_ENCRYPTION_KEY`).
   - `GET /api/config` never returns raw passwords (returns `passwordMask: "********"` and preserves the stored password when left blank on update).
   - Admin login uses `bcrypt` password verification and `HttpOnly`, `SameSite=Lax` HMAC-SHA256 signed session cookies.

---

## Quick Start with Docker Compose

### 1. Configure `.env`

```bash
cp .env.example .env
```

Edit `.env` and configure:
- **Portal Auth & Secrets**:
  - `ADMIN_USERNAME` and `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_HASH`)
  - `SESSION_SECRET` (e.g. `openssl rand -hex 32`)
  - `CONFIG_ENCRYPTION_KEY` (e.g. `openssl rand -hex 32`)
- **LLM Provider** (uncomment one block and ensure there are no duplicate `LLM_*` keys lower in `.env`, as later lines overwrite earlier ones):
  - **OpenAI**: `LLM_BASE_URL=https://api.openai.com/v1`, `LLM_API_KEY=sk-...`, `LLM_MODEL=gpt-4o-mini`
  - **OpenRouter**: `LLM_BASE_URL=https://openrouter.ai/api/v1`, `LLM_API_KEY=sk-or-v1-...`, `LLM_MODEL=openai/gpt-4o-mini` *(choose a model that supports tool calling)*
  - **Local Ollama**: `LLM_BASE_URL=http://host.docker.internal:11434/v1`, `LLM_API_KEY=ollama`, `LLM_MODEL=llama3.1`

### 2. Start the Stack

> **Windows users**: Ensure **Docker Desktop** is running (`docker info` succeeds) before running Compose.

```bash
docker compose up -d --build
docker compose ps
```

If you edit `.env` later, recreate the affected service (for example):

```bash
docker compose up -d chatbot-app
```

---

## Connecting Your Database in the Config Portal

1. Open `http://localhost:3000` and sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `.env`.
2. On the **Database & MCP Configuration** tab, choose your **Database Type** (`postgres` or `mysql`; default port auto-updates between `5432` and `3306` unless manually edited).
3. Set **Host** and **Port** according to where your database runs:
   - **Database on your local machine (Docker Desktop host)**:
     - Set **Host** = `host.docker.internal` (do not use `localhost`, which points inside the container).
     - For local PostgreSQL, ensure `listen_addresses = '*'` in `postgresql.conf` and allow Docker's subnet in `pg_hba.conf`.
   - **Remote VM database accessed over SSH (e.g., DBeaver SSH tunnel)**:
     - Open a port-forwarding SSH tunnel on your host machine and keep it open:
       ```bash
       ssh -N -L 0.0.0.0:15432:localhost:5432 <ssh-user>@<vm-ip>
       ```
     - On Windows, if Docker times out reaching port `15432`, allow inbound TCP `15432` in Windows Defender Firewall:
       ```powershell
       New-NetFirewallRule -DisplayName "Allow Docker to SSH Postgres Tunnel" -Direction Inbound -Protocol TCP -LocalPort 15432 -Action Allow
       ```
     - In the Config Portal, set **Host** = `host.docker.internal` and **Port** = `15432`.
   - **Database in another Docker container or directly reachable VM**:
     - Set **Host** to the container service name (on `mcp_net`) or the remote IP/hostname with **SSL Mode** = `require`.
4. Click **Test Connection (SELECT 1)** and confirm the green success banner.
5. Click **Save Configuration** so the encrypted credentials are persisted to `/app/data/config.json` and picked up dynamically by `mcp-server`.

---

## Verify MCP & Chatbot End-to-End

1. **Connect MCP Tab (`http://localhost:3000`)**:
   - Confirm **Server Status** shows `Online (3 tools)` along with your active `DB_TYPE` and target `host:port / database`.
   - Use **Live MCP Tool Runner** to run `list_tables`, `describe_table`, and a sample `SELECT` query over Streamable HTTP.
2. **Browser Chatbot (`http://localhost:3002`)**:
   - Confirm the header shows `MCP: Connected (3 tools)` and your active `Model`.
   - Ask a question such as `"What tables exist in the database?"`.
   - Expand **Executed MCP tool call(s)** under the reply to inspect the exact MCP calls and SQL executed.

---

## Running Locally Without Docker (Node.js 22+)

1. Copy `.env.example` to `.env` and set local overrides:
   - `CONFIG_STORE_PATH=./data/config.json`
   - `MCP_SERVER_INTERNAL_URL=http://localhost:3001/mcp`
2. Install, build, and run tests:
   ```bash
   npm install
   npm run build
   npm test
   ```
3. Start each service in its own terminal:
   ```bash
   node --env-file=.env mcp-server/dist/index.js
   node --env-file=.env config-portal/dist/index.js
   node --env-file=.env chatbot-app/dist/index.js
   ```

---

## Extending with Additional SQL Engines

1. Implement `DatabaseAdapter` (`shared/src/adapters/base.ts`) in `shared/src/adapters/<engine>.ts`.
2. Register the factory in `shared/src/adapters/registry.ts` via `registerDatabaseAdapter(...)`.
3. Add the engine name to `DbTypeSchema` and `DEFAULT_PORTS` in `shared/src/types.ts`.
