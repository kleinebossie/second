"""Executable architecture, import-boundary, and repository policy checks.

Replaces unstructured prose rules with deterministic AST and static checks:
- Python package dependency DAG (pure leaf modules `core` and `rewards`).
- TypeScript core purity and fair-play lock isolation.
- Frozen test-set protection in training configs.
- Synthetic-data license hygiene (Apache 2.0 / MIT models only in data/training).
- Chrome extension manifest, CSP, version parity, and zero-telemetry guarantees.
- Cross-language constant parity between Python and TypeScript cores.
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent

# Allowed top-level intra-repo package imports for non-test production Python files.
ALLOWED_PYTHON_DEPS: dict[str, frozenset[str]] = {
    "core": frozenset(),
    "rewards": frozenset(),
    "demo_space": frozenset({"core"}),
    "export": frozenset({"eval"}),
    "eval": frozenset({"core", "data", "rewards"}),
    "training": frozenset({"core", "data", "eval", "rewards"}),
    "data": frozenset({"core", "eval", "rewards", "training"}),
}

APPROVED_OPEN_MODEL_PREFIXES: tuple[str, ...] = ("Qwen/",)
PROHIBITED_TRAINING_API_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"generativelanguage\.googleapis\.com", re.IGNORECASE),
    re.compile(r"\bgoogle\.genai\b|\bgoogle\.generativeai\b"),
    re.compile(r"api\.openai\.com|api\.anthropic\.com", re.IGNORECASE),
)
PROHIBITED_TELEMETRY_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"google-analytics\.com|googletagmanager\.com", re.IGNORECASE),
    re.compile(r"mixpanel\.com|api\.segment\.io|amplitude\.com|posthog\.com|sentry\.io", re.IGNORECASE),
    re.compile(r"cdn\.jsdelivr\.net", re.IGNORECASE),
)
ALLOWED_EXTENSION_HOSTS: frozenset[str] = frozenset(
    {
        "https://lichess.org/*",
        "https://*.lichess.org/*",
        "https://www.chess.com/*",
        "https://huggingface.co/*",
        "https://*.huggingface.co/*",
        "https://*.hf.co/*",
    }
)


def _iter_prod_py_files(pkg: str) -> list[Path]:
    pkg_dir = REPO_ROOT / pkg
    return sorted(
        p
        for p in pkg_dir.rglob("*.py")
        if not p.name.startswith("test_")
        and "dist" not in p.parts
        and "dist_static" not in p.parts
        and "__pycache__" not in p.parts
    )


def _top_level_repo_imports(py_file: Path, all_pkgs: set[str]) -> set[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in all_pkgs:
                    found.add(top)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            top = node.module.split(".")[0]
            if top in all_pkgs:
                found.add(top)
    return found


def test_python_package_import_boundaries() -> None:
    """Enforce the Python package architecture DAG via AST inspection."""
    all_pkgs = set(ALLOWED_PYTHON_DEPS)
    violations: list[str] = []

    for pkg, allowed in ALLOWED_PYTHON_DEPS.items():
        for py_file in _iter_prod_py_files(pkg):
            imported = _top_level_repo_imports(py_file, all_pkgs) - {pkg}
            illegal = imported - allowed
            if illegal:
                rel = py_file.relative_to(REPO_ROOT)
                violations.append(f"{rel} illegally imports {sorted(illegal)} (allowed: {sorted(allowed)})")

    assert not violations, "Python architecture boundary violations:\n" + "\n".join(violations)


def test_ts_core_is_pure_and_dom_free() -> None:
    """Ensure core/ts/src has zero browser DOM, Chrome API, or extension dependencies."""
    ts_core_dir = REPO_ROOT / "core" / "ts" / "src"
    forbidden_patterns = (
        re.compile(r"""from\s+["'][^"']*extension"""),
        re.compile(r"""from\s+["'][^"']*demo_space"""),
        re.compile(r"\b(?:window|document|chrome)\."),
    )
    violations: list[str] = []
    for ts_file in sorted(ts_core_dir.glob("*.ts")):
        content = ts_file.read_text(encoding="utf-8")
        for pat in forbidden_patterns:
            if pat.search(content):
                violations.append(f"{ts_file.relative_to(REPO_ROOT)} matched forbidden pattern {pat.pattern!r}")
    assert not violations, "\n".join(violations)


def test_fair_play_lock_module_is_isolated() -> None:
    """Ensure security-critical extension/src/lock.ts never depends on UI, engine, or model runtime."""
    lock_ts = REPO_ROOT / "extension" / "src" / "lock.ts"
    content = lock_ts.read_text(encoding="utf-8")
    imports = re.findall(r"""^\s*import\b.*?from\s+['"]([^'"]+)['"]""", content, re.MULTILINE)
    assert imports == ["./types.js"], f"lock.ts must remain isolated to ./types.js only, found imports: {imports}"


