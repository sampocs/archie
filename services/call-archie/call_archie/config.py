"""Settings, all from the environment."""

import dataclasses
import os
from pathlib import Path

# A British voice from Cartesia's library; override with CALL_ARCHIE_VOICE.
DEFAULT_VOICE = "71a7ad14-091c-4e8e-a314-022ece01c121"
DEFAULT_MODEL = "claude-haiku-5-5"
MAX_CALL_SECS = 30 * 60
KEEP_RECORDING_DAYS = 30


@dataclasses.dataclass(frozen=True)
class Settings:
    """Everything a call needs from the environment."""

    enabled: bool
    passcode: str
    data_dir: Path
    model: str
    voice: str
    anthropic_key: str
    deepgram_key: str
    cartesia_key: str


def load() -> Settings:
    """Read the settings; missing keys are empty so the page can still say what is wrong."""
    return Settings(
        enabled=os.environ.get("CALL_ARCHIE_ENABLED", "true").strip().lower() != "false",
        passcode=os.environ.get("CALL_ARCHIE_PASSCODE", ""),
        data_dir=Path(os.environ.get("CALL_ARCHIE_DATA", "data")),
        model=os.environ.get("CALL_ARCHIE_MODEL", DEFAULT_MODEL),
        voice=os.environ.get("CALL_ARCHIE_VOICE", DEFAULT_VOICE),
        anthropic_key=os.environ.get("ANTHROPIC_API_KEY", ""),
        deepgram_key=os.environ.get("DEEPGRAM_API_KEY", ""),
        cartesia_key=os.environ.get("CARTESIA_API_KEY", ""),
    )
