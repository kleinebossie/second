#!/usr/bin/env python3
"""Render five App-Store-style 1280x800 Chrome Web Store screenshots for Second v1.1.

Uses the real sidepanel stylesheet (`extension/src/sidepanel/styles.css`), bundled local
Inter / JetBrains Mono webfonts, real Staunton SVG pieces (`demo_space/static/src/pieces.ts`),
and verified Second-1.1-2B chess positions via headless Google Chrome.
"""

from __future__ import annotations

import html
import json
import re
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

EXT_DIR = Path(__file__).resolve().parent
REPO_DIR = EXT_DIR.parent
STORE_ASSETS_DIR = EXT_DIR / "store" / "assets"
FONTS_DIR = EXT_DIR / "public" / "fonts"
SIDEPANEL_CSS_PATH = EXT_DIR / "src" / "sidepanel" / "styles.css"
PIECES_TS_PATH = REPO_DIR / "demo_space" / "static" / "src" / "pieces.ts"

WIDTH = 1280
HEIGHT = 800

BRAND_MARK_SVG = """<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
  <path fill="#e5c07b" d="M 11.2 2.2 L 12.8 3.9 C 16.8 4.4, 19.2 7.2, 18.8 11.0 C 18.4 13.9, 16.0 15.9, 11.8 17.5 L 6.1 17.5 C 7.0 15.0, 10.4 12.9, 12.9 10.4 C 14.0 9.3, 13.5 7.6, 11.8 7.3 C 10.5 7.1, 9.4 7.9, 8.7 9.2 L 6.3 10.7 C 5.1 11.1, 4.1 10.1, 4.7 8.8 L 7.0 5.8 C 7.8 4.7, 9.0 4.0, 10.4 3.8 Z"/>
  <circle cx="8.5" cy="6.8" r="0.65" fill="#16181e"/>
  <rect x="5.7" y="18.8" width="10.1" height="2.2" rx="0.7" fill="#f1ebd9"/>
  <rect x="16.7" y="18.8" width="2.2" height="2.2" rx="0.7" fill="#34d399"/>
</svg>"""

BOOK_ICON_SVG = """<svg class="btn-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z"></path><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"></path></svg>"""

SETTINGS_ICON_SVG = """<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>"""

REGEN_ICON_SVG = """<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>"""

COPY_ICON_SVG = """<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>"""

CHEVRON_ICON_SVG = """<svg class="copy-menu-chevron" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"></polyline></svg>"""

THUMB_UP_SVG = """<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>"""

THUMB_DOWN_SVG = """<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"></path></svg>"""

LOCK_ICON_SVG = """<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>"""

EXTERNAL_ICON_SVG = """<svg class="btn-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>"""


def find_chrome() -> str:
    """Locate a Chrome or Chromium binary on PATH."""
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    raise RuntimeError("Google Chrome or Chromium is required to render store screenshots.")


def load_svg_pieces() -> dict[str, str]:
    """Parse real Staunton SVG chess pieces from demo_space/static/src/pieces.ts."""
    raw = PIECES_TS_PATH.read_text(encoding="utf-8")
    start = raw.index("{")
    end = raw.rindex("}") + 1
    pieces: dict[str, str] = json.loads(raw[start:end])
    if len(pieces) != 12:
        raise RuntimeError(f"Expected 12 SVG pieces, parsed {len(pieces)}")
    return pieces


def load_sidepanel_css() -> str:
    """Load real sidepanel styles with file:// font URLs and scoped container adjustments."""
    css = SIDEPANEL_CSS_PATH.read_text(encoding="utf-8")
    inter_uri = (FONTS_DIR / "inter-latin-wght-normal.woff2").as_uri()
    mono_uri = (FONTS_DIR / "jetbrains-mono-latin-wght-normal.woff2").as_uri()
    css = css.replace("url('/fonts/inter-latin-wght-normal.woff2')", f"url('{inter_uri}')")
    css = css.replace("url('/fonts/jetbrains-mono-latin-wght-normal.woff2')", f"url('{mono_uri}')")
    # Strip CSS comments so rendered HTML stays compact and comment text never trips copy checks.
    css = re.sub(r"/\*[\s\S]*?\*/", "", css)
    # Scope body reset so it only applies to the embedded sidepanel frame, not the outer 1280x800 canvas.
    css = css.replace("\nbody {", "\n.sp-body-scope {")
    # Make modal-overlay position absolute inside its sidepanel frame instead of viewport-fixed.
    css = css.replace("position: fixed;\n  inset: 0;", "position: absolute;\n  inset: 0;")
    return css


def square_to_coords(sq_name: str, orientation: str = "white") -> tuple[float, float]:
    """Convert algebraic square (e.g. 'e4') to SVG viewBox 800x800 center coordinates."""
    file_idx = ord(sq_name[0]) - ord("a")
    rank_idx = int(sq_name[1]) - 1
    col = file_idx if orientation == "white" else 7 - file_idx
    row = 7 - rank_idx if orientation == "white" else rank_idx
    return col * 100 + 50, row * 100 + 50


