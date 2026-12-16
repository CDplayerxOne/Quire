"""Embeddings for retrieval, from Gemini with the server's GENAI_API_KEY.

This is the only place Gemini is used; chat replies and titles come from
Claude. The client is built on first use, so the API starts (and everything
but embedding works) without GENAI_API_KEY. Embeddings stay on Gemini until
an embeddings provider is chosen.
"""

import functools
import os

from google import genai
from google.genai import types
from sqlmodel import Session

from ..config import BUCKET_NAME, s3_client
from ..db.database import engine
from ..db.models import Chunk, File
from .document_processor import extract_text_from_pdf


@functools.cache
def _gemini() -> genai.Client:
    """The Gemini client, built on first use. Raises if GENAI_API_KEY isn't set."""
    return genai.Client(api_key=os.getenv("GENAI_API_KEY"))


def create_embedding(content: str) -> list[float] | None:
    """
    Create an embedding for the given content using the Gemini Embeddings model.

    Args:
        content (str): The text content to generate an embedding for.

    Returns:
        list[float]: The embedding values, or None if no embeddings are returned.
    """
    response = _gemini().models.embed_content(
        model="gemini-embedding-001",
        contents=content,
        config=types.EmbedContentConfig(output_dimensionality=768),
    )
    return (
        response.embeddings[0].values
        if response.embeddings and len(response.embeddings) > 0
        else None
    )


def generate_embedding(file: File, workspace_id: str, chunk_size: int, overlap: int) -> None:
    """
    Generate embeddings for a list of texts using the Gemini Embeddings model.

    Args:
        file (File): The file to generate embeddings for.
        workspace_id (str): The public ID of the workspace the file belongs to.
        chunk_size (int): The size of each text chunk.
        overlap (int): The amount of overlap between consecutive chunks.

    Returns:
        None
    """
    try:
        file_object = s3_client.get_object(
            Bucket=BUCKET_NAME, Key=f"{workspace_id}/{file.public_id}-{file.filename}"
        )
        file_content = file_object["Body"].read()
        texts = extract_text_from_pdf(file_content)

        for page_number, text in texts.items():
            for i in range(0, len(text), chunk_size - overlap):
                chunk = text[i : i + chunk_size]
                embedding = create_embedding(chunk)

                if embedding is not None:
                    chunk_db = Chunk(
                        file_id=file.id,
                        workspace_id=file.workspace_id,
                        content=chunk,
                        page_number=page_number,
                        embedding=embedding,
                    )
                    with Session(engine) as session:
                        session.add(chunk_db)
                        session.commit()
                        session.refresh(chunk_db)
                else:
                    raise ValueError("No embeddings returned from the API for the given chunk.")
        print(
            f"Successfully generated embeddings for file {workspace_id}/{file.public_id}-{file.filename}"
        )
    except Exception as e:
        print(f"Error generating embeddings for file {file.filename}: {e}")
