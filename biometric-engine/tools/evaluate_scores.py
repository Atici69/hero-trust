#!/usr/bin/env python3
"""Select operating thresholds and report PAD / face-match error rates.

Input CSV columns:
  task,label,score
PAD labels: bona_fide | spoof; higher score means more likely bona-fide.
MATCH labels: genuine | impostor; higher score means more likely same person.
"""
from __future__ import annotations
import argparse,csv,json
from pathlib import Path

def rates(rows,threshold,task):
    if task=="PAD":
        attack=[float(r["score"]) for r in rows if r["label"]=="spoof"]
        bona=[float(r["score"]) for r in rows if r["label"]=="bona_fide"]
        apcer=sum(x>=threshold for x in attack)/len(attack)
        bpcer=sum(x<threshold for x in bona)/len(bona)
        return {"APCER":apcer,"BPCER":bpcer}
    genuine=[float(r["score"]) for r in rows if r["label"]=="genuine"]
    impostor=[float(r["score"]) for r in rows if r["label"]=="impostor"]
    far=sum(x>=threshold for x in impostor)/len(impostor)
    frr=sum(x<threshold for x in genuine)/len(genuine)
    return {"FAR":far,"FRR":frr}

def evaluate(path:Path,task:str,max_attack_error:float):
    with path.open(newline="",encoding="utf-8") as f: rows=list(csv.DictReader(f))
    labels={"PAD":{"bona_fide","spoof"},"MATCH":{"genuine","impostor"}}[task]
    if not rows or any(r.get("label") not in labels for r in rows):
        raise ValueError("invalid_or_empty_score_file")
    scores=[float(r["score"]) for r in rows]
    if any(not 0<=x<=1 for x in scores): raise ValueError("scores_must_be_0_to_1")
    if any(not any(r["label"]==label for r in rows) for label in labels):
        raise ValueError("both_classes_required")
    candidates=sorted(set([0.0,1.0,*scores]))
    best=None
    constraint="APCER" if task=="PAD" else "FAR"
    for threshold in candidates:
        result=rates(rows,threshold,task)
        if result[constraint] <= max_attack_error:
            candidate={"threshold":threshold,**result}
            if best is None or candidate["FRR" if task=="MATCH" else "BPCER"] < best["FRR" if task=="MATCH" else "BPCER"]:
                best=candidate
    if best is None: raise ValueError("target_attack_error_not_met")
    return {"task":task,"samples":len(rows),"target_max_"+constraint.lower():max_attack_error,
            "selected_operating_point":best,
            "warning":"Research measurement only; independent external evaluation and subgroup/device analysis are mandatory."}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--scores",type=Path,required=True)
    p.add_argument("--task",choices=["PAD","MATCH"],required=True)
    p.add_argument("--max-attack-error",type=float,default=0.001)
    p.add_argument("--output",type=Path)
    a=p.parse_args()
    if not 0<a.max_attack_error<1: p.error("--max-attack-error must be between 0 and 1")
    report=evaluate(a.scores,a.task,a.max_attack_error)
    rendered=json.dumps(report,indent=2)
    if a.output: a.output.write_text(rendered+"\n",encoding="utf-8")
    print(rendered)

if __name__=="__main__": main()
