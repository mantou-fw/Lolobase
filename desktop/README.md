# Lolobase Desktop (MyGo)

Native, pure-Go (zero-CGO) desktop wrapper for **Lolobase** powered by [MyGo](https://mygo.run/zh/docs) (`github.com/egoist/mygo`), rendering inside each OS's built-in WebView (`WebView2` on Windows, `WKWebView` on macOS, `WebKitGTK` on Linux).

## Features

- **Dual Mode (Local Standalone + Remote Server)**:
  - **Local mode (default)**: Automatically allocates a free `127.0.0.1` port, launches Lolobase's embedded SurrealKV + SvelteKit server silently in the background (no console window popup on Windows), persists data in your OS app-data folder (`%AppData%\Lolobase\data` / `~/Library/Application Support/Lolobase/data`), and gracefully shuts down the Node server when you quit.
  - **Remote mode**: Point directly to your self-hosted Proxmox or LAN Lolobase server (e.g. `http://192.168.0.145:3000`).
- **Native Desktop Integration**:
  - Single-instance lock (launching again focuses your existing window)
  - Persistent window size & position (`StateKey: "main"`)
  - Native menu bar with quick shortcuts: Home (`Ctrl+1`), Notes (`Ctrl+2`), Kanban (`Ctrl+3`), Graph (`Ctrl+4`), Today's Daily Note (`Ctrl+Shift+D`), Search (`Ctrl+Shift+F`), Open in System Browser, Edit `desktop.json`, Open Local Data Folder
  - External links (`target="_blank"` outside Lolobase origin) open automatically in your default browser

## Configuration (`desktop.json`)

On first launch, Lolobase Desktop creates a config file in your OS config folder:
- Windows: `%AppData%\Lolobase\desktop.json`
- macOS: `~/Library/Application Support/Lolobase/desktop.json`
- Linux: `~/.config/Lolobase/desktop.json`

Example for **Remote (Proxmox) mode**:

```json
{
  "mode": "remote",
  "remoteUrl": "http://192.168.0.145:3000",
  "localPort": 0,
  "nodeBinary": "node"
}
```

You can also override config via CLI flags or environment variables (precedence: CLI > Env > `desktop.json`):

```bash
# Connect directly to your Proxmox server
./desktop/dist/windows-amd64/Lolobase.exe --url http://192.168.0.145:3000

# Or via environment variable
LOLOBASE_URL=http://192.168.0.145:3000 ./desktop/dist/windows-amd64/Lolobase.exe

# Force local standalone mode on a fixed port
./desktop/dist/windows-amd64/Lolobase.exe --mode local --port 3456
```

## Build & Package Commands

From the repository root:

```bash
# Run Go unit tests for desktop config & server manager
pnpm desktop:test

# Build SvelteKit + package standalone Windows .exe (desktop/dist/windows-amd64/Lolobase.exe)
pnpm desktop:build

# Build SvelteKit + Windows .exe + NSIS setup installer
pnpm desktop:installer

# Cross-compile from any OS (zero CGO)
cd desktop
go run github.com/egoist/mygo/cmd/mygo@v0.11.1 build -platform darwin/universal,linux/amd64,windows/amd64 -skip-installer
```
