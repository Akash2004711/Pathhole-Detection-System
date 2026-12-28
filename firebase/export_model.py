"""Build the browser model from the project's documented YOLOv8 checkpoint."""
import hashlib
import os
from pathlib import Path
import shutil

import onnx
from onnx import helper, numpy_helper, TensorProto


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "backend/tmp/web-build"
WEIGHTS = ROOT / "backend/models/pothole_yolov8.pt"
SHA256 = "8542745fa3e4f7ee0d03d8320443c6161747ba4658d2bbd770ee93abf7a7701a"


def export():
    if hashlib.sha256(WEIGHTS.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Expected the documented Harisanth/Pothole-Finetuned-YOLOv8 weights")
    BUILD.mkdir(parents=True, exist_ok=True)
    os.environ["YOLO_CONFIG_DIR"] = str(BUILD)
    os.environ["YOLO_AUTOINSTALL"] = "false"
    from ultralytics import YOLO

    source = BUILD / "pothole.pt"
    shutil.copyfile(WEIGHTS, source)
    model = YOLO(str(source))
    print("Labels:", model.names)
    if len(model.names) != 1 or "pothole" not in model.names[0].lower():
        raise ValueError("The browser decoder expects a single pothole class")
    path = model.export(format="onnx", imgsz=640, opset=17, simplify=False, device="cpu")
    graph = onnx.load(path)
    # Store large weights at half precision, then cast them once at session
    # startup. Inference still uses float32 on WebAssembly CPUs.
    casts = []
    for tensor in graph.graph.initializer:
        if tensor.data_type == TensorProto.FLOAT and len(tensor.dims) == 4:
            name = tensor.name
            packed = numpy_helper.to_array(tensor).astype("float16")
            tensor.CopyFrom(numpy_helper.from_array(packed, name + ".half"))
            casts.append(helper.make_node("Cast", [tensor.name], [name], to=TensorProto.FLOAT))
    for cast in reversed(casts):
        graph.graph.node.insert(0, cast)
    del graph.metadata_props[:]
    onnx.checker.check_model(graph)
    onnx.save(graph, BUILD / "pothole-web.onnx")


if __name__ == "__main__":
    export()
