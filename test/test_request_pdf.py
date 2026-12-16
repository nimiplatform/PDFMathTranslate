import pymupdf
import pytest

from pdf2zh.nimi_worker import require_text_pdf


def test_external_translation_only_accepts_text_before_asking_for_inference(tmp_path):
    with pymupdf.open() as doc:
        page = doc.new_page()
        doc.save(tmp_path / "empty.pdf")
        page.insert_text((40, 40), "Select this text to translate.")
        doc.save(tmp_path / "text.pdf")
        pixels = page.get_pixmap().tobytes("png")
        doc.new_page().insert_image(pymupdf.Rect(10, 10, 200, 300), stream=pixels)
        doc.save(tmp_path / "mixed.pdf")

    require_text_pdf(tmp_path / "text.pdf")
    with pytest.raises(ValueError, match="no selectable text"):
        require_text_pdf(tmp_path / "empty.pdf")
    with pytest.raises(ValueError, match="Image-only page"):
        require_text_pdf(tmp_path / "mixed.pdf")
