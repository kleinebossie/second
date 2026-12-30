/** Starts the chess.com bridge in the page's own JavaScript world. */

import { initChesscomBridge } from '../chesscomBridge.js';

if (window.location.origin === 'https://www.chess.com') initChesscomBridge(window);
