"""Focused unit tests for scripts/portrait-matting/worker.py.

No ONNX model is loaded and no network is used: the loader/runner dependencies
are replaced with in-process fakes. Run with the project runtime Python:

  .runtime/portrait-matting/Scripts/python.exe -I -m unittest discover -s tests/python -v
"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

import numpy as np
from PIL import Image

WORKER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "scripts", "portrait-matting"))
if WORKER_DIR not in sys.path:
    sys.path.insert(0, WORKER_DIR)

import worker  # noqa: E402


def png_bytes(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def data_url(image: Image.Image) -> str:
    return "data:image/png;base64," + base64.b64encode(png_bytes(image)).decode("ascii")


def waist_up_rgb(size=(200, 160)) -> Image.Image:
    width, height = size
    image = Image.new("RGB", size, (255, 255, 255))
    pixels = np.asarray(image).copy()
    # A large torso ending exactly at the bottom edge; shoulders/head inside.
    pixels[20:height, 40:width - 40] = (120, 90, 70)
    pixels[20:80, 80:width - 80] = (210, 190, 170)
    return Image.fromarray(pixels, mode="RGB")


def waist_up_mask(size=(200, 160)) -> np.ndarray:
    width, height = size
    alpha = np.zeros((height, width), dtype=np.uint8)
    alpha[20:height, 40:width - 40] = 255
    # Semi-transparent boundary so realistic masks expose partial alpha.
    alpha[18:22, 38:width - 38] = 96
    alpha[20:height, 38:42] = 96
    alpha[20:height, width - 42:width - 38] = 96
    return alpha


class MaskValidationTests(unittest.TestCase):
    def test_accepts_waist_up_torso_touching_bottom_edge(self):
        bbox = worker.validate_mask(waist_up_mask())
        self.assertEqual(bbox[3], 160, "bottom-touching foreground stays usable")
        self.assertLess(bbox[1], 40)

    def test_accepts_foreground_touching_left_and_bottom(self):
        alpha = np.zeros((160, 200), dtype=np.uint8)
        alpha[30:160, 0:150] = 255
        alpha[28:32, 0:150] = 90
        alpha[30:160, 0:4] = 90
        self.assertEqual(worker.validate_mask(alpha)[0], 0)

    def test_rejects_empty_mask(self):
        with self.assertRaises(worker.MattingRejected) as caught:
            worker.validate_mask(np.zeros((64, 64), dtype=np.uint8))
        self.assertIn(caught.exception.code, {"empty_mask"})

    def test_rejects_all_opaque_rectangle(self):
        with self.assertRaises(worker.MattingRejected) as caught:
            worker.validate_mask(np.full((64, 64), 255, dtype=np.uint8))
        self.assertEqual(caught.exception.code, "opaque_border")

    def test_rejects_hard_rectangle_without_any_transparency(self):
        alpha = np.zeros((64, 64), dtype=np.uint8)
        alpha[4:60, 4:60] = 255  # no partial edges
        with self.assertRaises(worker.MattingRejected) as caught:
            worker.validate_mask(alpha)
        self.assertIn(caught.exception.code, {"degenerate_mask", "opaque_border"})

    def test_rejects_degenerate_mask_dimensions(self):
        with self.assertRaises(worker.MattingRejected):
            worker.validate_mask(np.zeros((4, 64), dtype=np.uint8))


class CompositionTests(unittest.TestCase):
    def test_output_has_transparent_border_and_geometry_for_bottom_touching_source(self):
        rgb = np.asarray(waist_up_rgb(), dtype=np.uint8)
        mask = waist_up_mask()
        png, geometry = worker.compose_portrait(rgb, mask)
        result = Image.open(io.BytesIO(png))
        self.assertEqual(result.mode, "RGBA")
        alpha = np.asarray(result.getchannel("A"))
        self.assertTrue(np.all(alpha[0, :] < 16), "top output border must be transparent")
        self.assertTrue(np.all(alpha[:, 0] < 16), "left output border must be transparent")
        self.assertTrue(np.all(alpha[:, -1] < 16), "right output border must be transparent")
        self.assertTrue(np.all(alpha[-1, :] < 16), "bottom output border must be transparent")
        self.assertGreater(alpha.max(), 200)
        self.assertGreater(geometry["contentHeight"], 0.5)
        self.assertLess(geometry["contentTop"], 0.2)
        self.assertLessEqual(geometry["contentLeft"] + geometry["contentWidth"], 1.0)
        worker.validate_geometry(geometry)

    def test_guide_cannot_force_subject_onto_canvas_edge(self):
        rgb = np.asarray(waist_up_rgb(), dtype=np.uint8)
        guide = worker.validate_geometry({
            "sourceWidth": 200, "sourceHeight": 160,
            "canvasWidth": 300, "canvasHeight": 400,
            "contentLeft": 0.0, "contentTop": 0.0,
            "contentWidth": 1.0, "contentHeight": 1.0
        })
        png, _ = worker.compose_portrait(rgb, waist_up_mask(), guide)
        alpha = np.asarray(Image.open(io.BytesIO(png)).getchannel("A"))
        self.assertTrue(np.all(alpha[0, :] < 16))
        self.assertTrue(np.all(alpha[:, -1] < 16))
        self.assertTrue(np.all(alpha[-1, :] < 16))

    def test_white_hair_and_clothes_are_not_darkened_at_soft_edges(self):
        rgb = np.full((16, 16, 3), 255, dtype=np.uint8)  # white hair/clothes
        alpha = np.full((16, 16), 40, dtype=np.uint8)  # semi-transparent edge
        colors = worker._decontaminate_white(rgb, alpha)
        self.assertTrue(np.all(colors >= 240), "near-white foreground must be preserved")

    def test_colored_spill_is_cleaned_at_semi_transparent_edge(self):
        rgb = np.array([[[255, 255, 255]]], dtype=np.uint8).repeat(4, axis=0).repeat(4, axis=1)
        rgb[1, 1] = (180, 200, 240)
        alpha = np.full((4, 4), 120, dtype=np.uint8)
        colors = worker._decontaminate_white(rgb, alpha)
        self.assertLess(int(colors[1, 1, 0]), 255)

    def test_output_byte_limit_is_enforced(self):
        rgb = np.asarray(waist_up_rgb(), dtype=np.uint8)
        with mock.patch.object(worker, "MAX_OUTPUT_BYTES", 64):
            with self.assertRaises(worker.MattingRejected) as caught:
                worker.compose_portrait(rgb, waist_up_mask())
        self.assertEqual(caught.exception.code, "output_too_large")


class DecodeTests(unittest.TestCase):
    def test_rejects_non_data_url_and_bad_base64(self):
        for value in (None, "http://x/y.png", "data:image/png;base64,not base64!"):
            with self.assertRaises(worker.MattingRejected):
                worker._decode_data_url(value)

    def test_rejects_mime_mismatch(self):
        data = png_bytes(Image.new("RGB", (1, 1), (0, 0, 0)))
        with self.assertRaises(worker.MattingRejected):
            worker._decode_data_url("data:image/jpeg;base64," + base64.b64encode(data).decode())

    def test_enforces_pixel_and_dimension_limits(self):
        data = png_bytes(Image.new("RGB", (16, 16)))
        with mock.patch.object(worker, "MAX_SOURCE_DIMENSION", 8):
            with self.assertRaises(worker.MattingRejected) as caught:
                worker.decode_image(data)
            self.assertEqual(caught.exception.code, "image_too_large")
        with mock.patch.object(worker, "MAX_SOURCE_PIXELS", 4), mock.patch.object(worker, "MAX_SOURCE_DIMENSION", 100):
            with self.assertRaises(worker.MattingRejected) as caught:
                worker.decode_image(data)
            self.assertEqual(caught.exception.code, "image_too_large")

    def test_exif_orientation_is_applied(self):
        image = Image.new("RGB", (10, 4), (1, 2, 3))
        exif = image.getexif()
        exif[274] = 6
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", exif=exif.tobytes())
        decoded = worker.decode_image(buffer.getvalue())
        self.assertEqual(decoded.size, (4, 10))


class LoaderTests(unittest.TestCase):
    def _fake_modules(self, observed):
        class FakeSessionOptions:
            def __init__(self):
                self.intra_op_num_threads = 0
                self.inter_op_num_threads = 0
                self.execution_mode = None

        class FakeExecutionMode:
            ORT_SEQUENTIAL = 1

        fake_ort = types.ModuleType("onnxruntime")
        fake_ort.SessionOptions = FakeSessionOptions
        fake_ort.ExecutionMode = FakeExecutionMode

        class FakeBiRefNetPortrait:
            def __init__(self, model_name, sess_opts, *args, **kwargs):
                observed.append(kwargs)
                self.model_name = model_name
                self.sess_opts = sess_opts
                self.model_path = type(self).download_models(*args, **kwargs)

            @classmethod
            def download_models(cls, *args, **kwargs):  # pragma: no cover - must be overridden
                raise AssertionError("worker must override download_models")

        fake_rembg = types.ModuleType("rembg")
        fake_rembg.__path__ = []
        fake_sessions = types.ModuleType("rembg.sessions")
        fake_sessions.__path__ = []
        fake_birefnet = types.ModuleType("rembg.sessions.birefnet_portrait")
        fake_birefnet.BiRefNetSessionPortrait = FakeBiRefNetPortrait
        return {
            "onnxruntime": fake_ort,
            "rembg": fake_rembg,
            "rembg.sessions": fake_sessions,
            "rembg.sessions.birefnet_portrait": fake_birefnet,
        }

    def test_uses_supplied_model_and_calls_no_downloader_even_with_empty_caches(self):
        observed: list[dict] = []
        with tempfile.TemporaryDirectory() as tmp:
            model_path = os.path.join(tmp, "birefnet-portrait.onnx")
            with open(model_path, "wb") as handle:
                handle.write(b"fixture-model-bytes")
            empty_home = os.path.join(tmp, "empty-home")
            os.mkdir(empty_home)
            with mock.patch.dict(sys.modules, self._fake_modules(observed)), \
                    mock.patch.dict(os.environ, {
                        "HOME": empty_home,
                        "USERPROFILE": empty_home,
                        "U2NET_HOME": empty_home,
                        "REMBG_HOME": empty_home,
                        "XDG_DATA_HOME": empty_home,
                    }), \
                    mock.patch("pooch.retrieve") as retrieve:
                session = worker.load_session(model_path)
        retrieve.assert_not_called()
        self.assertEqual(session.model_path, os.path.realpath(model_path))
        self.assertEqual(session.model_name, "birefnet-portrait")
        self.assertEqual(session.sess_opts.inter_op_num_threads, 1)
        self.assertGreaterEqual(session.sess_opts.intra_op_num_threads, 1)
        self.assertLessEqual(session.sess_opts.intra_op_num_threads, 4)
        self.assertEqual(observed[0].get("providers"), ["CPUExecutionProvider"])

    def test_missing_model_is_rejected_before_importing_runtime(self):
        with self.assertRaises(worker.MattingRejected) as caught:
            worker.load_session(os.path.join(tempfile.gettempdir(), "does-not-exist.onnx"))
        self.assertEqual(caught.exception.code, "model_missing")


class RequestTests(unittest.TestCase):
    def test_process_request_returns_rgba_png_and_valid_geometry(self):
        source = waist_up_rgb()

        class FakeSession:
            pass

        def fake_run_rembg(image, session):
            alpha = waist_up_mask()
            return np.asarray(image, dtype=np.uint8), alpha

        request = {"imageDataUrl": data_url(source)}
        with mock.patch.object(worker, "load_session", return_value=FakeSession()), \
                mock.patch.object(worker, "_run_rembg", side_effect=fake_run_rembg):
            result = worker.process_request(request, "managed.onnx")
        self.assertTrue(result["ok"])
        self.assertTrue(result["imageDataUrl"].startswith("data:image/png;base64,"))
        worker.validate_geometry(result["geometry"])
        output = Image.open(io.BytesIO(base64.b64decode(result["imageDataUrl"].split(",", 1)[1])))
        alpha = np.asarray(output.getchannel("A"))
        self.assertTrue(np.all(alpha[0, :] < 16))
        self.assertGreater(int(alpha.max()), 200)

    def test_process_request_rejects_invalid_geometry(self):
        request = {
            "imageDataUrl": data_url(waist_up_rgb()),
            "guideGeometry": {"canvasWidth": 0}
        }
        with self.assertRaises(worker.MattingRejected) as caught:
            worker.process_request(request, "managed.onnx")
        self.assertEqual(caught.exception.code, "invalid_geometry")

    def test_main_writes_only_bounded_json_to_stdout(self):
        request = json.dumps({"imageDataUrl": data_url(waist_up_rgb())})
        stdout = io.StringIO()
        with mock.patch("sys.stdin", mock.Mock(buffer=io.BytesIO(request.encode("utf-8")))), \
                mock.patch("sys.stdout", stdout), \
                mock.patch.object(worker, "load_session", return_value=object()), \
                mock.patch.object(worker, "_run_rembg",
                                  side_effect=lambda image, session: (np.asarray(image, dtype=np.uint8), waist_up_mask())):
            code = worker.main(["--model", "managed.onnx"])
        self.assertEqual(code, 0)
        parsed = json.loads(stdout.getvalue())
        self.assertTrue(parsed["ok"])
        self.assertNotIn("file:///", stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
