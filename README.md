# Minecraft Bedrock Server Dashboard

A web dashboard and optional UDP proxy for managing a Minecraft Bedrock Dedicated Server (BDS). The dashboard provides live server status, player information, console access, and `server.properties` management through a browser-based interface.

## Features

- Live server status, MOTD, latency, and player counts
- Player list and moderation actions through RCON
- Real-time console output over WebSocket
- Server command dispatch from the dashboard
- Read and update `server.properties` with validation
- Optional Bedrock UDP proxy with device telemetry extraction
- Docker deployment for the dashboard
- Unit, integration, E2E, and adversarial test suites

## Requirements

- Node.js 20 or newer
- npm
- Minecraft Bedrock Dedicated Server, if using live server features
- Docker Desktop, if using the container deployment

The default configuration expects BDS to be reachable at `host.docker.internal:19132` when the dashboard runs in Docker. The dashboard itself listens on port `3000`; the optional Bedrock proxy listens on UDP port `19134`.

## Quick Start

### Local development

```powershell
npm install
npm run dev
```

Open <http://localhost:3000>.

To create a production build and run it:

```powershell
npm run build
npm start
```

### Docker

Copy the example environment file and adjust values as needed:

```powershell
Copy-Item .env.example .env
docker compose up -d --build
```

Open <http://localhost:3000>. View container output with:

```powershell
docker logs -f mc-bedrock-dashboard
```

The provided Compose configuration is designed for Docker Desktop on Windows and mounts the host `C:` and `D:` drives at `/host/C` and `/host/D`. Review the volume mappings before deployment on another operating system.

## Configuration

Configuration is supplied through environment variables. Common settings include:

| Variable | Default | Description |
|---|---:|---|
| `PORT` | `3000` | Dashboard HTTP and WebSocket port |
| `PROPERTIES_PATH` | `./server.properties` | Path to the managed properties file |
| `ALLOWLIST_PATH` | `./allowlist.json` | Path to the allowlist file |
| `RCON_HOST` | `127.0.0.1` | BDS RCON host |
| `RCON_PORT` | `19132` | BDS RCON port |
| `RCON_PASSWORD` | `minecraft` | RCON password |
| `PROXY_ENABLED` | `false` | Enables the Bedrock UDP proxy |
| `PROXY_PORT` | `19134` | Proxy UDP listening port |
| `PROXY_DESTINATION_HOST` | `127.0.0.1` | Backend BDS host for proxy traffic |
| `PROXY_DESTINATION_PORT` | `19132` | Backend BDS UDP port |
| `PROXY_VERSION` | unset | Bedrock protocol version used by the proxy |
| `MOCK_MODE` | `false` | Uses mock services for development and tests |

Use `.env.example` as the starting point for local configuration. Do not commit `.env` or server runtime data.

## Ports

| Port | Protocol | Purpose |
|---:|---|---|
| `3000` | TCP | Dashboard HTTP API and frontend |
| `3000` | TCP | Console WebSocket at `/ws/console` |
| `19134` | UDP | Optional Bedrock proxy |
| `19132` | UDP/TCP | BDS gameplay and RCON, depending on server configuration |

## Testing

Run the standard test suite:

```powershell
npm test
```

Other available commands:

```powershell
npm run test:watch
npm run test:coverage
npm run test:e2e
npm run test:all
```

The E2E suites and live proxy scenarios may require a running mock server or BDS instance. See [TEST_INFRA.md](TEST_INFRA.md) and [TEST_READY.md](TEST_READY.md) for the test architecture and prerequisites.

## Project Structure

```text
src/backend/       Express server, API routes, services, RCON, and UDP proxy
src/frontend/      Dashboard HTML, TypeScript, and styles
tests/             Unit, integration, E2E, and adversarial tests
scripts/           Build, mock-server, and test utilities
Dockerfile         Multi-stage production container build
docker-compose.yml Docker Desktop deployment configuration
```

## API Overview

- `GET /api/status` - current BDS status and server information
- `GET /api/players` - active players and telemetry
- `GET /api/console/logs` - recent console output
- `POST /api/console/command` - execute a server command
- `GET /api/settings` - read server properties
- `PUT /api/settings` - update server properties
- `GET /ws/console` - live console and status WebSocket

## License

No license has been specified for this project yet.
