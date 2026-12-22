# Demo video and store image tools

These scripts film the real extension build in Google Chrome. The panel, engine, arrows and explanations are live. No model text is written by hand.

The board is a local page, not Lichess. It uses [chessground](https://github.com/lichess-org/chessground), the open-source board from Lichess, and has the same page structure that `content.ts` reads. Every request to `lichess.org` is answered on your computer.

## Setup

```bash
cd extension && npm run build && cd ../media/tools && npm install
node prep.mjs ../../extension/dist /tmp/second-build
```

`prep.mjs` pins a test-only extension ID, so all builds share one cached model.

The scripts use the installed Google Chrome. Set `CHROME_PATH` to use another one.

## Check the build

```bash
EXT=/tmp/second-build node check.mjs
```

This loads the built extension in Chrome and checks the fair-play lock and the engine result. It needs no model and takes about 20 seconds.

## Run

Use an empty profile directory once to download the model, then copy that profile for each take. An old profile holds cached explanations, so the text would appear at once instead of streaming.

```bash
export EXT=/tmp/second-build
node download.mjs ~/.cache/second-profile
cp -r ~/.cache/second-profile /tmp/take && node record.mjs /tmp/take /tmp/frames ../
cp -r ~/.cache/second-profile /tmp/shots && node screenshots.mjs /tmp/shots ../../extension/store/assets
```

Run on an idle computer. Before you publish a take, read each explanation and check that the chess is correct.
