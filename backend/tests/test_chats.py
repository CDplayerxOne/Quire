from fastapi.testclient import TestClient

from app.main import app


def test_chunk_search_is_gone(client: TestClient) -> None:
    # It took no sign-in, returned any workspace's chunk text and spent the
    # server's embedding key. Checked in the API schema first so that, if it
    # ever comes back, this test fails without calling the embedding API.
    assert "/chats/{workspace_id}/test" not in app.openapi()["paths"]

    assert client.get("/chats/1/test", params={"query": "anything"}).status_code == 404
