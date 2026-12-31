import os
from dotenv import load_dotenv

load_dotenv()

BOT_TOKEN = os.getenv("BOT_TOKEN", "")
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./playlists.db")
LRCLIB_BASE_URL = os.getenv("LRCLIB_BASE_URL", "https://lrclib.net")
