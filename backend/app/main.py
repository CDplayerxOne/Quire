import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import api_docs_urls
from .routers import chats, compose, docs, files, me, messages, stacks, workspaces

# routers import app.db.database, which loads .env, so APP_ENV from .env counts here.
app = FastAPI(title="Quire API", version="0.1.0", **api_docs_urls(os.environ))

app.include_router(me.router)
app.include_router(workspaces.router, tags=["workspaces"])
app.include_router(files.router, tags=["files"])
app.include_router(chats.router, tags=["chats"])
app.include_router(messages.router, tags=["messages"])
app.include_router(docs.router)
app.include_router(stacks.router)
app.include_router(compose.router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}
