import pymupdf
import pytest

from app.services.pdf_extract import InvalidPdf, extract_pdf_text


def pdf_bytes(text: str) -> bytes:
    with pymupdf.open() as doc:
        page = doc.new_page()
        if text:
            page.insert_text((30, 40), text)
        return doc.tobytes()


def test_extract_readable_pdf():
    assert extract_pdf_text(pdf_bytes("Field notes")).strip() == "Field notes"


@pytest.mark.parametrize("data", [b"This is not a PDF", pdf_bytes("")])
def test_refuse_unreadable_or_empty_pdf(data):
    with pytest.raises(InvalidPdf):
        extract_pdf_text(data)


def test_refuse_encrypted_or_over_page_limit():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((30, 40), "Locked notes")
        encrypted = doc.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="reader"
        )
        with pytest.raises(InvalidPdf):
            extract_pdf_text(encrypted)
        for _ in range(200):
            doc.new_page()
        with pytest.raises(InvalidPdf):
            extract_pdf_text(doc.tobytes())