def render_chessboard_html(
    fen: str,
    pieces: dict[str, str],
    *,
    orientation: str = "white",
    highlights: tuple[str, ...] = (),
    best_arrow: tuple[str, str] | None = None,
    secondary_arrow: tuple[str, str] | None = None,
    board_theme: str = "wood",
    size_px: int = 448,
) -> str:
    """Render a crisp 8x8 Lichess-style chess board with real Staunton SVG pieces and arrows."""
    themes = {
        "wood": ("#F0D9B5", "#B58863", "#B58863", "#F0D9B5"),
        "sheet": ("#E7ECE4", "#7B9B8A", "#5E7A6B", "#D2DAD0"),
        "slate": ("#DEE3E6", "#8CA2AD", "#8CA2AD", "#DEE3E6"),
    }
    light_bg, dark_bg, coord_light, coord_dark = themes[board_theme]

    # Parse FEN placement
    board: dict[tuple[int, int], str] = {}
    placement = fen.split()[0]
    for r_from_top, rank_str in enumerate(placement.split("/")):
        rank_idx = 7 - r_from_top
        file_idx = 0
        for ch in rank_str:
            if ch.isdigit():
                file_idx += int(ch)
            else:
                color = "w" if ch.isupper() else "b"
                board[(file_idx, rank_idx)] = f"{color}{ch.lower()}"
                file_idx += 1

    ranks = [7, 6, 5, 4, 3, 2, 1, 0] if orientation == "white" else [0, 1, 2, 3, 4, 5, 6, 7]
    files = [0, 1, 2, 3, 4, 5, 6, 7] if orientation == "white" else [7, 6, 5, 4, 3, 2, 1, 0]
    hl_set = set(highlights)

    sq_cells: list[str] = []
    for r_pos, rank_idx in enumerate(ranks):
        for f_pos, file_idx in enumerate(files):
            sq_name = f"{'abcdefgh'[file_idx]}{rank_idx + 1}"
            is_light = (rank_idx + file_idx) % 2 == 1
            bg = light_bg if is_light else dark_bg
            coord_color = coord_light if is_light else coord_dark
            extra_cls = " moved-sq" if sq_name in hl_set else ""
            inner: list[str] = []
            if f_pos == 0:
                inner.append(
                    f'<span class="cb-rank" style="color:{coord_color}">{rank_idx + 1}</span>'
                )
            if r_pos == 7:
                inner.append(
                    f'<span class="cb-file" style="color:{coord_color}">{"abcdefgh"[file_idx]}</span>'
                )
            piece_key = board.get((file_idx, rank_idx))
            if piece_key and piece_key in pieces:
                inner.append(pieces[piece_key])
            sq_cells.append(
                f'<div class="cb-sq{extra_cls}" style="background:{bg}">{"".join(inner)}</div>'
            )

    def arrow_svg_markup(
        pair: tuple[str, str],
        marker_id: str,
        color: str,
        opacity: float = 0.9,
    ) -> str:
        x1, y1 = square_to_coords(pair[0], orientation)
        x2, y2 = square_to_coords(pair[1], orientation)
        dx, dy = x2 - x1, y2 - y1
        dist = (dx * dx + dy * dy) ** 0.5
        if dist < 1:
            return ""
        ux, uy = dx / dist, dy / dist
        sx, sy = x1 + ux * 16, y1 + uy * 16
        ex, ey = x2 - ux * (18 if dist < 130 else 26), y2 - uy * (18 if dist < 130 else 26)
        head = 3.5 if dist < 130 else 4.2
        stroke_w = 13 if dist < 130 else 15
        return (
            f'<defs><marker id="{marker_id}" markerWidth="{head}" markerHeight="{head}" '
            f'refX="{head * 0.58:.2f}" refY="{head * 0.5:.2f}" orient="auto">'
            f'<polygon points="0 0, {head} {head / 2:.2f}, 0 {head}" fill="{color}" fill-opacity="{opacity}"/>'
            f"</marker></defs>"
            f'<line x1="{sx:.1f}" y1="{sy:.1f}" x2="{ex:.1f}" y2="{ey:.1f}" '
            f'stroke="{color}" stroke-width="{stroke_w}" stroke-linecap="round" '
            f'stroke-opacity="{opacity}" marker-end="url(#{marker_id})"/>'
        )

    arrows_parts: list[str] = []
    if secondary_arrow:
        arrows_parts.append(arrow_svg_markup(secondary_arrow, "arr-sec", "#e5c07b", 0.78))
    if best_arrow:
        arrows_parts.append(arrow_svg_markup(best_arrow, "arr-best", "#34d399", 0.92))

    return f"""
    <div class="cb-stage" style="width:{size_px}px;height:{size_px}px;">
      <div class="cb-grid">{"".join(sq_cells)}</div>
      <svg class="cb-arrows" viewBox="0 0 800 800" aria-hidden="true">{"".join(arrows_parts)}</svg>
    </div>
    """


def render_sidepanel_shell(
    *,
    status_text: str = "Ready",
    status_tone: str = "ready",
    explain_disabled: bool = False,
    container_classes: str = "",
    body_html: str = "",
    modal_html: str = "",
) -> str:
    """Wrap content in the authentic Second sidepanel header and container markup."""
    disabled_attr = " disabled" if explain_disabled else ""
    cls = f"container {container_classes}".strip()
    return f"""
    <div class="sp-body-scope">
      <div class="{cls}">
        <header class="app-header">
          <div class="brand">
            <span class="brand-icon">{BRAND_MARK_SVG}</span>
            <h1 class="brand-title">Second</h1>
            <span class="status-text" data-tone="{status_tone}">{html.escape(status_text)}</span>
          </div>
          <div class="header-actions">
            <button type="button" class="btn-explain"{disabled_attr}>{BOOK_ICON_SVG}<span>Explain move</span></button>
            <button type="button" class="icon-btn" aria-label="Settings">{SETTINGS_ICON_SVG}</button>
          </div>
        </header>
        <main class="panel-content">
          {body_html}
        </main>
        {modal_html}
      </div>
    </div>
    """