def test_frozen_testsets_never_used_in_training_configs() -> None:
    """Enforce frozen test-set hygiene: training/val/dev paths must never reference testset-*.jsonl."""
    configs_dir = REPO_ROOT / "training" / "configs"
    non_test_path_keys = {
        "train_data_path",
        "rl_prompts_path",
        "rft_prompts_path",
        "val_data_path",
        "devset_path",
    }
    violations: list[str] = []

    def _walk(node: object, cfg_rel: Path, prefix: str = "") -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                full_key = f"{prefix}.{key}" if prefix else str(key)
                if key in non_test_path_keys and "testset-" in str(value):
                    violations.append(f"{cfg_rel} {full_key} leaks frozen test set: {value!r}")
                _walk(value, cfg_rel, full_key)

    for cfg_path in sorted(configs_dir.glob("*.yaml")):
        raw = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        _walk(raw, cfg_path.relative_to(REPO_ROOT))

    assert not violations, "Frozen test-set leakage detected:\n" + "\n".join(violations)


def test_training_and_pipeline_license_hygiene() -> None:
    """Ensure training configs use approved Apache-2.0/MIT models and data/training never call proprietary APIs."""
    configs_dir = REPO_ROOT / "training" / "configs"
    violations: list[str] = []

    for cfg_path in sorted(configs_dir.glob("*.yaml")):
        raw = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        base_model = str(raw.get("base_model", ""))
        if base_model and not base_model.startswith(APPROVED_OPEN_MODEL_PREFIXES):
            violations.append(
                f"{cfg_path.relative_to(REPO_ROOT)} uses unapproved base_model {base_model!r} "
                f"(must start with one of {APPROVED_OPEN_MODEL_PREFIXES})"
            )

    for pkg in ("data/pipeline", "training"):
        for py_file in _iter_prod_py_files(pkg):
            content = py_file.read_text(encoding="utf-8")
            for pat in PROHIBITED_TRAINING_API_PATTERNS:
                if pat.search(content):
                    violations.append(
                        f"{py_file.relative_to(REPO_ROOT)} matches prohibited proprietary API pattern {pat.pattern!r}"
                    )

    assert not violations, "License hygiene violations:\n" + "\n".join(violations)


def test_extension_manifest_privacy_csp_and_version_parity() -> None:
    """Mechanically enforce extension version sync, strict MV3 CSP, and minimal host permissions."""
    manifest = json.loads((REPO_ROOT / "extension" / "manifest.json").read_text(encoding="utf-8"))
    ext_pkg = json.loads((REPO_ROOT / "extension" / "package.json").read_text(encoding="utf-8"))

    assert manifest["manifest_version"] == 3
    assert manifest["version"] == ext_pkg["version"], (
        f"Version mismatch: manifest.json ({manifest['version']}) != package.json ({ext_pkg['version']})"
    )

    host_perms = set(manifest.get("host_permissions", [])) | set(manifest.get("optional_host_permissions", []))
    assert host_perms.issubset(ALLOWED_EXTENSION_HOSTS), (
        f"Unexpected host_permissions: {sorted(host_perms - ALLOWED_EXTENSION_HOSTS)}"
    )
    assert "<all_urls>" not in host_perms

    csp = manifest.get("content_security_policy", {}).get("extension_pages", "")
    assert "script-src 'self' 'wasm-unsafe-eval'" in csp
    # Scripts only come from the extension. Connections only go to the sites of the host permissions.
    rules = {rule.split()[0]: set(rule.split()[1:]) for rule in csp.split(";")}
    assert rules.pop("default-src") == {"'none'"}
    # sidepanel.html hides elements with style attributes
    assert rules.pop("style-src") == {"'self'", "'unsafe-inline'"}
    assert rules.pop("img-src") == {"'self'", "data:"}
    assert rules.pop("object-src") == {"'none'"}
    sites = rules.pop("connect-src") - {"'self'", "data:", "blob:"}
    assert sites == {host.removesuffix("/*") for host in host_perms}
    assert not any("//" in source for sources in rules.values() for source in sources)


def test_extension_has_zero_telemetry_or_cdn_references() -> None:
    """Enforce zero-telemetry and no-external-CDN guarantees across extension source code."""
    ext_src = REPO_ROOT / "extension" / "src"
    violations: list[str] = []
    for ts_file in sorted(ext_src.rglob("*.ts")):
        content = ts_file.read_text(encoding="utf-8")
        for pat in PROHIBITED_TELEMETRY_PATTERNS:
            if pat.search(content):
                violations.append(f"{ts_file.relative_to(REPO_ROOT)} matched prohibited pattern {pat.pattern!r}")
    assert not violations, "\n".join(violations)


def test_python_ts_core_system_message_parity() -> None:
    """Verify SYSTEM_MESSAGE constant matches byte-for-byte between Python and TypeScript cores."""
    from core.python.prompt import SYSTEM_MESSAGE

    ts_prompt = (REPO_ROOT / "core" / "ts" / "src" / "prompt.ts").read_text(encoding="utf-8")
    match = re.search(
        r"export const SYSTEM_MESSAGE\s*=\s*(.*?);",
        ts_prompt,
        re.DOTALL,
    )
    assert match is not None, "Could not locate SYSTEM_MESSAGE in core/ts/src/prompt.ts"
    ts_parts = re.findall(r'"([^"]*)"', match.group(1))
    ts_system_message = "".join(ts_parts)
    assert ts_system_message == SYSTEM_MESSAGE
