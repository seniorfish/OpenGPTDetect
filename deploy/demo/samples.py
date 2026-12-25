"""Generate offline examples from the local GGUF, without an HTTP service."""
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "server"))
import api

zh = "山不在高，有仙则名。水不在深，有龙则灵。斯是陋室，惟吾德馨。苔痕上阶绿，草色入帘青。谈笑有鸿儒，往来无白丁。"
en = "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife."
ai_zh = "清晨的城市逐渐苏醒，街道上的行人开始了新一天的生活。阳光透过树叶洒在路面上，为这座繁忙的城市增添了几分温暖与宁静。"
ai_en = "A library can bring a community together by giving people a quiet place to read, learn new skills, and share ideas with their neighbors."
samples = [zh + "窗外，一只麻雀跳上石阶，歪着头端详案上的书卷。我放下手中的笔，听见远处传来卖花的吆喝声。", zh, ai_zh, en, ai_en]

if __name__ == "__main__":
    backend = api._build_backend("llamacpp")
    backend.load()
    try:
        print(backend.model_name, backend.n_vocab)
        results = [dict(text=s, result=api.calculate_ppl_sync(backend, s).model_dump()) for s in samples]
        (root / "editor/src/demo-samples.json").write_text(json.dumps(results, ensure_ascii=False), encoding="utf8")
    finally:
        backend.unload()
