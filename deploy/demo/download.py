"""Download and verify the exact public weights inside Modal."""
import modal

app = modal.App("opengptdetect-download")
volume = modal.Volume.from_name("opengptdetect-weights")

@app.function(image=modal.Image.debian_slim(python_version="3.12").pip_install("huggingface_hub"),
              volumes={"/weights":volume},timeout=1200)
def download():
    from pathlib import Path
    from hashlib import file_digest
    from huggingface_hub import hf_hub_download
    import shutil
    target = Path("/weights/model.gguf")
    path = target if target.exists() else Path(hf_hub_download(
        "mradermacher/Qwen3.5-9B-Base-i1-GGUF","Qwen3.5-9B-Base.i1-Q4_K_S.gguf"))
    with path.open("rb") as f:
        if file_digest(f,"sha256").hexdigest() != "15555eddb682a413fbf5d45d7a1a30521941f7acb7e63b5bba17b2ba1d668133":
            raise ValueError("Invalid weights")
    if path != target:
        shutil.copyfile(path, target.with_suffix(".part"))
        target.with_suffix(".part").replace(target)
        volume.commit()
    print("Verified",target.stat().st_size)
