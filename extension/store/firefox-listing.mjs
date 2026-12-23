// Makes the Mozilla Add-ons descriptions from locales/*.txt. Firefox has its own shortcuts, and asks for both sites at install.
// Usage: node extension/store/firefox-listing.mjs. Writes extension/release/firefox-listing/.
import fs from 'fs';

const OPEN = 'Alt+Shift+J';
const EXPLAIN = 'Alt+Shift+Q';
// Per language: the permission text to leave out, and the shortcut line
const EDITS = {
  de: [' Bei Chess.com fragt die Erweiterung einmalig nach der Berechtigung.', `Tastenkürzel: ${OPEN} öffnet die Seitenleiste und ${EXPLAIN} erklärt den gewählten Zug.`],
  en: [' On Chess.com, your browser asks for permission once.', `Keyboard shortcuts: ${OPEN} opens the panel and ${EXPLAIN} explains the selected move.`],
  es: [' En Chess.com te pedirá permiso una única vez.', `Atajos de teclado: ${OPEN} abre el panel y ${EXPLAIN} explica la jugada seleccionada.`],
  fr: [' Sur Chess.com, une autorisation vous est demandée une seule fois.', `Raccourcis clavier : ${OPEN} ouvre le panneau et ${EXPLAIN} explique le coup sélectionné.`],
  id: [' Di Chess.com, izin hanya diminta sekali.', `Pintasan keyboard: tekan ${OPEN} untuk membuka panel dan ${EXPLAIN} untuk menjelaskan langkah yang dipilih.`],
  it: [" Su Chess.com ti chiede l'autorizzazione una volta sola.", `Scorciatoie: ${OPEN} apre il pannello e ${EXPLAIN} spiega la mossa selezionata.`],
  nl: ['; voor Chess.com vraagt het één keer om toestemming', `Handige sneltoetsen: je opent het zijpaneel met ${OPEN} en vraagt uitleg met ${EXPLAIN}.`],
  pl: [' Na Chess.com poprosi o zgodę jeden raz.', `Skróty klawiszowe: ${OPEN} otwiera panel, a ${EXPLAIN} wyjaśnia wybrany ruch.`],
  pt_BR: [' No Chess.com, a extensão pede permissão uma só vez.', `Atalhos: ${OPEN} abre o painel e ${EXPLAIN} explica o lance selecionado.`],
  ru: [' На Chess.com расширение запросит разрешение один раз.', `Горячие клавиши: ${OPEN} открывает панель, ${EXPLAIN} объясняет выбранный ход.`],
  tr: [' Chess.com için tarayıcınız bir kez izin ister.', `Kısayollar: paneli açmak için ${OPEN}, seçili hamleyi açıklamak için ${EXPLAIN} kullanılır.`],
};

const locales = new URL('./locales/', import.meta.url);
const out = new URL('../release/firefox-listing/', import.meta.url);
fs.mkdirSync(out, { recursive: true });
for (const file of fs.readdirSync(locales)) {
  const [permission, shortcuts] = EDITS[file.replace('.txt', '')];
  const text = fs.readFileSync(new URL(file, locales), 'utf8');
  const lines = text.replace(permission, '').split('\n');
  const line = lines.findIndex((l) => l.includes('Ctrl+Shift+2'));
  if (!text.includes(permission) || line < 0) throw new Error(`${file} changed: update EDITS`);
  lines[line] = shortcuts;
  fs.writeFileSync(new URL(file, out), lines.join('\n'));
}
