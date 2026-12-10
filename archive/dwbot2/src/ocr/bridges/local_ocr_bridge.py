#!/usr/bin/env python3
"""DWBOT local OCR bridge. Reads one JSON request from stdin and writes one JSON response to stdout."""
import contextlib
import json
import sys
import time


def json_safe(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    tolist = getattr(value, "tolist", None)
    if callable(tolist):
        return json_safe(tolist())
    return str(value)


def normalize_openocr(results):
    normalized = []
    for item in results:
        if isinstance(item, str) and "\t" in item:
            image_name, raw = item.split("\t", 1)
            try:
                normalized.append({"image": image_name, "result": json.loads(raw)})
            except Exception:
                normalized.append({"image": image_name, "prunedResult": raw})
        else:
            normalized.append(json_safe(item))
    return normalized


def run_paddle(request):
    from paddleocr import PaddleOCR

    settings = request["settings"]
    options = {
        "text_detection_model_dir": settings["textDetectionModelDir"],
        "text_recognition_model_dir": settings["textRecognitionModelDir"],
        "use_doc_orientation_classify": False,
        "use_doc_unwarping": False,
        "use_textline_orientation": False,
        "device": settings.get("device", "cpu"),
    }
    if settings.get("textDetectionModelName"):
        options["text_detection_model_name"] = settings["textDetectionModelName"]
    if settings.get("textRecognitionModelName"):
        options["text_recognition_model_name"] = settings["textRecognitionModelName"]
    started = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        engine = PaddleOCR(**options)
        results = engine.predict(input=request["imagePath"])
    payload = []
    for item in results:
        result_json = getattr(item, "json", None)
        if callable(result_json):
            result_json = result_json()
        payload.append(json_safe(result_json if result_json is not None else item))
    return {"results": payload, "elapsedMs": int((time.perf_counter() - started) * 1000)}


def run_openocr(request):
    from openocr import OpenOCR

    settings = request["settings"]
    options = {
        "task": "ocr",
        "mode": settings.get("mode", "mobile"),
        "backend": settings.get("backend", "onnx"),
        "auto_download": False,
        "use_gpu": "false",
    }
    if settings.get("onnxDetModelPath"):
        options["onnx_det_model_path"] = settings["onnxDetModelPath"]
    if settings.get("onnxRecModelPath"):
        options["onnx_rec_model_path"] = settings["onnxRecModelPath"]
    started = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        engine = OpenOCR(**options)
        results, time_dicts = engine(image_path=request["imagePath"], is_visualize=False)
    return {"results": normalize_openocr(results), "timings": json_safe(time_dicts),
            "elapsedMs": int((time.perf_counter() - started) * 1000)}


def main():
    request = json.load(sys.stdin)
    reader = request.get("reader")
    if reader == "paddleocr":
        result = run_paddle(request)
    elif reader == "openocr":
        result = run_openocr(request)
    else:
        raise ValueError("Unsupported local OCR reader")
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    sys.stdout.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.stderr.write(type(error).__name__ + "\n")
        sys.stderr.flush()
        raise SystemExit(2)
