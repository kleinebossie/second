/**
 * Dedicated Web Worker entrypoint for multi-threaded Stockfish 11 WASM (stockfish.wasm).
 * Runs inside an isolated worker so main UI thread is never touched and worker.terminate()
 * cleanly tears down the Emscripten pthread pool.
 */
importScripts('stockfish.js');

var sfInstance = null;
var pendingCommands = [];

self.onmessage = function (e) {
  var cmd = e.data;
  if (sfInstance) {
    sfInstance.postMessage(cmd);
  } else {
    pendingCommands.push(cmd);
  }
};

Stockfish({
  mainScriptUrlOrBlob: new URL('stockfish.js', self.location.href).href,
  locateFile: function (file) {
    return new URL(file, self.location.href).href;
  },
})
  .then(function (sf) {
    sfInstance = sf;
    sf.addMessageListener(function (line) {
      self.postMessage(line);
    });
    for (var i = 0; i < pendingCommands.length; i++) {
      sf.postMessage(pendingCommands[i]);
    }
    pendingCommands.length = 0;
  })
  .catch(function (err) {
    setTimeout(function () {
      throw err;
    }, 0);
  });
