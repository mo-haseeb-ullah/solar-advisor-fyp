"""Single-origin deployment with the same /api prefix as the staging proxy."""
from pathlib import Path
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from app.main import app as api, health, lifespan

app = FastAPI(lifespan=lifespan, openapi_url=None)
app.get("/health")(health)
app.mount("/api", api)
app.mount("/", StaticFiles(directory=Path(__file__).resolve().parents[2] / "frontend", html=True))
