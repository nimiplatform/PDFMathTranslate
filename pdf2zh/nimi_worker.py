"""Single document worker. The protected host supplies model results over stdio."""

from __future__ import annotations

import base64
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path
from string import Template
from threading import Lock

from PIL import Image
from pymupdf import Document, Rect


class HostCalls:
    def __init__(self, output, source):
        self.output = output
        self.source = source
        self.lock = Lock()

    def call(self, operation, payload):
        with self.lock:
            self.output.write(
                json.dumps({"operation": operation, **payload}, ensure_ascii=False)
                + "\n"
            )
            self.output.flush()
            response = json.loads(self.source.readline())
        if "error" in response:
            raise RuntimeError(response["error"])
        return response["result"]


def encoded_image(image):
    import io

    data = io.BytesIO()
    image.save(data, format="PNG")
    return base64.b64encode(data.getvalue()).decode("ascii")


def document_regions(calls, page):
    import numpy as np

    result = calls.call("page.layout", {"png": encoded_image(page)})
    width, height = page.size
    if (result["width"], result["height"]) != (width, height):
        raise ValueError("Layout result dimensions differ from the submitted page")
    names, boxes = {}, []
    for i, region in enumerate(result["regions"]):
        name = region["role"].removeprefix("DOCUMENT_REGION_ROLE_").lower()
        names[i] = {"isolated_formula": "isolate_formula", "text": "plain text"}.get(
            name, name
        )
        b = region["box"]
        boxes.append(
            np.array(
                [
                    b["x1"] * width,
                    b["y1"] * height,
                    b["x2"] * width,
                    b["y2"] * height,
                    region["confidence"],
                    i,
                ]
            )
        )
    return names, boxes


class NimiLayout:
    stride = 32

    def __init__(self, calls):
        self.calls = calls

    def predict(self, image, **_kwargs):
        import numpy as np
        from pdf2zh.doclayout import YoloResult

        page = Image.fromarray(image[:, :, ::-1])
        names, boxes = document_regions(self.calls, page)
        return [YoloResult(boxes, names)]

    def recognize(self, page, language):
        pix = page.get_pixmap(dpi=300, alpha=False, annots=False)
        result = self.calls.call(
            "page.ocr",
            {
                "png": base64.b64encode(pix.tobytes("png")).decode("ascii"),
                "language": language,
            },
        )
        if (result["width"], result["height"]) != (pix.width, pix.height):
            raise ValueError("OCR result dimensions differ from the submitted page")
        words = []
        for index, word in enumerate(result["words"]):
            box = word["box"]
            bounds = Rect(
                box["x1"] * page.rect.width,
                box["y1"] * page.rect.height,
                box["x2"] * page.rect.width,
                box["y2"] * page.rect.height,
            )
            bounds *= page.derotation_matrix
            words.append(
                (*bounds, word["text"], word["blockIndex"], word["lineIndex"], index)
            )
        return words


def require_text_pdf(source):
    """External requests have no permission to launch layout or OCR models."""
    with Document(source) as document:
        if document.needs_pass or not len(document):
            raise ValueError("Select an unlocked text PDF.")
        text = False
        for page in document:
            if page.get_text().strip():
                text = True
            elif page.get_image_info():
                raise ValueError("Image-only page. Use the desktop OCR workflow.")
        if not text:
            raise ValueError("The PDF contains no selectable text.")


def run(request, calls):
    from pdf2zh.converter_docx import convert_to_pdf, is_convertible
    from pdf2zh.high_level import translate_stream
    from pdf2zh.translator import BaseTranslator

    class NimiTranslator(BaseTranslator):
        name = "nimi"

        def do_translate(self, text):
            prompt = self.prompt(text, template)[0]["content"]
            result = calls.call("paragraph.translate", {"prompt": prompt})
            if not isinstance(result, str) or not result.strip():
                raise ValueError("The translation model returned no paragraph")
            markers = r"\{v\d+\}"
            if Counter(re.findall(markers, text)) != Counter(
                re.findall(markers, result)
            ):
                raise ValueError(
                    "The translation model changed an inline formula placeholder"
                )
            return result

    source = Path(request["source"])
    output = Path(request["output"])
    options = request["options"]
    template = Template(options["prompt"]) if options.get("prompt") else None
    # Disable cross-request cache reuse unless the host supplied an immutable
    # selection identity. Per-job state remains in the account's workspace.
    cache_id = request.get("cacheIdentity")
    translator = NimiTranslator(
        options["sourceLanguage"],
        options["targetLanguage"],
        cache_id,
        ignore_cache=options.get("ignoreCache", False) or not cache_id,
    )
    translator.add_cache_impact_parameters("prompt", options.get("prompt", ""))
    layout = NimiLayout(calls)
    converted = None
    try:
        if is_convertible(str(source)):
            converted = Path(convert_to_pdf(str(source)))
        mono, dual = translate_stream(
            (converted or source).read_bytes(),
            pages=options.get("pages"),
            lang_in=options["sourceLanguage"],
            lang_out=options["targetLanguage"],
            model=layout,
            translator=translator,
            recognize_page=layout.recognize,
            thread=options.get("threads", 4),
            vfont=options.get("formulaFont", ""),
            vchar=options.get("formulaCharacters", ""),
            ultrafast=options["mode"] == "ultrafast",
            skip_subset_fonts=options.get("skipSubsetFonts", False),
            font_path=request.get("fontPath"),
        )
        (output / "mono.pdf").write_bytes(mono)
        (output / "dual.pdf").write_bytes(dual)
    finally:
        if converted is not None:
            converted.unlink(missing_ok=True)
            converted.parent.rmdir()


def main():
    # Library progress and logging use stderr. Keep exactly one UTF-8 JSON
    # channel even when the originating Windows shell has a legacy code page.
    sys.stdin.reconfigure(encoding="utf-8")
    wire = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", newline="\n")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    try:
        request = json.loads(sys.stdin.readline())
        calls = HostCalls(wire, sys.stdin)
        mode = request["options"]["mode"]
        if request.get("requireText"):
            require_text_pdf(request["source"])
        if mode == "precise":
            from pdf2zh.nimi_precise import run_precise

            run_precise(request, calls)
        elif mode in {"fast", "ultrafast"}:
            run(request, calls)
        else:
            raise ValueError("Unknown translation kernel")
        wire.write('{"completed":true}\n')
    finally:
        wire.close()


if __name__ == "__main__":
    main()
