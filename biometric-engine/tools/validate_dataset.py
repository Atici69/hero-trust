#!/usr/bin/env python3
"""Audit consent, provenance, split hygiene and labels in a JSONL PAD dataset."""
from __future__ import annotations
import argparse, json
from collections import Counter, defaultdict
from pathlib import Path

LABELS={"bona_fide","spoof"}
SPLITS={"train","validation","test"}

def audit(manifest: Path, dataset_root: Path) -> list[str]:
    errors=[]
    seen_paths=set()
    subject_splits=defaultdict(set)
    classes=defaultdict(Counter)
    try:
        rows=[json.loads(line) for line in manifest.read_text(encoding="utf-8").splitlines() if line.strip()]
    except Exception as exc:
        return [f"manifest_read_error:{type(exc).__name__}"]
    if not rows: return ["manifest_empty"]
    required={"path","label","subject_id","split","consent","source_license","capture_device"}
    for i,row in enumerate(rows,1):
        prefix=f"line_{i}"
        if not isinstance(row,dict) or required-set(row):
            errors.append(prefix+":required_fields_missing"); continue
        if row["label"] not in LABELS: errors.append(prefix+":invalid_label")
        if row["split"] not in SPLITS: errors.append(prefix+":invalid_split")
        if row["consent"] is not True: errors.append(prefix+":documented_consent_required")
        if not isinstance(row["source_license"],str) or not row["source_license"].strip():
            errors.append(prefix+":source_license_required")
        if not isinstance(row["capture_device"],str) or not row["capture_device"].strip():
            errors.append(prefix+":capture_device_required")
        rel=Path(str(row["path"]))
        if rel.is_absolute() or ".." in rel.parts:
            errors.append(prefix+":unsafe_path"); continue
        key=rel.as_posix().casefold()
        if key in seen_paths: errors.append(prefix+":duplicate_path")
        seen_paths.add(key)
        root_resolved=dataset_root.resolve()
        candidate=(root_resolved/rel).resolve()
        try:
            candidate.relative_to(root_resolved)
        except ValueError:
            errors.append(prefix+":path_escapes_dataset_root"); continue
        if not candidate.is_file(): errors.append(prefix+":image_missing")
        subject=str(row["subject_id"])
        subject_splits[subject].add(str(row["split"]))
        if row["label"] in LABELS and row["split"] in SPLITS:
            classes[str(row["split"])][str(row["label"])]+=1
        if row["label"]=="spoof" and not str(row.get("attack_type","")).strip():
            errors.append(prefix+":spoof_attack_type_required")
    for subject,splits in subject_splits.items():
        if len(splits)>1: errors.append("subject_leakage:"+subject)
    for split in SPLITS:
        if not classes[split]["bona_fide"] or not classes[split]["spoof"]:
            errors.append("class_missing:"+split)
    return errors

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--manifest",type=Path,required=True)
    p.add_argument("--dataset-root",type=Path,required=True)
    args=p.parse_args()
    errors=audit(args.manifest,args.dataset_root)
    print(json.dumps({"valid":not errors,"errors":errors},ensure_ascii=False,indent=2))
    raise SystemExit(0 if not errors else 2)

if __name__=="__main__": main()
