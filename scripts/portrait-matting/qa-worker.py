"""Offline smoke fixture for the desktop test harness only."""
import base64
import io
import json
import sys
from PIL import Image

request = json.load(sys.stdin)
original = Image.open(io.BytesIO(base64.b64decode(request["imageDataUrl"].split(",")[1])))
canvas = Image.new("RGBA", (64, 96))
canvas.paste((62, 123, 101, 255), (8, 6, 56, 90))
output = io.BytesIO()
canvas.save(output, "PNG")
print(json.dumps({
    "ok": True, "imageDataUrl": "data:image/png;base64," + base64.b64encode(output.getvalue()).decode(),
    "geometry": {"sourceWidth": original.width, "sourceHeight": original.height,
                 "canvasWidth": 64, "canvasHeight": 96, "contentLeft": 0.125, "contentTop": 0.0625,
                 "contentWidth": 0.75, "contentHeight": 0.875}
}))
