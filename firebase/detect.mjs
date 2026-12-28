// Browser inference for the single-class, 640px YOLOv8 export.
import * as ort from "./runtime/ort.wasm.min.mjs";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("./runtime/", import.meta.url).href;
ort.env.wasm.proxy = typeof Worker !== "undefined";

const size = 640;
let sessionPromise;

function overlap(a, b) {
    const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const area = r => (r.x2 - r.x1) * (r.y2 - r.y1);
    const intersection = width * height;
    return intersection / (area(a) + area(b) - intersection);
}

function decode(output, width, height, dx, dy, scale) {
    // [batch, center-x / center-y / width / height / class score, anchors]
    const { data, dims } = output;
    const count = dims[2];
    if (dims[1] !== 5 || !count) throw new Error("Unexpected YOLO output shape.");
    const candidates = [];
    const x = value => Math.max(0, Math.min(width, (value - dx) / scale));
    const y = value => Math.max(0, Math.min(height, (value - dy) / scale));
    for (let i = 0; i < count; ++i) {
        const score = data[i + 4 * count];
        if (!(score > 0.5)) continue;
        const cx = data[i], cy = data[i + count];
        const hw = data[i + 2 * count] / 2, hh = data[i + 3 * count] / 2;
        const bbox = { x1: x(cx - hw), y1: y(cy - hh), x2: x(cx + hw), y2: y(cy + hh) };
        if (bbox.x2 > bbox.x1 && bbox.y2 > bbox.y1) {
            candidates.push({ class_name: "pothole", confidence: Math.round(score * 10000) / 100, bbox });
        }
    }
    const kept = [];
    for (const d of candidates.sort((a, b) => b.confidence - a.confidence)) {
        if (!kept.some(other => overlap(d.bbox, other.bbox) > 0.45)) kept.push(d);
        if (kept.length === 300) break;
    }
    return kept;
}

async function infer(session, source) {
    const width = source.videoWidth || source.width, height = source.videoHeight || source.height;
    const scale = Math.min(size / width, size / height);
    const w = Math.round(width * scale), h = Math.round(height * scale);
    const dx = Math.floor((size - w) / 2), dy = Math.floor((size - h) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#727272";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(source, dx, dy, w, h);
    const pixels = ctx.getImageData(0, 0, size, size).data;
    const plane = size * size, input = new Float32Array(plane * 3);
    for (let i = 0; i < plane; ++i) {
        input[i] = pixels[i * 4] / 255;
        input[plane + i] = pixels[i * 4 + 1] / 255;
        input[2 * plane + i] = pixels[i * 4 + 2] / 255;
    }
    const tensor = new ort.Tensor("float32", input, [1, 3, size, size]);
    const result = await session.run({ [session.inputNames[0]]: tensor });
    return decode(result[session.outputNames[0]], width, height, dx, dy, scale);
}

function annotate(source, detections) {
    const canvas = document.createElement("canvas");
    const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
    const scale = Math.min(1, 1800 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#ed2929";
    ctx.lineWidth = 3;
    ctx.font = "bold 15px sans-serif";
    for (const { bbox, confidence } of detections) {
        const x = bbox.x1 * scale, y = bbox.y1 * scale;
        ctx.strokeRect(x, y, (bbox.x2 - bbox.x1) * scale, (bbox.y2 - bbox.y1) * scale);
        const label = `Pothole ${Math.round(confidence)}%`;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillRect(x, Math.max(0, y - 21), ctx.measureText(label).width + 8, 21);
        ctx.fillStyle = "white";
        ctx.fillText(label, x + 4, Math.max(16, y - 5));
    }
    return canvas.toDataURL("image/jpeg", 0.9);
}

function waitFor(video, event) {
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            clearTimeout(timer);
            video.removeEventListener(event, ready);
            video.removeEventListener("error", fail);
        };
        const ready = () => { cleanup(); resolve(); };
        const fail = () => { cleanup(); reject(new Error("Cannot decode this video. Try an MP4 or WebM clip.")); };
        const timer = setTimeout(fail, 15000);
        video.addEventListener(event, ready);
        video.addEventListener("error", fail);
    });
}

export async function detect(file, video, live) {
    if (file.size > (video ? 100 : 10) * 1024 * 1024) {
        throw new Error(video ? "Choose a video under 100 MB." : "Choose an image under 10 MB.");
    }
    const progress = text => {
        document.getElementById(live ? "liveStatus" : "loadingText").textContent = text;
    };
    if (!sessionPromise) {
        progress("Loading YOLO and the browser runtime (about 34 MB on first use)…");
        sessionPromise = ort.InferenceSession.create("./runtime/pothole-web.onnx", {
            executionProviders: ["wasm"]
        }).catch(error => { sessionPromise = null; throw error; });
    }
    const session = await sessionPromise;
    const start = performance.now();
    progress(live ? "Live detection running on this device." : "Analyzing on this device…");
    let preview, detections = [], best = 0;
    if (video) {
        const player = document.createElement("video");
        player.muted = true;
        player.playsInline = true;
        player.preload = "auto";
        const url = URL.createObjectURL(file);
        try {
            const ready = waitFor(player, "loadeddata");
            player.src = url;
            await ready;
            if (!Number.isFinite(player.duration) || player.duration > 120) {
                throw new Error("Choose a clip up to two minutes long with a known duration.");
            }
            for (let sec = 0; sec < player.duration; ++sec) {
                if (sec) {
                    const ready = waitFor(player, "seeked");
                    player.currentTime = sec;
                    await ready;
                }
                progress(`Analyzing frame ${sec + 1} of ${Math.ceil(player.duration)}…`);
                const frame = await infer(session, player);
                if (!preview || frame[0]?.confidence > best) {
                    preview = annotate(player, frame);
                    best = frame[0]?.confidence || 0;
                }
                for (const d of frame) detections.push({ ...d, timestamp_ms: sec * 1000 });
            }
        } finally {
            player.removeAttribute("src");
            player.load();
            URL.revokeObjectURL(url);
        }
    } else {
        const bitmap = await createImageBitmap(file);
        try {
            detections = await infer(session, bitmap);
            best = detections[0]?.confidence || 0;
            if (!live) preview = annotate(bitmap, detections);
        } finally { bitmap.close(); }
    }
    return {
        success: true, model: "YOLOv8 · on device", media_type: video ? "video" : "image",
        detections, pothole_count: detections.length, max_confidence: best || null,
        annotated_media: preview, inference_time_ms: Math.round(performance.now() - start)
    };
}
