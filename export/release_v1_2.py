"""Prepare the Hugging Face repositories of Second 1.2, check them, and upload them with a fixed version tag.

The extension downloads the files of the tag, so later changes in a repository never reach users by accident.
Without --upload it only writes the folders to <export-dir>/hf and prints what it would do.
See docs/TRAINING_1_2.md for the commands that make the model files.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
from collections.abc import Iterable
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OWNER = "joebos"
VERSION_TAG = "v1.2.0"
SIZES = ("0.8B", "2B")
DATASET = "second-1.2-training"
MODEL_FILES = (
    "chat_template.jinja",
    "config.json",
    "generation_config.json",
    "model.safetensors",
    "tokenizer.json",
    "tokenizer_config.json",
)
# Text that may not end up in a public repository
PRIVATE_TEXT = ("TODO", "/home/", "/content/drive")


def link_or_copy(source: Path, target: Path) -> None:
    """Hard link a file to save disk space, or copy it to another disk."""
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def stage_models(export_dir: Path, stage: Path) -> list[Path]:
    """Write one folder per model repository. If a file is missing, raise FileNotFoundError."""
    folders = []
    for size in SIZES:
        name = f"Second-1.2-{size}"
        shards = sorted(export_dir.glob(f"{name}-Q4_K_M*.gguf"))
        imatrix = export_dir / f"{name}-imatrix.gguf"  # which weights the compression kept more exact
        if not shards:
            raise FileNotFoundError(f"No {name}-Q4_K_M*.gguf in {export_dir}")
        weights = [export_dir / name / f for f in MODEL_FILES]
        for repo, files in ((name, weights), (f"{name}-GGUF", [*shards, imatrix])):
            folder = stage / repo
            folder.mkdir(parents=True)
            for file in files:
                link_or_copy(file, folder / file.name)
            shutil.copy2(REPO_ROOT / "export/model_cards" / repo / "README.md", folder / "README.md")
            folders.append(folder)
    return folders


def write_public_rows(source: Path, target: Path) -> tuple[int, int]:
    """Copy the rows that may be published. Return the number of rows before and after."""
    rows = [json.loads(line) for line in source.read_text(encoding="utf-8").splitlines() if line.strip()]
    public = [r for r in rows if r.get("redistributable") is not False and r["source"] != "lichess_studies"]
    target.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in public), encoding="utf-8")
    return len(rows), len(public)


def stage_dataset(data_dir: Path, stage: Path) -> Path:
    """Write the training data without the rows of Lichess Studies and GameKnot."""
    folder = stage / DATASET
    folder.mkdir(parents=True)
    names = ("sft_v1_2_train", "sft_v1_2_val", "rl_prompts_v1_2", "measure_v1_2")
    counts = {n: write_public_rows(data_dir / f"{n}.jsonl", folder / f"{n}.jsonl") for n in names}
    (all_train, train), (all_val, val), (_, rl), (all_measure, measure) = (counts[n] for n in names)
    card = (REPO_ROOT / "export/dataset_cards" / DATASET / "README.md").read_text(encoding="utf-8")
    numbers = {
        "train": train, "val": val, "rl": rl, "measure": measure, "all_train": all_train,
        "studies": all_train - train, "all_val": all_val, "val_studies": all_val - val, "private": all_measure - measure,
    }  # fmt: skip
    for key, value in numbers.items():
        card = card.replace("{" + key + "}", f"{value:,}")
    (folder / "README.md").write_text(card, encoding="utf-8")
    return folder


def find_problems(folders: Iterable[Path]) -> list[str]:
    """Return the text files that still have a TODO or a private path."""
    return [
        f"{file.parent.name}/{file.name}: {word}"
        for folder in folders
        for file in sorted(folder.iterdir())
        if file.suffix in (".md", ".json", ".jinja", ".jsonl") and file.name != "tokenizer.json"  # it has the word "TODO"
        for word in PRIVATE_TEXT
        if word in file.read_text(encoding="utf-8")
    ]


def find_old_numbers(folders: Iterable[Path], results: Path = REPO_ROOT / "eval/results/second-1.2") -> list[str]:
    """Return the model cards whose table does not have the scores of the stored texts."""
    problems = []
    for folder in folders:
        size = folder.name.removeprefix("Second-1.2-").removesuffix("-GGUF").lower()
        scores = [json.loads((results / f"q4-{v}-{size}.summary.json").read_text(encoding="utf-8")) for v in ("1.1", "1.2")]
        row = " | ".join(f"{s['texts_with_false_claim_pct']}%" for s in scores)
        if row not in (folder / "README.md").read_text(encoding="utf-8"):
            problems.append(f"{folder.name}/README.md: old scores, expected {row}")
    return problems


def upload(folder: Path, repo_type: str) -> str:
    """Upload one folder and put the version tag on it. If the tag exists, raise an error before uploading."""
    from huggingface_hub import HfApi

    api = HfApi()  # reads HF_TOKEN
    repo = f"{OWNER}/{folder.name}"
    api.create_repo(repo, repo_type=repo_type, exist_ok=True)
    if any(tag.name == VERSION_TAG for tag in api.list_repo_refs(repo, repo_type=repo_type).tags):
        raise RuntimeError(f"{repo} already has {VERSION_TAG}. The extension relies on that version, so make a new one.")
    commit = api.upload_folder(
        folder_path=str(folder), repo_id=repo, repo_type=repo_type, commit_message=f"Release {folder.name}"
    )
    api.create_tag(repo, tag=VERSION_TAG, revision=commit.oid, repo_type=repo_type)
    return str(commit.commit_url)


def main() -> None:
    """Stage and check everything. Upload only with --upload and without problems."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export-dir", type=Path, required=True, help="Folder with the merged models and GGUF files.")
    parser.add_argument("--data-dir", type=Path, default=REPO_ROOT / "data/processed")
    parser.add_argument("--upload", action="store_true", help="Upload with the token in HF_TOKEN.")
    args = parser.parse_args()

    stage = args.export_dir / "hf"
    shutil.rmtree(stage, ignore_errors=True)
    models = stage_models(args.export_dir, stage)
    dataset = stage_dataset(args.data_dir, stage)
    for folder in (*models, dataset):
        print(folder.name, {f.name: f"{f.stat().st_size / 1e6:.1f} MB" for f in sorted(folder.iterdir())})
    problems = find_problems((*models, dataset)) + find_old_numbers(models)
    if problems:
        raise SystemExit("Not ready:\n" + "\n".join(problems))
    print(f"Ready. Tag: {VERSION_TAG}")
    if args.upload:
        for folder in models:
            print(upload(folder, "model"))
        print(upload(dataset, "dataset"))


if __name__ == "__main__":
    main()
