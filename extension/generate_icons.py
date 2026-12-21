#!/usr/bin/env python3
"""Render Second extension icons and the social preview from SVG masters with headless Chrome."""

import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

EXT_DIR = Path(__file__).resolve().parent
REPO_DIR = EXT_DIR.parent
ICONS_DIR = EXT_DIR / "public" / "icons"
STORE_ASSETS_DIR = EXT_DIR / "store" / "assets"
DOCS_BRAND_DIR = REPO_DIR / "docs" / "brand"

# Simplified 16x16 optical mark. Removes fine hairlines and tiny details that blur at 16 px.
OPTICAL_16_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
  <rect x="0.5" y="0.5" width="15" height="15" rx="3.5" fill="#16181e" stroke="rgba(229,192,123,0.40)" stroke-width="0.8"/>
  <path fill="#e5c07b" d="
    M 7.5 1.9
    L 8.6 3.0
    C 11.2 3.4, 12.7 5.2, 12.3 7.6
    C 12.0 9.4, 10.5 10.6, 7.9 11.6
    L 4.0 11.6
    C 4.6 10.0, 6.8 8.6, 8.4 7.1
    C 9.1 6.4, 8.8 5.2, 7.6 5.0
    C 6.8 4.9, 6.1 5.5, 5.6 6.3
    L 4.1 7.3
    C 3.3 7.5, 2.7 6.8, 3.1 6.0
    L 4.6 4.0
    C 5.2 3.3, 6.0 2.9, 6.9 2.7
    Z
  "/>
  <rect x="3.8" y="12.4" width="6.4" height="1.7" rx="0.5" fill="#f1ebd9"/>
  <rect x="10.8" y="12.4" width="1.7" height="1.7" rx="0.5" fill="#34d399"/>
</svg>"""

# Simplified 32x32 optical mark. Keeps bold silhouette and high-contrast edges.
OPTICAL_32_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <linearGradient id="bg32" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e212b"/>
      <stop offset="100%" stop-color="#121316"/>
    </linearGradient>
    <linearGradient id="gold32" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#f3ead5"/>
      <stop offset="35%" stop-color="#e5c07b"/>
      <stop offset="100%" stop-color="#c69845"/>
    </linearGradient>
  </defs>
  <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="7" fill="url(#bg32)" stroke="rgba(229,192,123,0.34)" stroke-width="1"/>
  <path fill="url(#gold32)" d="
    M 15.0 4.0
    L 17.0 6.2
    C 21.8 6.8, 24.6 10.2, 24.0 14.8
    C 23.5 18.4, 20.6 20.8, 15.6 22.8
    L 8.6 22.8
    C 9.7 19.7, 13.8 17.1, 16.9 14.0
    C 18.3 12.7, 17.7 10.6, 15.6 10.2
    C 14.0 9.9, 12.7 11.0, 11.9 12.6
    L 8.9 14.5
    C 7.4 15.0, 6.3 13.7, 7.0 12.1
    L 9.8 8.4
    C 10.8 7.1, 12.3 6.2, 13.9 5.9
    Z
  "/>
  <circle cx="11.8" cy="9.6" r="0.85" fill="#16181e"/>
  <rect x="8.2" y="24.2" width="12.2" height="2.7" rx="0.9" fill="#f1ebd9"/>
  <rect x="21.4" y="24.2" width="2.7" height="2.7" rx="0.9" fill="#34d399"/>
</svg>"""


def find_chrome() -> str:
    """Locate a Chrome or Chromium binary on PATH."""
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    raise RuntimeError("Google Chrome or Chromium is required to rasterize SVG assets.")


def render_html_to_png(chrome_bin: str, html: str, out_path: Path, width: int, height: int, tmp_dir: Path, name: str, transparent: bool = False) -> None:
    """Render an HTML document with headless Chrome at an exact pixel size."""
    html_file = tmp_dir / f"{name}.html"
    html_file.write_text(html, encoding="utf-8")

    cmd = [
        chrome_bin,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        f"--window-size={width},{height}",
        f"--screenshot={out_path}",
    ]
    if transparent:
        cmd.append("--default-background-color=00000000")
    cmd.append(html_file.as_uri())

    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    with Image.open(out_path) as img:
        if img.size != (width, height):
            raise RuntimeError(f"Expected {width}x{height} for {out_path}, got {img.size}")


def wrap_svg_html(svg_markup: str, width: int, height: int, transparent: bool) -> str:
    """Wrap an inline SVG in a zero-margin HTML page for exact rasterization."""
    bg = "transparent" if transparent else "#121316"
    sized_svg = svg_markup.replace("<svg ", f'<svg width="{width}" height="{height}" style="display:block;" ', 1)
    return (
        "<!doctype html><html><body "
        f'style="margin:0;padding:0;overflow:hidden;width:{width}px;height:{height}px;background:{bg};">'
        f"{sized_svg}</body></html>"
    )


def main() -> None:
    chrome_bin = find_chrome()
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    STORE_ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    master_svg_path = ICONS_DIR / "logo.svg"
    master_svg = master_svg_path.read_text(encoding="utf-8")

    social_svg_path = DOCS_BRAND_DIR / "social-preview.svg"
    social_svg = social_svg_path.read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)

        # Render extension icons with transparent PNG backgrounds.
        icon_specs = [
            (16, OPTICAL_16_SVG),
            (32, OPTICAL_32_SVG),
            (48, master_svg),
            (128, master_svg),
        ]
        for size, svg_src in icon_specs:
            out_file = ICONS_DIR / f"icon{size}.png"
            html = wrap_svg_html(svg_src, size, size, transparent=True)
            render_html_to_png(chrome_bin, html, out_file, size, size, tmp_dir, f"icon{size}", transparent=True)
            print(f"Generated {out_file} ({size}x{size})")

        # Render the social preview with a full-bleed background.
        social_png = STORE_ASSETS_DIR / "social-preview-1280x640.png"
        render_html_to_png(chrome_bin, wrap_svg_html(social_svg, 1280, 640, transparent=False), social_png, 1280, 640, tmp_dir, "social_preview", transparent=False)
        print(f"Generated {social_png} (1280x640)")


if __name__ == "__main__":
    main()
