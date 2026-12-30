/** Copy, ratings, reports and the review prompt. */

import { MODEL_VERSION } from '../runtime/modelShards.js';
import { isFirefox, isWindowsPlatform } from '../runtime/platform.js';
import { saveSettings } from '../storage/settings.js';
import { clearRatings, deleteRating, exportRatingsAsJsonBlob, saveRating, type UserRating } from '../storage/ratings.js';
import { updateCachedExplanationVote } from '../storage/explanationCache.js';
import { ui } from './elements.js';
import { type ExplanationRecord, panel } from './state.js';
import { openExternalUrl } from './helpers.js';
import {
  deleteInTwoClicks,
  announce,
  closeCopyFormatMenu,
  setExportButtonCount,
  setRatingVoteState,
  setRestingStatus,
  setStatusIndicator,
  showSettingsToast,
  withShortcut,
} from './view.js';

let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

/** Completed explanations before a good moment (thumbs-up or copy) may show the review prompt. */
const REVIEW_PROMPT_MIN_EXPLANATIONS = 5;

/** If the first prompt was ignored, ask once more after this many further explanations, then never again. */
const REVIEW_PROMPT_REPEAT_AFTER = 50;

function handleDocumentClick(e: MouseEvent): void {
  if (!ui.copyFormatMenu || ui.copyFormatMenu.style.display === 'none') return;
  const target = e.target as Element | null;
  if (target && !target.closest?.('.copy-menu-wrap')) {
    closeCopyFormatMenu();
  }
}

const CWS_ID = 'ddckghabjikodlmagijjaljbdcebeglb';

/** The store this copy came from. Edge can also install from the Chrome Web Store, so the ID decides. */
export function getReviewUrl(extensionId: string | undefined, userAgent: string): string {
  if (extensionId && isFirefox({ userAgent })) {
    return `https://addons.mozilla.org/firefox/addon/${extensionId}/`;
  }
  if (extensionId && extensionId !== CWS_ID && /\bEdg\//.test(userAgent)) {
    return `https://microsoftedge.microsoft.com/addons/detail/${extensionId}`;
  }
  return `https://chromewebstore.google.com/detail/second-local-ai-chess-coa/${CWS_ID}/reviews`;
}

const GITHUB_NEW_ISSUE_URL = 'https://github.com/kleinebossie/second/issues/new';

export function formatLichessStudyComment(
  moveLabel: string,
  verdict: string | undefined,
  explanation: string
): string {
  const header = verdict ? `${moveLabel} (${verdict})` : moveLabel;
  const cleanBody = explanation
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanHeader = header.replace(/\{/g, '(').replace(/\}/g, ')').trim();
  return `{ ${cleanHeader}: ${cleanBody} }`;
}

const DEMO_SPACE_DIRECT_URL = 'https://joebos-second-chess-demo.static.hf.space/';

export function formatDiscordShareCard(params: {
  moveLabel: string;
  verdict?: string;
  fen?: string;
  move?: string;
  explanation: string;
  includeAttribution?: boolean;
}): string {
  const header = params.verdict
    ? `**${params.moveLabel}** · ${params.verdict}`
    : `**${params.moveLabel}**`;
  const lines: string[] = [header];
  const cleanFen = params.fen?.trim();
  if (cleanFen) {
    lines.push(`FEN: \`${cleanFen}\``);
  }
  const quoted = params.explanation
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line.trim()}` : '>'))
    .join('\n');
  lines.push(quoted);
  if (params.includeAttribution !== false) {
    const cleanMove = params.move?.trim();
    const targetUrl = cleanFen
      ? `${DEMO_SPACE_DIRECT_URL}#fen=${encodeURIComponent(cleanFen)}${
          cleanMove && cleanMove !== 'position' ? `&move=${encodeURIComponent(cleanMove)}` : ''
        }`
      : 'https://github.com/kleinebossie/second';
    lines.push(`*Explained locally with [Second](${targetUrl})*`);
  }
  return lines.join('\n');
}

export function buildBadExplanationIssueUrl(
  exp: Pick<ExplanationRecord, 'model' | 'level' | 'fen' | 'move' | 'text'>
): string {
  const modelMap: Record<string, string> = {
    '2B': `Second-${MODEL_VERSION}-2B`,
    '0.8B': `Second-${MODEL_VERSION}-0.8B`,
  };
  const params = new URLSearchParams();
  params.set('template', 'bad_explanation.yml');
  params.set('model', modelMap[exp.model] || 'Other');
  params.set('level', exp.level || 'club');
  params.set('fen', (exp.fen || '').slice(0, 120));
  params.set('move', (exp.move || '').slice(0, 32));
  params.set('output', (exp.text || '').slice(0, 700));
  return `${GITHUB_NEW_ISSUE_URL}?${params.toString()}`;
}

const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
</svg>`;

