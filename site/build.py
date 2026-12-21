"""Build the static GitHub Pages bundle in site/dist/ without duplicating binaries in git."""

from __future__ import annotations

import shutil
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SITE_DIR = Path(__file__).resolve().parent
DIST_DIR = SITE_DIR / "dist"
SITE_URL = "https://kleinebossie.github.io/second/"


def build_site() -> Path:
    """Assemble site/index.html, SEO files, and referenced local media, fonts, and brand assets."""
    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
    assets_dir = DIST_DIR / "assets"
    fonts_dir = assets_dir / "fonts"
    fonts_dir.mkdir(parents=True, exist_ok=True)

    index_src = SITE_DIR / "index.html"
    shutil.copy2(index_src, DIST_DIR / "index.html")
    (DIST_DIR / ".nojekyll").write_text("", encoding="utf-8")

    lastmod = datetime.fromtimestamp(index_src.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%d")
    sitemap_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        "  <url>\n"
        f"    <loc>{SITE_URL}</loc>\n"
        f"    <lastmod>{lastmod}</lastmod>\n"
        "    <changefreq>weekly</changefreq>\n"
        "    <priority>1.0</priority>\n"
        "  </url>\n"
        "</urlset>\n"
    )
    (DIST_DIR / "sitemap.xml").write_text(sitemap_xml, encoding="utf-8")

    robots_txt = (
        "User-agent: *\n"
        "Allow: /\n"
        "\n"
        f"Sitemap: {SITE_URL}sitemap.xml\n"
    )
    (DIST_DIR / "robots.txt").write_text(robots_txt, encoding="utf-8")

    asset_copies = (
        (REPO_ROOT / "docs/brand/logo-mark.svg", assets_dir / "logo-mark.svg"),
        (REPO_ROOT / "extension/public/icons/icon128.png", assets_dir / "icon128.png"),
        (
            REPO_ROOT / "extension/store/assets/social-preview-1280x640.png",
            assets_dir / "social-preview-1280x640.png",
        ),
        (REPO_ROOT / "media/second-demo-12s.webm", assets_dir / "second-demo-12s.webm"),
        (REPO_ROOT / "media/second-demo-12s.mp4", assets_dir / "second-demo-12s.mp4"),
        (REPO_ROOT / "media/second-demo-12s.gif", assets_dir / "second-demo-12s.gif"),
        (REPO_ROOT / "media/second-demo-12s.jpg", assets_dir / "second-demo-12s.jpg"),
        (
            REPO_ROOT / "extension/public/fonts/inter-latin-wght-normal.woff2",
            fonts_dir / "inter-latin-wght-normal.woff2",
        ),
        (
            REPO_ROOT / "extension/public/fonts/jetbrains-mono-latin-wght-normal.woff2",
            fonts_dir / "jetbrains-mono-latin-wght-normal.woff2",
        ),
    )

    for src, dst in asset_copies:
        if not src.is_file():
            raise FileNotFoundError(f"Missing required site asset: {src}")
        shutil.copy2(src, dst)

    return DIST_DIR


if __name__ == "__main__":
    out = build_site()
    print(f"Built GitHub Pages site in {out}")