def render_reading_room(
    *,
    move_label: str,
    verdict: str,
    verdict_cls: str,
    model_label: str = "Second 2B",
    eval_score: str = "+0.7",
    eval_white_pct: int = 58,
    best_move_san: str = "e4",
    best_chip_hovered: bool = False,
    commentary_html: str = "",
    copy_menu_open: bool = False,
    active_vote: str = "",
) -> str:
    """Render the authentic Reading Room + Eval Strip + Floating Island Dock."""
    rr_cls = "reading-room has-engine-intel"
    if copy_menu_open:
        rr_cls += " has-copy-menu-open"
    eval_cls = "eval-score-badge is-white-adv" if eval_score.startswith("+") else "eval-score-badge is-black-adv"
    best_style = (
        "background: var(--accent-emerald-soft); border-color: var(--accent-emerald-border);"
        if best_chip_hovered
        else ""
    )
    kicker_style = "color: var(--verdict-good);" if best_chip_hovered else ""
    up_cls = "btn-thumb up active-up" if active_vote == "up" else "btn-thumb up"

    copy_menu_markup = ""
    if copy_menu_open:
        copy_menu_markup = """
        <div class="copy-format-menu" style="display:flex; --menu-left: 44px;">
          <div class="copy-menu-list">
            <button type="button" class="copy-menu-item">
              <svg class="copy-menu-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="17" y1="10" x2="3" y2="10"></line><line x1="21" y1="6" x2="3" y2="6"></line><line x1="21" y1="14" x2="3" y2="14"></line><line x1="17" y1="18" x2="3" y2="18"></line></svg>
              <span>Plain text</span>
            </button>
            <button type="button" class="copy-menu-item" style="background: rgba(255, 255, 255, 0.08); color: var(--text-primary);">
              <svg class="copy-menu-icon" style="color: var(--tok-move-color);" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"></path><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"></path></svg>
              <span>Lichess Study</span>
            </button>
            <button type="button" class="copy-menu-item">
              <svg class="copy-menu-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
              <span>Discord card</span>
            </button>
          </div>
          <div class="copy-menu-divider"></div>
          <div class="copy-menu-footer">
            <label class="copy-menu-toggle">
              <input type="checkbox" checked />
              <span class="copy-menu-toggle-label">
                <svg class="copy-menu-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>
                <span>Include Second link</span>
              </span>
            </label>
          </div>
        </div>
        """

    trigger_expanded = ' aria-expanded="true"' if copy_menu_open else ' aria-expanded="false"'

    return f"""
    <div class="{rr_cls}">
      <div class="panel-header-clean">
        <h2 class="panel-move-title">
          <span class="move-display">{html.escape(move_label)}</span>
          <span class="verdict-label {verdict_cls}">{html.escape(verdict)}</span>
        </h2>
        <span class="panel-model-label">{html.escape(model_label)}</span>
      </div>
      <section class="engine-intel-strip">
        <span class="{eval_cls}">{html.escape(eval_score)}</span>
        <div class="eval-bar-track">
          <div class="eval-bar-white" style="width:{eval_white_pct}%;"></div>
          <div class="eval-bar-midline"></div>
        </div>
        <button type="button" class="best-move-chip" style="{best_style}">
          <span class="best-move-kicker" style="{kicker_style}">Best</span>
          <span class="best-move-san">{html.escape(best_move_san)}</span>
        </button>
      </section>
      <div class="prose-viewport">
        <div class="prose-scroll-container">
          <div class="commentary-body">
            {commentary_html}
          </div>
        </div>
      </div>
      <div class="island-dock">
        <div class="dock-active-controls">
          <div class="dock-left-group">
            <button type="button" class="btn-longer">Longer</button>
            <span class="dock-sep"></span>
            <button type="button" class="dock-icon-btn">{REGEN_ICON_SVG}</button>
            <div class="copy-menu-wrap">
              <button type="button" class="dock-icon-btn copy-main-btn">{COPY_ICON_SVG}</button>
              <button type="button" class="dock-icon-btn copy-menu-trigger"{trigger_expanded}>{CHEVRON_ICON_SVG}</button>
              {copy_menu_markup}
            </div>
          </div>
          <div class="vote-group">
            <button type="button" class="{up_cls}">{THUMB_UP_SVG}</button>
            <button type="button" class="btn-thumb down">{THUMB_DOWN_SVG}</button>
          </div>
        </div>
      </div>
    </div>
    """


def wrap_store_slide(
    sidepanel_css: str,
    headline: str,
    subtitle: str,
    stage_html: str,
    accent_glow: str = "rgba(229, 192, 123, 0.08)",
) -> str:
    """Compose a unified 1280x800 editorial App-Store showcase slide."""
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
{sidepanel_css}

html, body {{
  margin: 0;
  padding: 0;
  width: {WIDTH}px;
  height: {HEIGHT}px;
  overflow: hidden;
  background: #0d0e11;
  color: #fbfaf7;
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
}}

.slide-canvas {{
  position: relative;
  width: {WIDTH}px;
  height: {HEIGHT}px;
  padding: 36px 52px 34px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  background:
    radial-gradient(920px 460px at 80% 0%, {accent_glow} 0%, transparent 65%),
    radial-gradient(720px 520px at 14% 100%, rgba(52, 211, 153, 0.045) 0%, transparent 60%),
    linear-gradient(180deg, #111318 0%, #0c0d10 100%);
}}

.slide-header {{
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  flex-shrink: 0;
}}

.slide-heading-block {{
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 920px;
}}

.slide-headline {{
  font-size: 33px;
  font-weight: 650;
  letter-spacing: -0.03em;
  line-height: 1.12;
  color: #fbfaf7;
}}

.slide-subtitle {{
  font-size: 15.5px;
  font-weight: 420;
  letter-spacing: -0.01em;
  line-height: 1.4;
  color: #a2a3ab;
}}

.slide-colophon {{
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 7px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.08);
  flex-shrink: 0;
  margin-top: 2px;
}}

.slide-colophon-name {{
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #f1ebd9;
}}

