import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
from validate_dataset import audit
from evaluate_scores import evaluate

def test_dataset_audit_rejects_subject_leakage_and_missing_consent(tmp_path):
    root=tmp_path/"data";root.mkdir()
    for name in ("a.jpg","b.jpg","c.jpg","d.jpg","e.jpg","f.jpg"):
        (root/name).write_bytes(b"x")
    rows=[]
    for i,(split,label,subject) in enumerate([
        ("train","bona_fide","person-1"),("validation","spoof","person-1"),
        ("train","spoof","person-2"),("validation","bona_fide","person-3"),
        ("test","bona_fide","person-4"),("test","spoof","person-5")]):
        rows.append({"path":f"{chr(97+i)}.jpg","label":label,"subject_id":subject,
          "split":split,"consent":False if i==0 else True,"source_license":"test-license",
          "capture_device":"test-camera","attack_type":"print" if label=="spoof" else ""})
    manifest=tmp_path/"manifest.jsonl"
    manifest.write_text("\n".join(json.dumps(x) for x in rows),encoding="utf-8")
    errors=audit(manifest,root)
    assert any(x.startswith("subject_leakage:person-1") for x in errors)
    assert "line_1:documented_consent_required" in errors

def test_pad_threshold_report_calculates_error_rates(tmp_path):
    path=tmp_path/"scores.csv"
    path.write_text("task,label,score\nPAD,bona_fide,0.99\nPAD,bona_fide,0.95\nPAD,spoof,0.01\nPAD,spoof,0.02\n",encoding="utf-8")
    result=evaluate(path,"PAD",0.01)
    assert result["selected_operating_point"]["APCER"]==0
    assert result["selected_operating_point"]["BPCER"]==0

def test_dataset_audit_rejects_symlink_escape(tmp_path):
    root=tmp_path/"data";root.mkdir()
    outside=tmp_path/"outside.jpg";outside.write_bytes(b"x")
    try:
        (root/"escape.jpg").symlink_to(outside)
    except OSError:
        return
    rows=[]
    for split,label,name in [
        ("train","bona_fide","escape.jpg"),("train","spoof","escape.jpg"),
        ("validation","bona_fide","escape.jpg"),("validation","spoof","escape.jpg"),
        ("test","bona_fide","escape.jpg"),("test","spoof","escape.jpg")]:
        rows.append({"path":name,"label":label,"subject_id":split+label,
          "split":split,"consent":True,"source_license":"test-license",
          "capture_device":"test-camera","attack_type":"print" if label=="spoof" else ""})
    manifest=tmp_path/"manifest.jsonl"
    manifest.write_text("\\n".join(json.dumps(x) for x in rows),encoding="utf-8")
    errors=audit(manifest,root)
    assert any(x.endswith(":path_escapes_dataset_root") for x in errors)
