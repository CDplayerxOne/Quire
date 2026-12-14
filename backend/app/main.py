from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .db.database import create_db_and_tables
from .routers import chats, files, me, messages, users, workspaces


@asynccontextmanager
async def lifespan(app: FastAPI):
    create_db_and_tables()
    yield


app = FastAPI(title="Rezero API", version="0.1.0", lifespan=lifespan)

app.include_router(users.router, tags=["users"])
app.include_router(me.router)
app.include_router(workspaces.router, tags=["workspaces"])
app.include_router(files.router, tags=["files"])
app.include_router(chats.router, tags=["chats"])
app.include_router(messages.router, tags=["messages"])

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
