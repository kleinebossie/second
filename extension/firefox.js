/** What the Firefox build changes: the manifest, and how wllama starts its workers. */
import fs from 'fs';

/** Derives the Firefox manifest from the Chromium one, so there is only one to maintain. */
export function toFirefoxManifest(manifest) {
  const {
    minimum_chrome_version: _chromeVersion,
    side_panel: sidePanel,
    // Firefox does not know these keys, and its extension pages are never cross-origin isolated (Mozilla bug 1673477)
    cross_origin_opener_policy: _coop,
    cross_origin_embedder_policy: _coep,
    optional_host_permissions: optionalHosts = [],
    ...shared
  } = manifest;
  const { _execute_action: openPanel, 'explain-move': explainMove, ...commands } = manifest.commands;
  // Alt+Shift+S and Alt+Shift+E open Firefox menus on Linux, and other add-ons use Ctrl+Shift with a digit.
  // No Firefox shortcut uses J or Q with Alt+Shift, and no menu does in the languages of our store texts.
  const openSidebar = {
    ...openPanel,
    description: 'Open Second sidebar',
    suggested_key: { default: 'Alt+Shift+J' },
  };

  return {
    ...shared,
    // Mozilla allows 45 characters, the other stores 75
    name: '__MSG_extNameShort__',
    permissions: manifest.permissions.filter((permission) => permission !== 'sidePanel'),
    host_permissions: [...manifest.host_permissions, ...optionalHosts],
    background: { scripts: [manifest.background.service_worker], type: manifest.background.type },
    commands: {
      _execute_sidebar_action: openSidebar,
      'explain-move': { ...explainMove, suggested_key: { default: 'Alt+Shift+Q' } },
      ...commands,
    },
    sidebar_action: {
      default_panel: sidePanel.default_path,
      default_title: 'Second',
      default_icon: manifest.action.default_icon,
      open_at_install: false,
    },
    browser_specific_settings: {
      gecko: {
        id: 'second@kleinebossie.github.io',
        // The first version with WebAssembly JSPI, which wllama needs for WebGPU
        strict_min_version: '153.0',
        // With cloud evaluation on (the default), the board position goes to the Lichess API
        data_collection_permissions: { required: ['websiteContent'] },
      },
    },
  };
}

const WLLAMA_WORKER = 'wasm/wllama-worker.js';
const WLLAMA_OPFS_WORKER = 'wasm/wllama-opfs-worker.js';

function replaceOnce(code, from, to) {
  if (code.split(from).length !== 2) {
    throw new Error(`wllama changed: expected exactly one '${from}'. Update firefox.js.`);
  }
  return code.replace(from, () => to);
}

/** Firefox blocks blob: workers on extension pages. Start the files from wllamaWorkerFiles() instead. */
export function useStaticWllamaWorkers(code) {
  code = replaceOnce(
    code,
    'createWorker(completeCode)',
    `new Worker('/${WLLAMA_WORKER}?' + encodeURIComponent(JSON.stringify({ ...runOptions, noWebGPU: this.resources.noWebGPU })), { type: 'module' })`
  );
  return replaceOnce(
    code,
    'createWorker(OPFS_UTILS_WORKER_CODE)',
    `new Worker('/${WLLAMA_OPFS_WORKER}', { type: 'module' })`
  );
}

/** The code that wllama's ProxyToWorker.moduleInit() and storage/opfs.ts put in blob: workers, by file. */
export async function wllamaWorkerFiles(wllamaDir) {
  const generated = fs.readFileSync(`${wllamaDir}/src/workers-code/generated.ts`);
  const parts = await import(`data:text/javascript;base64,${generated.toString('base64')}`);
  const wasm = await WebAssembly.compile(fs.readFileSync(`${wllamaDir}/esm/wasm/wllama.wasm`));
  const [glue] = WebAssembly.Module.customSections(wasm, 'wllama_js');
  const glueCode = new TextDecoder().decode(glue).replace('var Module', 'var ___Module');
  return {
    [WLLAMA_WORKER]: [
      'const RUN_OPTIONS = JSON.parse(decodeURIComponent(location.search.slice(1)))',
      "if (RUN_OPTIONS.noWebGPU) Object.defineProperty(WorkerNavigator.prototype, 'gpu', { get: () => ({ requestAdapter: async () => null }) })",
      parts.WEBGPU_POLL_PATCH_CODE,
      `function wModuleInit() { ${glueCode}; return Module; }`,
      parts.RPC_TRANSPORT_WORKER_CODE,
      parts.LLAMA_CPP_WORKER_CODE,
    ].join(';\n\n'),
    [WLLAMA_OPFS_WORKER]: parts.OPFS_UTILS_WORKER_CODE,
  };
}
