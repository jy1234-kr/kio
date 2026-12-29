# Kiomet

Multiplayer real-time strategy game migrated from Rust/WebAssembly to React, TypeScript, Vite, Express, and WebSockets.

## Run

```bash
npm install
npm run dev
```

The server listens on `http://0.0.0.0:3000` with an authoritative real-time WebSocket game loop at `/ws`.

## Gameplay

- Drag from your towers to send units and capture neighboring towers (supports multi-hop paths).
- Click a tower to inspect unit counts, upgrade (using Shields and meeting tower prerequisites), clear supply lines, or request/break alliances with other players.
- Select one of your towers and drag from it again to create an automatic supply line. Hold **R** to view all supply lines, or **Shift + R** to clear them.
- Press **K** to center the camera on your King. Losing your King ends the game.
- Use the **Towers**, **Units**, and **Help** dialogs to browse all 27 towers (with original paintings), 10 units, and game mechanics.

## License

AGPL-3.0-or-later (original game by Softbear, Inc.).
