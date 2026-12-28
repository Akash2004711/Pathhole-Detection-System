"""Package only public frontend files for Firebase Hosting."""
import json
from pathlib import Path
from shutil import copyfile

from dotenv import dotenv_values

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BUILD = ROOT / "backend/tmp/web-build"
OUT = HERE / "dist"
RUNTIME = BUILD / "node_modules/onnxruntime-web/dist"


def build():
    web = dotenv_values(ROOT / "backend/.env")
    config = {field: web.get("FIREBASE_" + key) for field, key in {
        "apiKey": "API_KEY", "authDomain": "AUTH_DOMAIN", "projectId": "PROJECT_ID",
        "appId": "APP_ID", "messagingSenderId": "MESSAGING_SENDER_ID",
        "storageBucket": "STORAGE_BUCKET",
    }.items()}
    if not all(config[k] for k in ("apiKey", "authDomain", "projectId", "appId")):
        raise ValueError("Missing Firebase web app configuration in backend/.env")
    files = {
        "config.json": json.dumps(config).encode(),
        "style.css": ROOT / "Frontend/style.css",
        "hosting.js": HERE / "hosting.js",
        "detect.mjs": HERE / "detect.mjs",
        "runtime/pothole-web.onnx": BUILD / "pothole-web.onnx",
        "licenses.txt": HERE / "licenses.txt",
    }
    for script in ("common", "auth", "sign-in", "map", "user-app", "authority-app"):
        files[f"js/{script}.js"] = ROOT / f"Frontend/js/{script}.js"
    for runtime in ("ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"):
        files[f"runtime/{runtime}"] = RUNTIME / runtime
    for page in ("index.html", "user.html", "authority.html"):
        html = (ROOT / "Frontend" / page).read_text(encoding="utf8")
        marker = '<script src="js/common.js'
        if html.count(marker) != 1:
            raise ValueError(f"Missing common.js in {page}")
        scripts = ('<script src="https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js"></script>\n'
                   '    <script src="hosting.js"></script>\n    ')
        files[page] = html.replace(marker, scripts + marker).encode()
    for name, content in files.items():
        dest = OUT / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            dest.write_bytes(content)
        else:
            copyfile(content, dest)
    actual = {p.relative_to(OUT).as_posix() for p in OUT.rglob("*") if p.is_file()}
    if actual != set(files):
        raise ValueError(f"Unexpected files in hosting directory: {actual - set(files)}")
    print(f"Prepared {len(files)} files for {config['projectId']}.web.app")


if __name__ == "__main__":
    build()