.slide-colophon-tag {{
  font-size: 11.5px;
  color: #928e87;
  padding-left: 8px;
  border-left: 1px solid rgba(255, 255, 255, 0.1);
}}

.slide-stage {{
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
}}

/* Embedded Browser Window Mock (Authentic Chrome + Lichess Dark + Second Side Panel) */
.browser-window {{
  width: 100%;
  height: 100%;
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #161512;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.07),
    0 24px 64px rgba(0, 0, 0, 0.65),
    0 6px 20px rgba(0, 0, 0, 0.4);
}}

.chrome-bar {{
  height: 40px;
  padding: 0 14px;
  background: #1c1e24;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
}}

.traffic-lights {{
  display: inline-flex;
  gap: 7px;
}}

.tl-dot {{
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.16);
}}

.omnibox {{
  flex: 1;
  max-width: 660px;
  height: 26px;
  border-radius: 999px;
  background: #12141a;
  border: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  font-family: var(--font-sans);
  font-size: 12px;
  color: #a2a3ab;
}}

.omnibox strong {{
  color: #e6e3dc;
  font-weight: 500;
}}

.chrome-sidepanel-pill {{
  margin-left: auto;
  height: 24px;
  padding: 0 10px;
  border-radius: 7px;
  background: rgba(229, 192, 123, 0.12);
  border: 1px solid rgba(229, 192, 123, 0.28);
  color: #f1ebd9;
  font-size: 11.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}}

.browser-body {{
  flex: 1;
  min-height: 0;
  display: flex;
  background: #161512;
}}

.lichess-pane {{
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding: 20px 26px;
  background: radial-gradient(560px 420px at 36% 50%, #1e1c18 0%, #161512 100%);
}}

.sidepanel-dock {{
  width: 392px;
  flex-shrink: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.09);
  background: var(--bg-canvas);
  position: relative;
  overflow: hidden;
}}

.sp-body-scope {{
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  color: var(--text-body);
  font-family: var(--font-sans);
  font-size: 13.5px;
  line-height: 1.5;
  overflow: hidden;
  position: relative;
}}

/* Chess Board */
.cb-stage {{
  position: relative;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
  flex-shrink: 0;
}}

.cb-grid {{
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  grid-template-rows: repeat(8, 1fr);
  width: 100%;
  height: 100%;
}}

.cb-sq {{
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}}

.cb-sq.moved-sq {{
  box-shadow: inset 0 0 0 999px rgba(205, 178, 72, 0.44);
}}

.cb-sq svg.piece-svg {{
  width: 88%;
  height: 88%;
  display: block;
  position: relative;
  z-index: 2;
  filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.28));
}}

.cb-rank, .cb-file {{
  position: absolute;
  font-family: var(--font-sans);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  z-index: 3;
  opacity: 0.92;
}}

.cb-rank {{ top: 3px; left: 4px; }}
.cb-file {{ bottom: 3px; right: 4px; }}

.cb-arrows {{
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 4;
  pointer-events: none;
}}

/* Lichess Vertical Eval Bar beside board */
.li-eval-bar {{
  width: 16px;
  height: 448px;
  border-radius: 4px;
  background: #2b2926;
  border: 1px solid rgba(255, 255, 255, 0.12);
  overflow: hidden;
  position: relative;
  flex-shrink: 0;
}}

.li-eval-white {{
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  background: #ede6d6;
}}

.li-eval-white.from-top {{
  bottom: auto;
  top: 0;
}}

/* Lichess Move List Sidebar */
.li-movelist {{
  width: 224px;
  background: #22201d;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}}

.li-badge {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  padding: 4px 9px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 600;
}}

.li-badge.finished {{
  background: rgba(52, 211, 153, 0.12);
  border: 1px solid rgba(52, 211, 153, 0.28);
  color: #34d399;
}}

.li-badge.live {{
  background: rgba(248, 113, 113, 0.13);
  border: 1px solid rgba(248, 113, 113, 0.3);
  color: #f87171;
}}

.li-live-dot {{
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f87171;
}}

.li-players {{
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  font-size: 12.5px;
  color: #d6d3cb;
}}

.li-player-row {{
  display: flex;
  justify-content: space-between;
  align-items: center;
}}

.li-clock {{
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  padding: 3px 7px;
  border-radius: 5px;
  background: #161512;
  color: #e6e3dc;
}}

.li-clock.active {{
  background: rgba(52, 211, 153, 0.16);
  color: #f1ebd9;
  border: 1px solid rgba(52, 211, 153, 0.32);
}}

.li-moves-table {{
  display: grid;
  grid-template-columns: 28px 1fr 1fr;
  gap: 5px 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: #c8c5bd;
}}

.li-move-num {{
  color: #7c7972;
}}

.li-move-active {{
  background: rgba(229, 192, 123, 0.18);
  color: #fbfaf7;
  padding: 1px 6px;
  margin: -1px -6px;
  border-radius: 4px;
  font-weight: 600;
}}

/* Editorial Feature Cards (used in Slides 4 & 5 alongside the real side panel) */
.feature-split {{
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 416px;
  gap: 28px;
  align-items: stretch;
}}

.feature-showcase-col {{
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 18px;
}}

.standalone-panel-frame {{
  width: 416px;
  height: 100%;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.13);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 24px 64px rgba(0, 0, 0, 0.65);
  position: relative;
  background: var(--bg-canvas);
}}

.artifact-card {{
  background: linear-gradient(180deg, #1a1d24 0%, #15171d 100%);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  padding: 18px 20px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 12px 32px rgba(0, 0, 0, 0.36);
  display: flex;
  flex-direction: column;
  gap: 10px;
}}

.artifact-card-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}

