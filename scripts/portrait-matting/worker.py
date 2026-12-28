#!/usr/bin/env python3
"""Bounded local portrait matting sidecar for 墨境 InkScene.

Protocol (one request per process):
  stdin  -> {"imageDataUrl": "data:image/...;base64,...", "guideGeometry": {...}?}
  stdout -> {"ok": true, "imageDataUrl": "data:image/png;base64,...", "geometry": {...}}
         or {"ok": false, "error": {"code": "...", "message": "..."}}

The renderer never chooses filesystem paths. The main process supplies --model
(and only the main process spawns this file). No network access is performed:
rembg is given an existing local model path.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import io
import json
import math
import os
import sys
from typing import Any, Optional

MAX_STDIN_BYTES = 50 * 1024 * 1024
MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_SOURCE_PIXELS = 40_000_000
MAX_SOURCE_DIMENSION = 12_000
OUTPUT_LONG_EDGE = 1280
MAX_OUTPUT_PIXELS = 8_000_000
MAX_OUTPUT_BYTES = 32 * 1024 * 1024
BORDER_RATIO = 0.04


class MattingRejected(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _error(code: str, message: str) -> dict[str, Any]:
    return {"ok": False, "error": {"code": code, "message": message}}


def _limit_text(value: Any, limit: int = 400) -> str:
    text = str(value or "").replace("\x00", "").strip()
    return text[:limit]


def _decode_data_url(value: Any) -> tuple[bytes, str]:
    if not isinstance(value, str) or not value.startswith("data:image/"):
        raise MattingRejected("invalid_input", "输入不是有效的图片 data URL。")
    try:
        header, payload = value.split(",", 1)
        mime = header[5:].split(";", 1)[0].lower()
        if ";base64" not in header or mime not in ("image/png", "image/jpeg", "image/webp"):
            raise MattingRejected("invalid_input", "仅支持 PNG/JPEG/WebP 图片。")
        if len(payload) > int(MAX_IMAGE_BYTES * 1.5):
            raise MattingRejected("image_too_large", "输入图片超过 32MB 限制。")
        data = base64.b64decode(payload, validate=True)
    except MattingRejected:
        raise
    except Exception:
        raise MattingRejected("invalid_input", "图片 data URL 无法解码。")
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise MattingRejected("image_too_large", "输入图片超过 32MB 限制。")
    expected = {
        "image/png": b"\x89PNG\r\n\x1a\n",
        "image/jpeg": b"\xff\xd8\xff",
        "image/webp": b"RIFF",
    }[mime]
    if not data.startswith(expected):
        raise MattingRejected("invalid_input", "图片内容与声明的格式不一致。")
    if mime == "image/webp" and data[8:12] != b"WEBP":
        raise MattingRejected("invalid_input", "WebP 图片内容无效。")
    return data, mime


def decode_image(data: bytes):
    from PIL import Image, ImageOps

    try:
        Image.MAX_IMAGE_PIXELS = MAX_SOURCE_PIXELS
        with Image.open(io.BytesIO(data)) as opened:
            width, height = opened.size
            if width <= 0 or height <= 0:
                raise MattingRejected("invalid_image", "图片尺寸无效。")
            if width > MAX_SOURCE_DIMENSION or height > MAX_SOURCE_DIMENSION:
                raise MattingRejected("image_too_large", "图片单边超过安全上限。")
            if width * height > MAX_SOURCE_PIXELS:
                raise MattingRejected("image_too_large", "图片像素数超过安全上限。")
            if opened.format not in ("PNG", "JPEG", "WEBP"):
                raise MattingRejected("invalid_image", "图片格式不受支持。")
            image = ImageOps.exif_transpose(opened).convert("RGB")
            image.load()
            return image
    except MattingRejected:
        raise
    except Image.DecompressionBombError:
        raise MattingRejected("image_too_large", "图片像素数超过安全上限。")
    except Exception:
        raise MattingRejected("invalid_image", "图片无法解码或已损坏。")


def _validated_model_path(model_path: Any) -> str:
    """Resolve exactly the file supplied by the main process, never a cache/download."""
    if not isinstance(model_path, str) or not model_path:
        raise MattingRejected("model_missing", "未提供本地抠像模型路径。")
    resolved = os.path.realpath(os.path.abspath(model_path))
    if not os.path.isfile(resolved):
        raise MattingRejected(
            "model_missing",
            "本地抠像模型文件不存在，请先运行“准备本地抠像.cmd”修复运行环境。",
        )
    return resolved


def load_session(model_path: str):
    """Create a CPU-only BiRefNet-portrait session bound to the supplied file.

    rembg 2.0.87's `BiRefNetSessionPortrait.download_models` ignores
    `model_path` and may silently use a user-home cache or *download* ~973 MB.
    The local subclass replaces that resolver so the already-verified managed
    file is the only model this process can ever open.
    """
    actual = _validated_model_path(model_path)
    try:
        import onnxruntime as ort
        from rembg.sessions.birefnet_portrait import BiRefNetSessionPortrait

        class LocalBiRefNetPortraitSession(BiRefNetSessionPortrait):
            @classmethod
            def download_models(cls, *args, **kwargs):
                supplied = _validated_model_path(kwargs.get("model_path"))
                if supplied != actual:
                    raise MattingRejected("model_missing", "本地抠像模型路径不一致。")
                return supplied

        options = ort.SessionOptions()
        # CPU only, bounded threads so matting never starves ComfyUI/user apps.
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
        options.inter_op_num_threads = 1
        return LocalBiRefNetPortraitSession(
            "birefnet-portrait",
            options,
            model_path=actual,
            providers=["CPUExecutionProvider"],
        )
    except MattingRejected:
        raise
    except Exception:
        raise MattingRejected(
            "runtime_unavailable",
            "本地抠像运行环境不可用，请先运行“准备本地抠像.cmd”修复后重试。",
        )


def validate_geometry(value: Any) -> Optional[dict[str, Any]]:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise MattingRejected("invalid_geometry", "参考构图参数无效。")
    keys = (
        "sourceWidth", "sourceHeight", "canvasWidth", "canvasHeight",
        "contentLeft", "contentTop", "contentWidth", "contentHeight",
    )
    try:
        numbers = {key: float(value[key]) for key in keys}
    except (KeyError, TypeError, ValueError):
        raise MattingRejected("invalid_geometry", "参考构图参数不完整。")
    if not all(math.isfinite(item) for item in numbers.values()):
        raise MattingRejected("invalid_geometry", "参考构图参数包含非法数值。")
    if numbers["canvasWidth"] < 1 or numbers["canvasHeight"] < 1:
        raise MattingRejected("invalid_geometry", "参考画布尺寸无效。")
    for key in ("contentLeft", "contentTop", "contentWidth", "contentHeight"):
        if not 0 <= numbers[key] <= 1:
            raise MattingRejected("invalid_geometry", "参考构图比例超出范围。")
    if numbers["contentLeft"] + numbers["contentWidth"] > 1.0001:
        raise MattingRejected("invalid_geometry", "参考构图宽度超出画布。")
    if numbers["contentTop"] + numbers["contentHeight"] > 1.0001:
        raise MattingRejected("invalid_geometry", "参考构图高度超出画布。")
    return {key: (int(round(val)) if key in ("sourceWidth", "sourceHeight", "canvasWidth", "canvasHeight") else val) for key, val in numbers.items()}


def _border_indices(height: int, width: int) -> tuple[int, int, int, int]:
    band_x = max(2, int(round(width * BORDER_RATIO)))
    band_y = max(2, int(round(height * BORDER_RATIO)))
    return band_x, band_y, max(1, width - band_x), max(1, height - band_y)


def validate_mask(mask) -> tuple[int, int, int, int]:
    """Reject empty/opaque/degenerate source masks.

    A legitimate waist-up portrait may touch the bottom/left/right source edge
    (the crop ends at the waist). Only a mask with almost no transparent
    background is treated as an unremoved rectangle. Safe transparent margins
    are enforced later on the composed output canvas.
    """
    import numpy as np

    alpha = np.nan_to_num(np.asarray(mask, dtype=np.float32), nan=0.0, posinf=255.0, neginf=0.0)
    alpha = np.clip(alpha, 0.0, 255.0)
    if alpha.ndim != 2 or alpha.shape[0] < 8 or alpha.shape[1] < 8:
        raise MattingRejected("degenerate_mask", "抠像蒙版尺寸异常。")
    height, width = alpha.shape
    foreground_ratio = float(np.mean(alpha > 16.0))
    transparent_ratio = float(np.mean(alpha < 16.0))
    if foreground_ratio < 0.03:
        raise MattingRejected("empty_mask", "未检测到可用的角色前景，已拒绝采用。")
    if transparent_ratio < 0.02 or foreground_ratio > 0.97:
        raise MattingRejected("opaque_border", "抠像结果仍是不透明矩形，已拒绝采用。")
    strong_ratio = float(np.mean(alpha > 200.0))
    if strong_ratio < 0.015:
        raise MattingRejected("degenerate_mask", "抠像前景过弱或退化为空图。")
    if float(np.max(alpha)) < 200.0:
        raise MattingRejected("degenerate_mask", "抠像结果没有可靠不透明区域。")
    if 0.02 < foreground_ratio < 0.9:
        partial_ratio = float(np.mean((alpha > 12.0) & (alpha < 243.0)))
        if partial_ratio < 1e-5:
            raise MattingRejected("degenerate_mask", "抠像边缘缺少有效透明度。")
    ys, xs = np.where(alpha > 12.0)
    if len(xs) == 0:
        raise MattingRejected("empty_mask", "未检测到可用的角色前景，已拒绝采用。")
    bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    box_width = bbox[2] - bbox[0]
    box_height = bbox[3] - bbox[1]
    if box_width < 8 or box_height < 8:
        raise MattingRejected("degenerate_mask", "抠像前景边界异常，已拒绝采用。")
    return bbox


def _decontaminate_white(rgb, alpha):
    """Remove white-background spill only at semi-transparent edges."""
    import numpy as np

    rgb = np.asarray(rgb, dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32)[..., None] / 255.0
    edge = (a[..., 0] > 0.02) & (a[..., 0] < 0.985)
    # Near-white pixels at a soft edge are white hair/clothes, not spill: keep
    # them untouched so semantic white foreground is never erased/darkened.
    near_white = np.all(rgb >= 240.0, axis=2, keepdims=True)
    safe = np.maximum(a, 0.14)
    estimate = (rgb - 255.0 * (1.0 - a)) / safe
    estimate = np.clip(estimate, 0.0, 255.0)
    return np.where(edge[..., None] & ~near_white, estimate, rgb).astype(np.uint8)


def _feather(alpha):
    from PIL import Image, ImageFilter
    import numpy as np

    alpha_image = Image.fromarray(np.asarray(alpha, dtype=np.uint8), mode="L")
    radius = 0.75 if min(alpha_image.size) >= 64 else 0.35
    soft = np.asarray(alpha_image.filter(ImageFilter.GaussianBlur(radius=radius)), dtype=np.float32)
    # Keep fully opaque interior lossless; soften only the boundary transition.
    original = np.asarray(alpha, dtype=np.float32)
    result = np.where(original >= 248.0, original, soft)
    return np.clip(result, 0.0, 255.0).astype(np.uint8)


def _premultiplied_resize(rgb, alpha, size):
    from PIL import Image
    import numpy as np

    width, height = size
    rgb = np.asarray(rgb, dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32) / 255.0
    premul = np.empty_like(rgb, dtype=np.float32)
    for channel in range(3):
        premul[..., channel] = rgb[..., channel] * a
    premul_image = Image.fromarray(np.clip(premul, 0, 255).astype(np.uint8), mode="RGB")
    alpha_image = Image.fromarray(np.asarray(alpha, dtype=np.uint8), mode="L")
    premul_small = np.asarray(premul_image.resize((width, height), Image.Resampling.LANCZOS), dtype=np.float32)
    alpha_small = np.asarray(alpha_image.resize((width, height), Image.Resampling.LANCZOS), dtype=np.float32)
    a_small = alpha_small / 255.0
    result = np.zeros_like(premul_small)
    nontrivial = a_small > 1.0 / 255.0
    for channel in range(3):
        result[..., channel] = np.where(
            nontrivial,
            np.clip(premul_small[..., channel] / np.maximum(a_small, 1.0 / 255.0), 0, 255),
            0,
        )
    return result, alpha_small


def _output_canvas(guide: Optional[dict[str, Any]]) -> tuple[int, int]:
    if guide is None:
        height = OUTPUT_LONG_EDGE
        width = int(round(height * 0.75))
        return width, height
    width = int(guide["canvasWidth"])
    height = int(guide["canvasHeight"])
    long_edge = max(width, height)
    if long_edge > OUTPUT_LONG_EDGE:
        factor = OUTPUT_LONG_EDGE / float(long_edge)
        width = max(16, int(round(width * factor)))
        height = max(16, int(round(height * factor)))
    return width, height


def compose_portrait(rgb, mask, guide: Optional[dict[str, Any]] = None):
    """Compose an RGBA portrait on a transparent canvas and return (PNG bytes, geometry)."""
    import numpy as np
    from PIL import Image

    bbox = validate_mask(mask)
    alpha = _feather(mask)
    colors = _decontaminate_white(rgb, alpha)
    x0, y0, x1, y1 = bbox
    crop_rgb = colors[y0:y1, x0:x1]
    crop_alpha = alpha[y0:y1, x0:x1]
    source_height, source_width = alpha.shape
    box_width = x1 - x0
    box_height = y1 - y0
    if box_width < 8 or box_height < 8:
        raise MattingRejected("degenerate_mask", "抠像前景尺寸过小。")

    canvas_w, canvas_h = _output_canvas(guide)
    # Guarantee a transparent inset before scaling: guide values cannot force
    # the subject onto the canvas edge.
    margin_x = max(2, int(round(canvas_w * 0.02)))
    margin_y = max(2, int(round(canvas_h * 0.02)))
    avail_w = max(8, canvas_w - 2 * margin_x)
    avail_h = max(8, canvas_h - 2 * margin_y)
    if guide is not None:
        target_w = max(8, int(round(canvas_w * guide["contentWidth"])))
        target_h = max(8, int(round(canvas_h * guide["contentHeight"])))
        target_w = min(target_w, avail_w)
        target_h = min(target_h, avail_h)
        scale = min(target_h / float(box_height), target_w / float(box_width))
    else:
        target_h = max(8, int(round(avail_h * 0.94)))
        target_w = max(8, int(round(avail_w * 0.96)))
        scale = min(target_h / float(box_height), target_w / float(box_width))

    out_w = max(8, int(round(box_width * scale)))
    out_h = max(8, int(round(box_height * scale)))
    out_w = min(out_w, avail_w)
    out_h = min(out_h, avail_h)
    scaled_rgb, scaled_alpha = _premultiplied_resize(crop_rgb, crop_alpha, (out_w, out_h))

    if guide is not None:
        content_left = guide["contentLeft"] * canvas_w
        content_width = guide["contentWidth"] * canvas_w
        content_top = guide["contentTop"] * canvas_h
        content_height = guide["contentHeight"] * canvas_h
        left = content_left + (content_width - out_w) / 2.0
        top = content_top + content_height - out_h
        left = max(float(margin_x), min(left, float(canvas_w - margin_x - out_w)))
        top = max(float(margin_y), min(top, float(canvas_h - margin_y - out_h)))
    else:
        left = margin_x + (avail_w - out_w) / 2.0
        top = max(float(margin_y), min(0.06 * canvas_h, float(canvas_h - margin_y - out_h)))

    paste_x = int(round(left))
    paste_y = int(round(top))
    out_rgb = np.zeros((canvas_h, canvas_w, 3), dtype=np.uint8)
    out_alpha = np.zeros((canvas_h, canvas_w), dtype=np.uint8)
    out_rgb[paste_y:paste_y + out_h, paste_x:paste_x + out_w] = np.clip(scaled_rgb, 0, 255).astype(np.uint8)
    out_alpha[paste_y:paste_y + out_h, paste_x:paste_x + out_w] = np.clip(scaled_alpha, 0, 255).astype(np.uint8)

    content = out_alpha > 12
    ys, xs = np.where(content)
    if len(xs) == 0:
        raise MattingRejected("degenerate_mask", "抠像合成后没有可见前景。")
    content_left = float(xs.min()) / float(canvas_w)
    content_top = float(ys.min()) / float(canvas_h)
    content_width = float(xs.max() + 1 - xs.min()) / float(canvas_w)
    content_height = float(ys.max() + 1 - ys.min()) / float(canvas_h)
    # Transparent OUTPUT border: padding is part of the delivered contract.
    band_x = max(1, int(round(canvas_w * 0.01)))
    band_y = max(1, int(round(canvas_h * 0.01)))
    output_border = np.concatenate([
        out_alpha[:band_y, :].reshape(-1),
        out_alpha[canvas_h - band_y:, :].reshape(-1),
        out_alpha[:, :band_x].reshape(-1),
        out_alpha[:, canvas_w - band_x:].reshape(-1),
    ])
    if output_border.size == 0 or float(np.mean(output_border < 16.0)) < 0.98:
        raise MattingRejected("unsafe_margin", "抠像输出缺少透明留边，已拒绝采用。")
    if content_top < 0.015:
        raise MattingRejected("unsafe_margin", "抠像结果头部留边不足，已拒绝采用。")
    if content_left < 0.015 or content_left + content_width > 0.985:
        raise MattingRejected("unsafe_margin", "抠像结果水平留边不足，已拒绝采用。")
    if content_height > 0.975:
        raise MattingRejected("unsafe_margin", "抠像结果纵向留边不足，已拒绝采用。")

    rgba = np.dstack([out_rgb, out_alpha])
    image = Image.fromarray(rgba, mode="RGBA")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    png = buffer.getvalue()
    if len(png) > MAX_OUTPUT_BYTES:
        raise MattingRejected("output_too_large", "抠像结果过大，无法安全返回。")
    geometry = {
        "sourceWidth": int(source_width),
        "sourceHeight": int(source_height),
        "canvasWidth": int(canvas_w),
        "canvasHeight": int(canvas_h),
        "contentLeft": round(content_left, 6),
        "contentTop": round(content_top, 6),
        "contentWidth": round(content_width, 6),
        "contentHeight": round(content_height, 6),
    }
    return png, geometry


def _run_rembg(image, session):
    from rembg import remove
    import numpy as np

    # rembg may log; stdout must remain machine-readable JSON only.
    with contextlib.redirect_stdout(io.StringIO()):
        result = remove(
            image,
            session=session,
            alpha_matting=False,
            post_process_mask=False,
        )
    if result.mode != "RGBA":
        result = result.convert("RGBA")
    alpha = np.asarray(result.getchannel("A"), dtype=np.uint8)
    return result.convert("RGB"), alpha


def process_request(request: Any, model_path: str) -> dict[str, Any]:
    import numpy as np

    if not isinstance(request, dict):
        raise MattingRejected("invalid_input", "抠像请求格式无效。")
    data, mime = _decode_data_url(request.get("imageDataUrl"))
    guide = validate_geometry(request.get("guideGeometry"))
    image = decode_image(data)
    session = load_session(model_path)
    rgb, alpha = _run_rembg(image, session)
    # Pillow can resize the RGBA mask/as RGB if rembg returned a different size; enforce.
    if alpha.shape[0] != image.height or alpha.shape[1] != image.width:
        raise MattingRejected("invalid_mask", "抠像蒙版尺寸与输入图片不一致。")
    if mime not in ("image/png", "image/jpeg", "image/webp"):
        raise MattingRejected("invalid_input", "不支持的图片格式。")
    png, geometry = compose_portrait(np.asarray(rgb), np.asarray(alpha), guide)
    return {
        "ok": True,
        "imageDataUrl": "data:image/png;base64," + base64.b64encode(png).decode("ascii"),
        "geometry": geometry,
    }


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--model", required=True)
    args, _ = parser.parse_known_args(argv)
    try:
        raw = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
        if len(raw) > MAX_STDIN_BYTES:
            raise MattingRejected("input_too_large", "抠像请求超过大小限制。")
        try:
            request = json.loads(raw.decode("utf-8"))
        except Exception:
            raise MattingRejected("invalid_input", "抠像请求不是合法 JSON。")
        result = process_request(request, args.model)
    except MattingRejected as error:
        result = _error(error.code, error.message)
    except Exception as error:
        result = _error("matting_failed", f"本地抠像失败：{_limit_text(error)}")
    encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write(encoded)
    sys.stdout.flush()
    return 0 if result.get("ok") is True else 1


if __name__ == "__main__":
    raise SystemExit(main())
