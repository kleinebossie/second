// Updates Second on Microsoft Edge Add-ons through the update API, without the Partner Center website.
// The API replaces the package and submits it. Store texts, images and privacy answers stay manual (SUBMISSION.md, section 8).
//
//   node extension/store/edge.mjs check                        Do the saved credentials work? Changes nothing.
//   node extension/store/edge.mjs upload <zip>                 Puts the zip in the draft. Users see nothing of it.
//   node extension/store/edge.mjs publish <notes>              Submits the draft for review. <notes>: a text file for the reviewer.
//   node extension/store/edge.mjs save <client-id> <api-key> <product-id> <expiry>   Each argument is a file with one value.
//
// The credentials are outside the repository, in ~/.local/share/second/edge-api.json. Never print or commit them.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SAVED = path.join(os.homedir(), '.local/share/second/edge-api.json');
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NO_ID = '00000000-0000-4000-8000-000000000000';

function stop(message) {
  console.error(message);
  process.exit(1);
}

function save(files) {
  if (files.length !== 4) stop('save needs 4 files: client ID, API key, product ID, expiry date');
  const [clientId, apiKey, productId, expires] = files.map((f) => fs.readFileSync(f, 'utf8').trim());
  if (!GUID.test(clientId)) stop('The client ID does not look like 8-4-4-4-12 letters and numbers.');
  if (!GUID.test(productId)) stop('The product ID does not look like 8-4-4-4-12 letters and numbers.');
  if (!apiKey || /\s/.test(apiKey)) stop('The API key is empty or has a space in it.');
  if (!/^\d{4}-\d\d-\d\d$/.test(expires) || Number.isNaN(Date.parse(expires))) stop('Write the expiry date as YYYY-MM-DD.');
  fs.mkdirSync(path.dirname(SAVED), { recursive: true });
  fs.rmSync(SAVED, { force: true }); // `mode` only counts for a new file
  fs.writeFileSync(SAVED, JSON.stringify({ clientId, apiKey, productId, expires }, null, 2) + '\n', { mode: 0o600 });
  console.log(`Saved in ${SAVED}, readable by this user only.`);
}

function credentials() {
  if (!fs.existsSync(SAVED)) stop(`No credentials in ${SAVED}. SUBMISSION.md, section 8 says how to make them.`);
  const saved = JSON.parse(fs.readFileSync(SAVED, 'utf8'));
  const days = Math.floor((Date.parse(saved.expires) - Date.now()) / 86_400_000);
  if (days < 0) console.warn(`The API key expired on ${saved.expires}. Make a new one in Partner Center.`);
  else if (days < 21) console.warn(`The API key expires on ${saved.expires}, in ${days} days.`);
  return saved;
}

function call(where, init = {}) {
  const { clientId, apiKey, productId } = credentials();
  return fetch(`https://api.addons.microsoftedge.microsoft.com/v1/products/${productId}/submissions${where}`, {
    ...init,
    headers: { Authorization: `ApiKey ${apiKey}`, 'X-ClientID': clientId, ...init.headers },
  });
}

async function refuse(response) {
  const meaning = { 401: 'the API key is wrong or expired', 403: 'the client ID or API key is not valid', 404: 'the product ID is not in this account', 429: 'too many requests, try again later' };
  stop(`Edge answered ${response.status}${meaning[response.status] ? `: ${meaning[response.status]}` : ''}\n${response.statusText} ${await response.text()}`);
}

// Both steps answer at once with an operation ID and do the work after that
async function finish(response, where) {
  if (response.status !== 202) await refuse(response);
  const id = response.headers.get('location')?.split('/').pop();
  if (!id) stop('Edge took the request but gave no operation ID. Look in Partner Center before you try again.');
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const answer = await call(`${where}/operations/${id}`);
    if (answer.status === 429) continue;
    if (!answer.ok) await refuse(answer);
    const result = await answer.json();
    if (result.status === 'Succeeded') return console.log(result.message);
    if (result.status !== 'InProgress') stop(`Edge refused it: ${JSON.stringify(result, null, 2)}`);
  }
  stop(`Not finished after 5 minutes (operation ${id}). Look in Partner Center before you try again.`);
}

async function check() {
  // No address only reads something, so ask for an operation that does not exist: a good key gives 404
  const response = await call(`/draft/package/operations/${NO_ID}`);
  if (response.status !== 404 && !response.ok) await refuse(response);
  console.log('Edge accepts the client ID and the API key. A wrong product ID only shows at an upload.');
}

async function upload([zip]) {
  if (!zip) stop('upload needs a zip');
  const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8' }));
  if (manifest.browser_specific_settings) stop('This is the Firefox zip. Edge gets the same zip as Chrome.');
  console.log(`Uploading version ${manifest.version} ...`);
  const body = fs.readFileSync(zip);
  await finish(await call('/draft/package', { method: 'POST', body, headers: { 'Content-Type': 'application/zip' } }), '/draft/package');
}

async function publish([notesFile]) {
  if (!notesFile) stop('publish needs a file with notes for the reviewer');
  const notes = fs.readFileSync(notesFile, 'utf8').trim();
  if (!notes) stop('The notes are empty.');
  console.log('Submitting the draft for review ...');
  await finish(await call('', { method: 'POST', body: JSON.stringify({ notes }), headers: { 'Content-Type': 'application/json' } }), '');
}

const [command, ...args] = process.argv.slice(2);
const commands = { save, check, upload, publish };
if (!Object.hasOwn(commands, command ?? '')) stop('Use: node extension/store/edge.mjs save | check | upload | publish (see the top of this file)');
await commands[command](args);