.artifact-title {{
  font-size: 13.5px;
  font-weight: 600;
  color: #fbfaf7;
  letter-spacing: -0.015em;
}}

.artifact-tag {{
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.09);
  color: #a2a3ab;
}}

.artifact-code {{
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.62;
  color: #e6e3dc;
  background: #0e1015;
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 8px;
  padding: 12px 14px;
}}

.discord-embed {{
  background: #1e2128;
  border-left: 3px solid #e5c07b;
  border-radius: 6px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  line-height: 1.55;
  color: #e6e3dc;
}}

.discord-title {{
  font-weight: 650;
  color: #fbfaf7;
}}

.discord-fen {{
  font-family: var(--font-mono);
  font-size: 11px;
  color: #928e87;
}}

.tier-grid {{
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}}

.tier-card {{
  background: linear-gradient(180deg, #1a1d24 0%, #15171d 100%);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}}

.tier-card.is-recommended {{
  border-color: rgba(229, 192, 123, 0.34);
  box-shadow: inset 0 1px 0 rgba(247, 224, 173, 0.14), 0 12px 28px rgba(0, 0, 0, 0.34);
}}

.tier-name {{
  font-size: 16px;
  font-weight: 650;
  color: #f1ebd9;
  letter-spacing: -0.02em;
}}

.tier-size {{
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: #e5c07b;
  font-weight: 600;
}}

.tier-desc {{
  font-size: 13px;
  color: #a2a3ab;
  line-height: 1.5;
}}

.shortcut-bar {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  padding: 14px 18px;
}}

.shortcut-item {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: #a2a3ab;
}}

.runtime-bar {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  padding: 15px 18px;
}}

.runtime-stat {{
  display: flex;
  flex-direction: column;
  gap: 2px;
}}

.runtime-stat strong {{
  font-size: 13px;
  font-weight: 600;
  color: #f1ebd9;
}}

.runtime-stat span {{
  font-size: 11.5px;
  color: #928e87;
}}

.privacy-row {{
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}}

.privacy-tile {{
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  padding: 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}}

.privacy-tile strong {{
  font-size: 13px;
  font-weight: 600;
  color: #fbfaf7;
}}

.privacy-tile span {{
  font-size: 12px;
  color: #928e87;
  line-height: 1.4;
}}
</style>
</head>
<body>
  <div class="slide-canvas">
    <header class="slide-header">
      <div class="slide-heading-block">
        <div class="slide-headline">{html.escape(headline)}</div>
        <div class="slide-subtitle">{html.escape(subtitle)}</div>
      </div>
      <div class="slide-colophon">
        {BRAND_MARK_SVG}
        <span class="slide-colophon-name">Second</span>
        <span class="slide-colophon-tag">Chrome &amp; Edge</span>
      </div>
    </header>
    <div class="slide-stage">
      {stage_html}
    </div>
  </div>
