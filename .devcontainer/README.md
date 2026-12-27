# Dev container

Open the repository in VS Code / Codespaces with **Dev Containers: Reopen in Container** or use
GitHub Codespaces. The container is Node 22 (Debian bookworm) with pnpm, GitHub CLI and Docker-in-
Docker, and runs `pnpm install --frozen-lockfile` on creation.

```bash
pnpm verify:quick   # typecheck + lint + format + unit + scripts + licence scan
pnpm quickstart     # brings the local stack up (requires Docker-in-Docker)
```

## Limits (state them honestly)

- **Docker-in-Docker needs a privileged container.** It works on Docker Desktop/WSL2 and standard
  GitHub Codespaces; some restricted remote hosts forbid privileged containers, in which case the
  Compose stack, Testcontainers integration tests and `pnpm verify:full` cannot run inside the
  devcontainer. Run those on the host or choose a host that allows Docker.
- **No Android emulator / physical phone.** The provider app flows (`.github` map, emulator,
  `device:*`) need a host with Android Studio, a Google APIs x86_64 AVD, JDK 17 and adb; they are
  outside the devcontainer scope. The provider app's unit tests still run inside.
- **Maps are not included.** `data/maps/*` is git-ignored. Run `pnpm maps:download`,
  `pnpm maps:osrm`, `pnpm maps:tiles`, `pnpm maps:glyphs` inside the container (needs ~2 GB+ disk
  and outbound network to Geofabrik/Planetiler inputs) before routing, map e2e or `verify:full`.
- **Ports are 127.0.0.1 inside the container** because the stack is development-only. Forwarded
  ports are declared in `devcontainer.json`; do not expose the development stack publicly.
