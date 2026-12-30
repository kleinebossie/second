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

The compiled files in `extension/public/` are exact copies from npm packages:

| File in `extension/public/` | Where it comes from |
| :--- | :--- |
| `wasm/wllama.wasm` | `extension/node_modules/@wllama/wllama/esm/wasm/wllama.wasm` |
| `engine/stockfish-18-lite*` | `bin/` in the npm package `stockfish@18.0.8` |

The Stockfish package is not a dependency, because it unpacks to more than 200 MB. To compare the files:

```bash
npm pack stockfish@18.0.8 && tar -xzf stockfish-18.0.8.tgz
sha256sum package/bin/stockfish-18-lite* extension/public/engine/*
```

The add-on for Firefox contains only the single-threaded files. `opfs-header-patch-worker.js` is a small readable worker. It starts the packaged file without `eval` or `blob:` addresses.
