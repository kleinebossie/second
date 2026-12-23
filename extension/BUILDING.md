# Build the Firefox add-on from source

For add-on reviewers, and for anyone who wants to check the published file.

- **System:** Linux, macOS or Windows.
- **Tools:** Node.js 24 with npm 11. On Linux and macOS, the last step also uses the `zip` command (`sudo apt install zip`; macOS has it). Without it, `npm run build:firefox` still builds the folder.
- **Folders:** `extension/` is the add-on. `core/ts/` holds the chess facts that it shares with the other parts of the project.

Run these commands in the folder that contains `extension/` and `core/`:

```bash
(cd core/ts && npm ci)
(cd extension && npm ci && npm run package:firefox)
```

The add-on is in `extension/dist-firefox/`, and the zip in `extension/release/`.

Vite bundles and minifies the TypeScript code. `extension/firefox.js` holds everything that differs from the Chrome and Edge build.

The compiled files in `extension/public/` are exact copies from the npm packages in `extension/package-lock.json`:

| File in `extension/public/` | Same file in `extension/node_modules/` |
| :--- | :--- |
| `wasm/wllama.wasm` | `@wllama/wllama/esm/wasm/wllama.wasm` |
| `engine/stockfish.wasm`, `engine/stockfish.wasm.js` | `stockfish.js/` |
| `engine/mt/stockfish.wasm`, `engine/mt/stockfish.js` | `stockfish.wasm/` |

`engine/mt/stockfish.worker.js`, `engine/mt/worker-entry.js` and `opfs-header-patch-worker.js` are small readable workers. They start the packaged files without `eval` or `blob:` addresses.
