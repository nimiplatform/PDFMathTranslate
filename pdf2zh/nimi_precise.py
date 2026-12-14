"""BabelDOC v2 kernel used by the upstream precise mode."""

import asyncio
from pathlib import Path
from shutil import copyfile
from string import Template

import numpy as np
from babeldoc.docvision.base_doclayout import YoloResult
from babeldoc.format.pdf.document_il.utils.mupdf_helper import get_no_rotation_img
from babeldoc.format.pdf.high_level import async_translate
from babeldoc.format.pdf.translation_config import TranslationConfig
from babeldoc.translator.translator import BaseTranslator
from PIL import Image

from pdf2zh.converter_docx import convert_to_pdf, is_convertible
from pdf2zh.nimi_worker import document_regions


def run_precise(request, calls):
    options = request["options"]

    class Translator(BaseTranslator):
        name = "nimi"
        model = "Nimi"

        def do_llm_translate(self, text, rate_limit_params=None):
            # BabelDOC probes this method with None before composing a model prompt.
            if text is None:
                return None
            return calls.call("paragraph.translate", {"prompt": text})

        def do_translate(self, text, rate_limit_params=None):
            prompt = Template(
                options.get("prompt")
                or "Translate from $lang_in to $lang_out. Preserve inline formula markers. Output only the translation.\n$text"
            )
            return self.do_llm_translate(
                prompt.safe_substitute(
                    lang_in=self.lang_in, lang_out=self.lang_out, text=text
                )
            )

    class Layout:
        stride = 32

        def handle_document(self, pages, document, translate_config, save_debug_image):
            for page in pages:
                translate_config.raise_if_cancelled()
                pix = get_no_rotation_img(document[page.page_number])
                image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
                names, boxes = document_regions(calls, image)
                result = YoloResult(names, boxes_data=boxes)
                save_debug_image(
                    np.asarray(image)[:, :, ::-1], result, page.page_number + 1
                )
                yield page, result

    source = Path(request["source"])
    output = Path(request["output"])
    converted = (
        Path(convert_to_pdf(str(source))) if is_convertible(str(source)) else None
    )
    identity = request.get("cacheIdentity")
    translator = Translator(
        options["sourceLanguage"],
        options["targetLanguage"],
        ignore_cache=options.get("ignoreCache", False) or not identity,
    )
    translator.add_cache_impact_parameters("selection", identity)
    translator.add_cache_impact_parameters("prompt", options.get("prompt", ""))
    selected = options.get("pages")
    pages = ",".join(str(i + 1) for i in selected) if selected else None
    try:
        config = TranslationConfig(
            translator=translator,
            term_extraction_translator=translator,
            doc_layout_model=Layout(),
            input_file=converted or source,
            output_dir=output,
            pages=pages,
            lang_in=translator.lang_in,
            lang_out=translator.lang_out,
            pool_max_workers=options.get("threads", 4),
            qps=options.get("threads", 4),
            formular_font_pattern=options.get("formulaFont") or None,
            formular_char_pattern=options.get("formulaCharacters") or None,
            custom_system_prompt=options.get("prompt") or None,
            skip_clean=options.get("skipSubsetFonts", False),
            use_alternating_pages_dual=True,
            use_rich_pbar=False,
        )

        async def translate():
            async for event in async_translate(config):
                if event.get("type") == "error":
                    raise RuntimeError(
                        str(event.get("error") or "Precise translation failed")
                    )
                if event.get("type") == "finish":
                    result = event["translate_result"]
                    if not result.mono_pdf_path or not result.dual_pdf_path:
                        raise ValueError(
                            "Precise translation did not produce both PDFs"
                        )
                    copyfile(result.mono_pdf_path, output / "mono.pdf")
                    copyfile(result.dual_pdf_path, output / "dual.pdf")
                    return
            raise RuntimeError("Precise translation ended without results")

        asyncio.run(translate())
    finally:
        if converted:
            converted.unlink(missing_ok=True)
            converted.parent.rmdir()
