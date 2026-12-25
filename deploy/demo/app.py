"""Modal entry point. Only the lightweight authenticated gateway is web-facing."""
from pathlib import Path
import modal

root = Path(__file__).resolve().parents[2] if modal.is_local() else Path("/root")
app = modal.App("opengptdetect")
volume = modal.Volume.from_name("opengptdetect-weights")
web = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi[standard]>=0.115,<1")
cuda = (
    modal.Image.from_registry("nvidia/cuda:12.8.1-devel-ubuntu22.04", add_python="3.12")
    .apt_install("build-essential", "cmake", "ninja-build", "libgomp1")
    .env({"CC":"gcc","CXX":"g++","CMAKE_ARGS": "-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=89 -DGGML_NATIVE=OFF",
          "CMAKE_BUILD_PARALLEL_LEVEL": "4"})
    .pip_install("numpy", "fastapi>=0.115,<1", "llama-cpp-python==0.3.34",
                 extra_options="--no-binary=llama-cpp-python")
    .env({"MODEL_PATH": "/weights/model.gguf", "MAX_CHAR_COUNT": "2000",
          "N_CTX": "2048", "PPL_USE_TORCH": "0"})
    .add_local_file(root / "server/api.py", "/root/api.py")
    .add_local_dir(root / "server/backends", "/root/backends", ignore=["**/__pycache__/**", "**/*.pyc"])
)

@app.cls(image=cuda, gpu="L4", cpu=2, memory=12288, volumes={"/weights": volume},
         min_containers=0, max_containers=1, scaledown_window=15, timeout=120)
class Scorer:
    @modal.enter()
    def load(self):
        import api
        import llama_cpp
        if not llama_cpp.llama_supports_gpu_offload():
            raise RuntimeError("CUDA unavailable")
        self.backend = api._build_backend("llamacpp")
        self.backend.load()

    @modal.method()
    def score(self, text: str):
        import api
        try:
            return api.calculate_ppl_sync(self.backend, text).model_dump()
        except ValueError:
            return None

@app.function(image=web, secrets=[modal.Secret.from_name("opengptdetect-gateway")],
              max_containers=1, scaledown_window=5, timeout=125)
@modal.asgi_app()
def gateway():
    import os
    import secrets
    from fastapi import FastAPI, HTTPException, Request
    api = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)

    @api.post("/ppl")
    async def analyze(request: Request):
        if not secrets.compare_digest(request.headers.get("authorization", "").encode(),
                                      ("Bearer " + os.environ["GATEWAY_KEY"]).encode()):
            raise HTTPException(403)
        data = await request.json()
        text = data.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise HTTPException(400)
        result = await Scorer().score.remote.aio(text)
        if result is None:
            raise HTTPException(400, "Expected 2 to 2048 tokens")
        return result

    return api
