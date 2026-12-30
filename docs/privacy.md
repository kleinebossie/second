# Privacy Policy (Second)

**Last updated:** December 26, 2026

## 1. No Data Collection

Second has no server, telemetry, analytics, or user accounts. The developer receives no data from the extension. Second is an independent open-source project and is not affiliated with Lichess or Chess.com.

## 2. Local Processing

Stockfish and the language model run on your device, in WebAssembly or WebGPU inside your browser. To explain a move, Second reads the position, the moves, and the address of the open Lichess or Chess.com page. Your games and explanations are never sent to an AI server.

## 3. Network Requests

Second makes four types of network requests:

1. **Model download (`huggingface.co`, `hf.co`):** After you click Download, Second fetches the model (about 510 MB for `0.8B`, about 1.2 GB for `2B`) and stores it in your browser.
2. **Lichess game check (`lichess.org/game/export/...`):** When you open a Lichess game, Second asks Lichess if the game has ended. For finished games it also reads the moves, player names, and opening. The request normally comes from the Lichess page. If that page does not answer, the side panel sends it. In both cases your browser can include your Lichess cookies. Second does not read those cookies.
3. **Chess.com game check (`www.chess.com/callback/live/game/...`, `www.chess.com/callback/daily/game/...`):** When you open a Chess.com game, Second asks Chess.com if the game has ended using the same address the Chess.com board itself loads. This request is always sent from the open Chess.com page, never from the side panel. Your browser can include your Chess.com cookies, as with any request on that site. Second does not read those cookies. From finished games it reads the moves, player names, and the result.
4. **Lichess Cloud Eval (`lichess.org/api/cloud-eval`):** Sends the board position to Lichess to look up an evaluation, including when the board is on Chess.com. It sends the position only, with no player names and no game link. This is on by default. If you turn it off in Settings, Second uses only local Stockfish.

## 4. Site Permissions

- **Chrome and Edge:** Access to `lichess.org` is requested at install, while access to `www.chess.com` is optional so Lichess works without it. On a Chess.com page, the panel shows a **Use Second on Chess.com** button; the browser asks once, and you can take that access back anytime in your browser's extension settings.
- **Firefox:** Access to both `lichess.org` and `www.chess.com` is part of the add-on and is listed at install. You can withdraw access for either site in Firefox's add-on settings.

## 5. Local Storage

Second stores this data in your browser:

- Your settings.
- Your ratings, with the position, move, and explanation. You can export them in Settings, and from version 1.2 also delete them there.
- Up to 120 recent explanations, so you can open them again without waiting.
- The downloaded model. You can delete it in Settings.
- The results of up to 30 game reviews, if your version has **Review game**, with the moves of those games. A review uses only Stockfish on your device.
- Up to 200 mistakes that you did not solve on the first try in **Practice** (with the name of your opponent, if your version has it), so that they can come back a few days later. When you practice a mistake again, or when you practice on a page where you cannot move the pieces, Second opens the `lichess.org` analysis board with that position in the page address. Lichess receives the position, even when the game was on Chess.com. It gets no player names and no game link.

You can delete the reviews and these mistakes in Settings.

If you remove the extension, your browser deletes all of this data.

## 6. Reports You Choose to Send

If you click a report button, Second opens a GitHub page in a new tab. For a bad explanation, the page address contains the position, move, model, and explanation text. GitHub receives that address when the page opens. The issue becomes public only if you submit it.

## 7. Fair Play

Second works only on analysis boards, Lichess studies, and finished games confirmed by Lichess or Chess.com (including Chess.com game review pages), and only for standard chess and Chess960. On Chess.com, it requires both a finished flag and a real result, and it stays locked if the board on the page is still being played regardless of the server response. It stays off during live games, unfinished daily or correspondence games, puzzles, events and broadcasts, and any page or game it cannot verify.

From version 1.2, while the panel is open on a board, every few seconds and before each explanation, Second also looks in your other open Lichess and Chess.com tabs to see if you are playing a game there. If you are, it locks. This check stays inside your browser. Second cannot see Chess.com tabs until you allow it on Chess.com, and it cannot see games in other browsers, on your phone, in an app, or a daily or correspondence game that is not open in a tab, so do not use it while you play there. Games you only watch and games against Chess.com bots in another tab do not lock it.

Versions before 1.2 check only the tab next to the panel. If you use one of those, do not use Second while you have a live game open in another tab or window.

From version 1.2, two minutes after a page locks, Second removes the model from memory. The file stays in your browser, so it does not have to be downloaded again.