</body>
</html>"""


def build_slide_1_explanation(sidepanel_css: str, pieces: dict[str, str]) -> str:
    """Slide 1: Hero post-game move explanation on Lichess (test_301, Second-1.1-2B)."""
    fen_after = "rnb1k2r/ppppqppp/5n2/8/1bPp4/5NP1/PP1BPPBP/RN1QK2R w KQkq - 0 7"
    board_html = render_chessboard_html(
        fen_after,
        pieces,
        orientation="black",
        highlights=("e5", "d4"),
        best_arrow=("e5", "e4"),
        board_theme="wood",
        size_px=448,
    )
    commentary = """
      <p class="commentary-para">The move <span class="tok-move">exd4</span> is an inaccuracy because it releases central tension too early. White responds with <span class="tok-move">Nxd4</span>, centralizing the <span class="tok-piece">knight</span> and gaining space.</p>
      <p class="commentary-para">This trade allows White to equalize more easily. The best move is <span class="tok-move">e4</span>. This keeps strong <span class="tok-piece">pawn</span> control and attacks the white <span class="tok-piece">knight</span> on <span class="tok-square">f3</span>.</p>
      <p class="commentary-para">Playing <span class="tok-move">e4</span> maintains the advantage and avoids giving White a comfortable setup in the center.</p>
    """
    sidepanel = render_sidepanel_shell(
        status_text="Ready",
        status_tone="ready",
        body_html=render_reading_room(
            move_label="6... exd4",
            verdict="Inaccuracy",
            verdict_cls="verdict-inaccuracy",
            model_label="Second 2B",
            eval_score="+0.7",
            eval_white_pct=58,
            best_move_san="e4",
            commentary_html=commentary,
        ),
    )
    stage = f"""
    <div class="browser-window">
      <div class="chrome-bar">
        <div class="traffic-lights"><span class="tl-dot"></span><span class="tl-dot"></span><span class="tl-dot"></span></div>
        <div class="omnibox"><strong>lichess.org/analysis</strong> / Finished Rapid Game</div>
        <div class="chrome-sidepanel-pill">{BRAND_MARK_SVG}<span>Second</span></div>
      </div>
      <div class="browser-body">
        <div class="lichess-pane">
          <div class="li-eval-bar"><div class="li-eval-white from-top" style="height:58%;"></div></div>
          {board_html}
          <div class="li-movelist">
            <span class="li-badge finished">Game ended · Analysis</span>
            <div class="li-players">
              <div class="li-player-row"><span>White (1620)</span><span>10+0</span></div>
              <div class="li-player-row"><span>Black (1635)</span><span>Rapid</span></div>
            </div>
            <div class="li-moves-table">
              <span class="li-move-num">1.</span><span>d4</span><span>Nf6</span>
              <span class="li-move-num">2.</span><span>c4</span><span>e6</span>
              <span class="li-move-num">3.</span><span>Nf3</span><span>Bb4+</span>
              <span class="li-move-num">4.</span><span>Bd2</span><span>Qe7</span>
              <span class="li-move-num">5.</span><span>g3</span><span>e5</span>
              <span class="li-move-num">6.</span><span>Bg2</span><span class="li-move-active">exd4?!</span>
            </div>
          </div>
        </div>
        <div class="sidepanel-dock">{sidepanel}</div>
      </div>
    </div>
    """
    return wrap_store_slide(
        sidepanel_css,
        headline="Plain-English chess move explanations on Lichess",
        subtitle="Stockfish computes the evaluation and best line. Second explains the plan locally in your browser side panel.",
        stage_html=stage,
    )


def build_slide_2_tactics(sidepanel_css: str, pieces: dict[str, str]) -> str:
    """Slide 2: Tactical blunder + interactive Best move arrow highlight (test_278)."""
    fen_after = "rnb2rk1/pp4p1/2p1p2p/8/6n1/1P1P1Nb1/PBP1Q3/R3RK2 w - - 0 22"
    board_html = render_chessboard_html(
        fen_after,
        pieces,
        orientation="black",
        highlights=("d6", "g3"),
        best_arrow=("f8", "f3"),
        board_theme="sheet",
        size_px=448,
    )
    commentary = """
      <p class="commentary-para">The move <span class="tok-move">Bxg3</span> is a blunder because it lets White escape easily. Black should play <span class="tok-move is-hovered">Rxf3+</span> instead. This check forces the <span class="tok-piece">king</span> to move and wins the <span class="tok-piece">knight</span>.</p>
      <p class="commentary-para">After <span class="tok-move">Rxf3+</span>, Black keeps the extra piece and stays winning. Playing <span class="tok-move">Bxg3</span> only attacks the <span class="tok-piece">rook</span> but fails to win material.</p>
      <p class="commentary-para">White can simply reply with <span class="tok-move">Kg2</span> to stay safe. Always look for checks that win pieces first.</p>
    """
    sidepanel = render_sidepanel_shell(
        status_text="Ready",
        status_tone="ready",
        body_html=render_reading_room(
            move_label="21... Bxg3",
            verdict="Blunder",
            verdict_cls="verdict-blunder",
            model_label="Second 2B",
            eval_score="+2.9",
            eval_white_pct=78,
            best_move_san="Rxf3+",
            best_chip_hovered=True,
            commentary_html=commentary,
            active_vote="up",
        ),
    )
    stage = f"""
    <div class="browser-window">
      <div class="chrome-bar">
        <div class="traffic-lights"><span class="tl-dot"></span><span class="tl-dot"></span><span class="tl-dot"></span></div>
        <div class="omnibox"><strong>lichess.org/study/tactics</strong> / Post-Game Review</div>
        <div class="chrome-sidepanel-pill">{BRAND_MARK_SVG}<span>Second</span></div>
      </div>
      <div class="browser-body">
        <div class="lichess-pane">
          <div class="li-eval-bar"><div class="li-eval-white from-top" style="height:78%;"></div></div>
          {board_html}
          <div class="li-movelist">
            <span class="li-badge finished">Lichess Study</span>
            <div class="li-players">
              <div class="li-player-row"><span>Missed tactic</span><span>Move 21</span></div>
              <div class="li-player-row"><span style="color:#34d399;">Best: Rxf3+</span><span>85% -&gt; 26%</span></div>
            </div>
            <div class="li-moves-table">
              <span class="li-move-num">19.</span><span>Qe2</span><span>Ng4</span>
              <span class="li-move-num">20.</span><span>Rfe1</span><span>Rf8</span>
              <span class="li-move-num">21.</span><span>Kf1</span><span class="li-move-active">Bxg3??</span>
            </div>
          </div>
        </div>
        <div class="sidepanel-dock">{sidepanel}</div>
      </div>
    </div>
    """
    return wrap_store_slide(
        sidepanel_css,
        headline="See the tactic behind every eval swing",
        subtitle="Hover moves or click the Best chip to draw arrows directly on the Lichess board.",
        stage_html=stage,
        accent_glow="rgba(52, 211, 153, 0.08)",
    )


def build_slide_3_fair_play(sidepanel_css: str, pieces: dict[str, str]) -> str:
    """Slide 3: Fail-closed Fair-Play Lock during an active Lichess live game."""
    fen_live = "r1bqkb1r/pppp1ppp/2n2n2/4p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 5 4"
    board_html = render_chessboard_html(
        fen_live,
        pieces,
        orientation="white",
        highlights=("f3", "g5"),
        best_arrow=None,
        board_theme="wood",
        size_px=448,
    )
    lock_body = f"""
      <div class="lock-banner" style="display:flex;" role="alert">
        <div class="lock-banner-header">
          <span class="lock-banner-icon">{LOCK_ICON_SVG}</span>
          <div class="lock-banner-title">Fair-Play Lock</div>
        </div>
        <div class="lock-banner-text">
          Off during live games. Second unlocks automatically once this game finishes, or on Lichess analysis boards and studies.
        </div>
        <div class="lock-banner-actions" style="display:block;">
          <button type="button" class="btn-secondary">
            {EXTERNAL_ICON_SVG}
            <span>Open Lichess analysis</span>
          </button>
        </div>
      </div>
    """
    sidepanel = render_sidepanel_shell(
        status_text="Locked",
        status_tone="locked",
        explain_disabled=True,
        container_classes="is-locked",
        body_html=lock_body,
    )
    stage = f"""
    <div class="browser-window">
      <div class="chrome-bar">
        <div class="traffic-lights"><span class="tl-dot"></span><span class="tl-dot"></span><span class="tl-dot"></span></div>
        <div class="omnibox"><strong>lichess.org/rK8pQ2mN</strong> / Rated 5+0 Blitz</div>
        <div class="chrome-sidepanel-pill">{BRAND_MARK_SVG}<span>Second</span></div>
      </div>
      <div class="browser-body">
        <div class="lichess-pane">
          {board_html}
          <div class="li-movelist">
            <span class="li-badge live"><span class="li-live-dot"></span>Live game in progress</span>
            <div class="li-players">
              <div class="li-player-row"><span>Opponent (1540)</span><span class="li-clock active">04:18</span></div>
              <div class="li-player-row"><span>You (1528)</span><span class="li-clock">04:41</span></div>
            </div>
            <div class="li-moves-table">
              <span class="li-move-num">1.</span><span>e4</span><span>e5</span>
              <span class="li-move-num">2.</span><span>Nf3</span><span>Nc6</span>
              <span class="li-move-num">3.</span><span>Bc4</span><span>Nf6</span>
              <span class="li-move-num">4.</span><span class="li-move-active">Ng5</span><span>...</span>
            </div>
          </div>
        </div>
        <div class="sidepanel-dock">{sidepanel}</div>
      </div>
    </div>
    """
    return wrap_store_slide(
        sidepanel_css,
        headline="Locked automatically during live games",
        subtitle="Built strictly for post-game study. Live games, puzzles, and unverified URLs stay fail-closed.",
        stage_html=stage,
        accent_glow="rgba(248, 113, 113, 0.09)",
    )


def build_slide_4_copy_export(sidepanel_css: str) -> str:
    """Slide 4: Floating Island Dock copy menu (Lichess Study, Discord card, Longer)."""
    commentary = """
      <p class="commentary-para">The move <span class="tok-move">exd4</span> is an inaccuracy because it releases central tension too early. White responds with <span class="tok-move">Nxd4</span>, centralizing the <span class="tok-piece">knight</span> and gaining space.</p>
      <p class="commentary-para">The best move is <span class="tok-move">e4</span>. This keeps strong <span class="tok-piece">pawn</span> control and attacks the white <span class="tok-piece">knight</span> on <span class="tok-square">f3</span>.</p>
    """
    sidepanel = render_sidepanel_shell(
        status_text="Ready",
        status_tone="ready",
        body_html=render_reading_room(
            move_label="6... exd4",
            verdict="Inaccuracy",
            verdict_cls="verdict-inaccuracy",
            model_label="Second 2B",
            eval_score="+0.7",
            eval_white_pct=58,
            best_move_san="e4",
            commentary_html=commentary,
            copy_menu_open=True,
        ),
    )
    stage = f"""
    <div class="feature-split">
      <div class="feature-showcase-col">
        <div class="artifact-card">
          <div class="artifact-card-head">
            <span class="artifact-title">Lichess Study comment</span>
            <span class="artifact-tag">PGN annotation format</span>
          </div>
          <div class="artifact-code">{{ 6... exd4 (Inaccuracy): The move exd4 releases central tension too early. White responds with Nxd4, centralizing the knight and gaining space. The best move is e4, attacking the knight on f3. }}</div>
        </div>
        <div class="artifact-card">
          <div class="artifact-card-head">
            <span class="artifact-title">Discord share card</span>
            <span class="artifact-tag">Ready to paste</span>
          </div>
          <div class="discord-embed">
            <div class="discord-title">6... exd4 · Inaccuracy</div>
            <div>The move exd4 releases central tension too early. White responds with Nxd4, centralizing the knight. Play e4 instead to keep central control and attack f3.</div>
            <div class="discord-fen">FEN: rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6</div>
          </div>
        </div>
        <div class="shortcut-bar">
          <span class="shortcut-item"><kbd class="kbd-hint">E</kbd><span>Explain move</span></span>
          <span class="shortcut-item"><kbd class="kbd-hint">L</kbd><span>Longer detail</span></span>
          <span class="shortcut-item"><kbd class="kbd-hint">C</kbd><span>Copy commentary</span></span>
          <span class="shortcut-item"><kbd class="kbd-hint">Esc</kbd><span>Stop stream</span></span>
        </div>
      </div>
      <div class="standalone-panel-frame">{sidepanel}</div>
    </div>
    """
    return wrap_store_slide(
        sidepanel_css,
        headline="Copy straight into Lichess Studies or Discord",
        subtitle="Ask for a longer breakdown or copy explanations as plain text, PGN study comments, or Discord cards.",
        stage_html=stage,
    )


def build_slide_5_settings(sidepanel_css: str) -> str:
    """Slide 5: Local 2B / 0.8B model choice, WebAssembly privacy, and Settings modal."""
    commentary = """
      <p class="commentary-para">The move <span class="tok-move">exd4</span> is an inaccuracy because it releases central tension too early. White responds with <span class="tok-move">Nxd4</span>, centralizing the <span class="tok-piece">knight</span>.</p>
    """
    modal_html = """
      <div class="modal-overlay open" aria-hidden="false">
        <div class="modal-content">
          <div class="modal-header">
            <h2 class="modal-title">Settings</h2>
            <button type="button" class="icon-btn modal-close-btn" aria-label="Close settings">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
          <div class="model-status-card">
            <div class="model-status-top">
              <span class="model-status-name">Second 2B</span>
              <span class="model-status-pill">WebAssembly</span>
            </div>
            <div class="model-status-sub">Cached locally (~1.2 GB)</div>
            <select aria-label="Model">
              <option selected>2B (Default, ~1.2 GB)</option>
              <option>0.8B (Fast, ~508 MB)</option>
            </select>
          </div>
          <div class="settings-toggles">
            <label class="checkbox-row">
              <input type="checkbox" checked />
              <span>Lichess Cloud Eval</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" checked />
              <span>Board arrows</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" />
              <span>Auto-explain</span>
            </label>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn-secondary">
              <svg class="btn-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
              <span>Export ratings</span>
            </button>
            <button type="button" class="btn-danger">
              <svg class="btn-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>
              <span>Delete weights</span>
            </button>
          </div>
          <div class="hw-status-info">WebAssembly (wllama) · 4 threads · Local cache</div>
        </div>
      </div>
    """
    sidepanel = render_sidepanel_shell(
        status_text="Ready",
        status_tone="ready",
        body_html=render_reading_room(
            move_label="6... exd4",
            verdict="Inaccuracy",
            verdict_cls="verdict-inaccuracy",
            model_label="Second 2B",
            eval_score="+0.7",
            eval_white_pct=58,
            best_move_san="e4",
            commentary_html=commentary,
        ),
        modal_html=modal_html,
    )
    stage = f"""
    <div class="feature-split">
      <div class="feature-showcase-col">
        <div class="tier-grid">
          <div class="tier-card is-recommended">
            <div class="artifact-card-head">
              <span class="tier-name">Second 2B</span>
              <span class="model-status-pill">Default</span>
            </div>
            <div class="tier-size">~1.2 GB cached once</div>
            <div class="tier-desc">Strongest in-browser explanations for club and beginner review. Runs offline via wllama WebAssembly.</div>
          </div>
          <div class="tier-card">
            <div class="artifact-card-head">
              <span class="tier-name">Second 0.8B</span>
              <span class="artifact-tag">Fast / Low RAM</span>
            </div>
            <div class="tier-size">~508 MB cached once</div>
            <div class="tier-desc">Single-file download built for older laptops and fast startup without sacrificing legal move accuracy.</div>
          </div>
        </div>
        <div class="privacy-row">
          <div class="privacy-tile">
            <strong>No accounts or keys</strong>
            <span>Install once and review games immediately.</span>
          </div>
          <div class="privacy-tile">
            <strong>Zero telemetry</strong>
            <span>Models and Stockfish run locally in your browser.</span>
          </div>
          <div class="privacy-tile">
            <strong>Full cache control</strong>
            <span>Switch models or delete cached weights anytime.</span>
          </div>
        </div>
        <div class="runtime-bar">
          <div class="runtime-stat">
            <strong>Stockfish WASM + Cloud Eval</strong>
            <span>Deterministic facts and best lines</span>
          </div>
          <div class="runtime-stat">
            <strong>wllama WebAssembly</strong>
            <span>Runs in Chrome &amp; Edge without WebGPU</span>
          </div>
          <div class="runtime-stat">
            <strong>Open Source</strong>
            <span>Apache 2.0 models · GPLv3 extension</span>
          </div>
        </div>
      </div>
      <div class="standalone-panel-frame">{sidepanel}</div>
    </div>
    """
    return wrap_store_slide(
        sidepanel_css,
        headline="Runs locally on your device with zero telemetry",
        subtitle="Pick 2B or 0.8B weights cached once in browser storage. No logins, API keys, or subscriptions.",
        stage_html=stage,
        accent_glow="rgba(52, 211, 153, 0.08)",
    )


def render_html_to_png(chrome_bin: str, html_doc: str, out_path: Path, tmp_dir: Path, name: str) -> None:
    """Render an HTML document to an exact 1280x800 PNG using headless Chrome."""
    html_file = tmp_dir / f"{name}.html"
    html_file.write_text(html_doc, encoding="utf-8")
    cmd = [
        chrome_bin,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        f"--window-size={WIDTH},{HEIGHT}",
        f"--screenshot={out_path}",
        html_file.as_uri(),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    png_header = out_path.read_bytes()[:24]
    if png_header[:8] != b"\x89PNG\r\n\x1a\n":
        raise RuntimeError(f"Output is not a valid PNG: {out_path}")
    got_w, got_h = struct.unpack(">II", png_header[16:24])
    if (got_w, got_h) != (WIDTH, HEIGHT):
        raise RuntimeError(f"Expected {WIDTH}x{HEIGHT} for {out_path}, got {got_w}x{got_h}")


def main() -> None:
    """Generate all five 1280x800 Chrome Web Store screenshots."""
    chrome_bin = find_chrome()
    pieces = load_svg_pieces()
    sidepanel_css = load_sidepanel_css()
    STORE_ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    slides: list[tuple[str, str]] = [
        ("screenshot-1-explanation-1280x800.png", build_slide_1_explanation(sidepanel_css, pieces)),
        ("screenshot-2-tactics-1280x800.png", build_slide_2_tactics(sidepanel_css, pieces)),
        ("screenshot-3-fair-play-lock-1280x800.png", build_slide_3_fair_play(sidepanel_css, pieces)),
        ("screenshot-4-share-export-1280x800.png", build_slide_4_copy_export(sidepanel_css)),
        ("screenshot-5-settings-1280x800.png", build_slide_5_settings(sidepanel_css)),
    ]

    with tempfile.TemporaryDirectory(prefix="second-screenshots-") as tmp_str:
        tmp_dir = Path(tmp_str)
        for filename, doc in slides:
            assert "\u2014" not in doc, f"Em-dash found in {filename}"
            out_path = STORE_ASSETS_DIR / filename
            render_html_to_png(chrome_bin, doc, out_path, tmp_dir, out_path.stem)
            print(f"Rendered {out_path.relative_to(REPO_DIR)} ({WIDTH}x{HEIGHT})")

    # Remove superseded old screenshot-2-settings filename so store assets stay clean.
    old_settings = STORE_ASSETS_DIR / "screenshot-2-settings-1280x800.png"
    if old_settings.exists():
        old_settings.unlink()
        print(f"Removed outdated {old_settings.relative_to(REPO_DIR)}")


if __name__ == "__main__":
    main()