const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="20 6 9 17 4 12"></polyline>
</svg>`;

export function resetCopyButtonIcon(): void {
  if (copyFeedbackTimer !== null) {
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = null;
  }
  ui.btnCopyCommentary.innerHTML = COPY_ICON_SVG;
  ui.btnCopyCommentary.setAttribute('title', withShortcut('Copy explanation', 'C'));
  ui.btnCopyCommentary.setAttribute('aria-label', 'Copy explanation');
}

/**
 * Asks for a review after a useful moment, never next to an explanation the user rated down.
 * A thumbs-down only offers the bug report. Shows at most twice, and any answer ends it.
 */
function maybeShowReviewPrompt(): void {
  if (!ui.reviewPrompt || panel.currentVote === 'down' || panel.currentSettings.reviewPromptDismissed) return;
  if (ui.reviewPrompt.style.display === 'flex') return;
  const count = panel.currentSettings.completedExplanationsCount ?? 0;
  const shownAt = panel.currentSettings.reviewPromptShownAt ?? [];
  const dueAt =
    shownAt.length === 0
      ? REVIEW_PROMPT_MIN_EXPLANATIONS
      : shownAt.length === 1
        ? shownAt[0] + REVIEW_PROMPT_REPEAT_AFTER
        : Infinity;
  if (count < dueAt) return;
  ui.reviewPrompt.style.display = 'flex';
  const nextShownAt = [...shownAt, count];
  panel.currentSettings.reviewPromptShownAt = nextShownAt;
  void saveSettings({ reviewPromptShownAt: nextShownAt }).catch(() => {});
}

export async function copyCurrentCommentary(mode: 'plain' | 'lichess' | 'discord' = 'plain'): Promise<void> {
  if (!panel.lastExplanation?.text) return;
  const moveLabel = ui.selectedMovePill.classList.contains('is-empty')
    ? 'Position'
    : ui.selectedMovePill.textContent || 'Position';
  const verdict =
    ui.selectedMoveVerdict.style.display !== 'none' && ui.selectedMoveVerdict.textContent
      ? ui.selectedMoveVerdict.textContent
      : undefined;

  let payload: string;
  if (mode === 'lichess') {
    payload = formatLichessStudyComment(moveLabel, verdict, panel.lastExplanation.text);
  } else if (mode === 'discord') {
    payload = formatDiscordShareCard({
      moveLabel,
      verdict,
      fen: panel.lastExplanation.fen,
      move: panel.lastExplanation.move,
      explanation: panel.lastExplanation.text,
      includeAttribution: panel.currentSettings.shareIncludeAttribution !== false,
    });
  } else {
    const verdictText = verdict ? ` · ${verdict}` : '';
    payload = `${moveLabel}${verdictText}\n\n${panel.lastExplanation.text}`;
  }

  const menuHadFocus = ui.copyFormatMenu.contains(document.activeElement);
  closeCopyFormatMenu();
  if (menuHadFocus) ui.btnCopyCommentary.focus();

  try {
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(payload);
        copied = true;
      } catch (clipErr) {
        if (!isWindowsPlatform()) {
          throw clipErr;
        }
        // Windows Chrome/Edge side panels occasionally reject clipboard.writeText with
        // NotAllowedError when focus was just on the Lichess tab; refocus and fall back cleanly.
        try {
          window.focus?.();
          await navigator.clipboard.writeText(payload);
          copied = true;
        } catch {
          copied = false;
        }
      }
    }
    if (!copied && isWindowsPlatform() && typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      } finally {
        ta.remove();
      }
      if (!copied) {
        throw new Error('Clipboard write failed');
      }
    }
    ui.btnCopyCommentary.innerHTML = CHECK_ICON_SVG;
    ui.btnCopyCommentary.setAttribute('title', 'Copied');
    ui.btnCopyCommentary.setAttribute('aria-label', 'Copied');
    announce('Copied.');
    if (ui.statusIndicator.textContent === 'Copy failed') setRestingStatus();
    maybeShowReviewPrompt();
    if (copyFeedbackTimer !== null) clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
      copyFeedbackTimer = null;
      ui.btnCopyCommentary.innerHTML = COPY_ICON_SVG;
      ui.btnCopyCommentary.setAttribute('title', withShortcut('Copy explanation', 'C'));
      ui.btnCopyCommentary.setAttribute('aria-label', 'Copy explanation');
    }, 1500);
  } catch {
    setStatusIndicator('Copy failed', 'error');
  }
}

export function listenToRatingsExport(): void {
  deleteInTwoClicks(ui.btnDeleteRatings, 'ratings', async () => {
    await clearRatings();
    ui.btnExportRatings.focus();
    setExportButtonCount(0);
    panel.currentVote = null;
    setRatingVoteState(null, Boolean(panel.lastExplanation));
  });

  // Export ratings
  ui.btnExportRatings.addEventListener('click', async () => {
    ui.settingsFeedback.textContent = '';
    ui.settingsFeedback.classList.remove('is-error');
    try {
      const blob = await exportRatingsAsJsonBlob();
      let countLabel = '';
      if (typeof blob.text === 'function') {
        try {
          const parsed = JSON.parse(await blob.text());
          const count = Array.isArray(parsed)
            ? parsed.length
            : Array.isArray(parsed?.ratings)
              ? parsed.ratings.length
              : 0;
          if (count === 0) {
            showSettingsToast('No ratings saved yet.', true);
            return;
          }
          countLabel = ` (${count})`;
        } catch {
          // proceed with download if blob is non-JSON mock
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `second_ratings_${new Date().toISOString().slice(0, 10)}.json`;
      const isWindows = isWindowsPlatform();
      if (isWindows && document.body) {
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        a.click();
      }
      // On Windows with "Ask where to save each file", revoking the Blob URL at 1s cancels
      // the download before the user confirms the Save As dialog.
      setTimeout(() => URL.revokeObjectURL(url), isWindows ? 60_000 : 1000);
      showSettingsToast(`Ratings exported${countLabel}.`);
    } catch (err: any) {
      showSettingsToast(`Export failed: ${err?.message || err}`, true);
    }
  });
}

export function listenToCopyMenu(): void {
  ui.btnCopyCommentary.addEventListener('click', () => void copyCurrentCommentary('plain'));
  ui.btnCopyMenu?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!ui.copyFormatMenu || ui.btnCopyMenu.disabled) return;
    const nextOpen = ui.copyFormatMenu.style.display === 'none';
    if (nextOpen) {
      const wrap = ui.btnCopyMenu.closest<HTMLElement>('.copy-menu-wrap');
      if (wrap && ui.ratingsBar && ui.ratingsBar.clientWidth > 0) {
        const menuWidth = 216;
        const clampedLeft = Math.max(
          0,
          Math.min(wrap.offsetLeft, Math.max(0, ui.ratingsBar.clientWidth - menuWidth))
        );
        ui.copyFormatMenu.style.setProperty('--menu-left', `${clampedLeft}px`);
      }
    }
    ui.copyFormatMenu.style.display = nextOpen ? 'flex' : 'none';
    ui.btnCopyMenu.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    ui.readingRoom.classList.toggle('has-copy-menu-open', nextOpen);
    if (nextOpen) ui.btnCopyPlain.focus();
  });
  ui.btnCopyPlain?.addEventListener('click', () => void copyCurrentCommentary('plain'));
  ui.btnCopyLichessStudy?.addEventListener('click', () => void copyCurrentCommentary('lichess'));
  ui.btnCopyDiscordCard?.addEventListener('click', () => void copyCurrentCommentary('discord'));
  ui.toggleShareAttribution?.addEventListener('change', () => {
    panel.currentSettings.shareIncludeAttribution = ui.toggleShareAttribution.checked;
    void saveSettings({
      shareIncludeAttribution: ui.toggleShareAttribution.checked,
    }).catch(() => {});
  });
  ui.btnCopyMenu?.closest('.copy-menu-wrap')?.addEventListener('focusout', (e) => {
    const next = (e as FocusEvent).relatedTarget as Element | null;
    if (next && !next.closest('.copy-menu-wrap')) closeCopyFormatMenu();
  });
  document.removeEventListener('click', handleDocumentClick);
  document.addEventListener('click', handleDocumentClick);
}

export function listenToRatings(): void {
  // Inline downvote & review prompts
  ui.btnReportDownvote?.addEventListener('click', () => {
    if (!panel.lastExplanation) return;
    openExternalUrl(buildBadExplanationIssueUrl(panel.lastExplanation));
  });
  ui.btnDismissDownvote?.addEventListener('click', () => {
    if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
  });
  ui.btnReviewLeave?.addEventListener('click', () => {
    openExternalUrl(getReviewUrl(chrome.runtime?.id, navigator.userAgent));
    if (ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
    panel.currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });
  ui.btnReviewBug?.addEventListener('click', () => {
    openExternalUrl(GITHUB_NEW_ISSUE_URL);
    if (ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
    panel.currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });
  ui.btnReviewDismiss?.addEventListener('click', () => {
    if (ui.reviewPrompt) ui.reviewPrompt.style.display = 'none';
    panel.currentSettings.reviewPromptDismissed = true;
    void saveSettings({ reviewPromptDismissed: true }).catch(() => {});
  });

  // Ratings
  ui.btnRateUp.addEventListener('click', () => void recordRating('up'));
  ui.btnRateDown.addEventListener('click', () => void recordRating('down'));
}

async function recordRating(type: 'up' | 'down'): Promise<void> {
  if (!panel.lastExplanation || panel.isGenerating || panel.isSavingRating) return;
  const targetExplanation = panel.lastExplanation;
  panel.isSavingRating = true;

  try {
    if (panel.currentVote === type) {
      await deleteRating(targetExplanation.id);
      await updateCachedExplanationVote(targetExplanation.cacheKey, null);
      if (panel.lastExplanation?.id !== targetExplanation.id) return;
      panel.currentVote = null;
      setRatingVoteState(null, true);
      if (ui.downvotePrompt) ui.downvotePrompt.style.display = 'none';
      setStatusIndicator('Ready', 'ready');
      return;
    }

    const ratingObj: UserRating = {
      id: targetExplanation.id,
      timestamp: Date.now(),
      fen: targetExplanation.fen,
      move: targetExplanation.move,
      rating: type,
      prompt: targetExplanation.prompt,
      output: targetExplanation.text,
      level: targetExplanation.level,
      detail: targetExplanation.detail,
      model: targetExplanation.model,
    };

    await saveRating(ratingObj);
    await updateCachedExplanationVote(targetExplanation.cacheKey, type);
    if (panel.lastExplanation?.id !== targetExplanation.id) return;
    panel.currentVote = type;
    setRatingVoteState(type, true);
    if (ui.downvotePrompt) {
      ui.downvotePrompt.style.display = type === 'down' ? 'flex' : 'none';
    }
    if (type === 'up') {
      maybeShowReviewPrompt();
    } else if (ui.reviewPrompt) {
      ui.reviewPrompt.style.display = 'none';
    }
    setStatusIndicator('Rating saved', 'ready');
  } catch {
    if (panel.lastExplanation?.id === targetExplanation.id) {
      setStatusIndicator('Save error', 'error');
    }
  } finally {
    panel.isSavingRating = false;
  }
}
