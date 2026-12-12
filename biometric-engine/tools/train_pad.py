#!/usr/bin/env python3
"""Research baseline trainer for a binary PAD classifier; not production-grade."""
from __future__ import annotations
import argparse,json,random
from pathlib import Path
import cv2,numpy as np
from validate_dataset import audit
import torch
from torch import nn
from torch.utils.data import Dataset,DataLoader

class PadDataset(Dataset):
    def __init__(self,manifest,root,split):
        self.root=root
        self.rows=[json.loads(x) for x in manifest.read_text(encoding="utf-8").splitlines() if x.strip()]
        self.rows=[r for r in self.rows if r.get("split")==split]
        if not self.rows: raise ValueError("empty_"+split+"_split")
    def __len__(self): return len(self.rows)
    def __getitem__(self,index):
        row=self.rows[index]
        image=cv2.imread(str(self.root/row["path"]))
        if image is None: raise ValueError("unreadable_image")
        image=cv2.cvtColor(cv2.resize(image,(224,224)),cv2.COLOR_BGR2RGB)
        tensor=torch.from_numpy(np.transpose(image.astype(np.float32)/127.5-1,(2,0,1)).copy())
        label=1 if row["label"]=="bona_fide" else 0
        return tensor,torch.tensor(label,dtype=torch.long)

class SmallPadNet(nn.Module):
    def __init__(self):
        super().__init__()
        layers=[]; channels=3
        for out in (24,48,96,160):
            layers += [nn.Conv2d(channels,out,3,stride=2,padding=1,bias=False),
                       nn.BatchNorm2d(out),nn.ReLU(inplace=True),
                       nn.Conv2d(out,out,3,padding=1,groups=out,bias=False),
                       nn.BatchNorm2d(out),nn.ReLU(inplace=True)]
            channels=out
        self.features=nn.Sequential(*layers,nn.AdaptiveAvgPool2d(1))
        self.classifier=nn.Linear(channels,2)
    def forward(self,x): return self.classifier(self.features(x).flatten(1))

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--manifest",type=Path,required=True);p.add_argument("--dataset-root",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);p.add_argument("--epochs",type=int,default=20)
    p.add_argument("--batch-size",type=int,default=32);p.add_argument("--seed",type=int,default=20261212)
    a=p.parse_args()
    if a.epochs<1 or a.batch_size<2: p.error("invalid training parameters")
    errors=audit(a.manifest,a.dataset_root)
    if errors:
        raise SystemExit("dataset_audit_failed:"+json.dumps(errors,ensure_ascii=False))
    random.seed(a.seed);np.random.seed(a.seed);torch.manual_seed(a.seed)
    train=DataLoader(PadDataset(a.manifest,a.dataset_root,"train"),batch_size=a.batch_size,shuffle=True,num_workers=0)
    val=DataLoader(PadDataset(a.manifest,a.dataset_root,"validation"),batch_size=a.batch_size,shuffle=False,num_workers=0)
    device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model=SmallPadNet().to(device);opt=torch.optim.AdamW(model.parameters(),lr=1e-3,weight_decay=1e-4)
    loss_fn=nn.CrossEntropyLoss();best=float("inf")
    a.output.parent.mkdir(parents=True,exist_ok=True)
    for epoch in range(a.epochs):
        model.train();train_loss=0.0
        for x,y in train:
            x,y=x.to(device),y.to(device);opt.zero_grad();loss=loss_fn(model(x),y);loss.backward();opt.step();train_loss+=loss.item()*len(y)
        model.eval();val_loss=0.0
        with torch.no_grad():
            for x,y in val: val_loss+=loss_fn(model(x.to(device)),y.to(device)).item()*len(y)
        val_loss/=len(val.dataset)
        print(json.dumps({"epoch":epoch+1,"train_loss":train_loss/len(train.dataset),"validation_loss":val_loss}))
        if val_loss<best:
            best=val_loss;torch.save({"state_dict":model.cpu().state_dict(),"seed":a.seed,"epoch":epoch+1},a.output)
            model.to(device)
    model.load_state_dict(torch.load(a.output,map_location=device,weights_only=True)["state_dict"]);model.eval()
    torch.onnx.export(model,torch.zeros(1,3,224,224,device=device),str(a.output.with_suffix(".onnx")),
        input_names=["rgb_nchw"],output_names=["logits"],dynamic_axes={"rgb_nchw":{0:"batch"},"logits":{0:"batch"}},opset_version=17)
    print("Research baseline exported. Do not mark evaluation_approved from this training run.")

if __name__=="__main__": main()
