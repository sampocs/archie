"""Settings, all from the environment."""

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# A British voice from Cartesia's library; override with CALL_ARCHIE_VOICE.
DEFAULT_VOICE = "71a7ad14-091c-4e8e-a314-022ece01c121"
DEFAULT_MODEL = "claude-haiku-5-5"
MAX_CALL_SECS = 30 * 60
KEEP_RECORDING_DAYS = 30


class Settings(BaseSettings):
    """Everything the service reads from the environment. Missing keys are empty so the page can still say so."""

    model_config = SettingsConfigDict(env_ignore_empty=True, extra="ignore")

    enabled: bool = Field(default=True, validation_alias="CALL_ARCHIE_ENABLED")
    passcode: str = Field(default="", validation_alias="CALL_ARCHIE_PASSCODE")
    data_dir: Path = Field(default=Path("data"), validation_alias="CALL_ARCHIE_DATA")
    model: str = Field(default=DEFAULT_MODEL, validation_alias="CALL_ARCHIE_MODEL")
    voice: str = Field(default=DEFAULT_VOICE, validation_alias="CALL_ARCHIE_VOICE")
    # Only for running on http://localhost, where a browser drops a secure cookie.
    insecure_cookie: bool = Field(default=False, validation_alias="CALL_ARCHIE_INSECURE_COOKIE")
    port: int = Field(default=8000, validation_alias="PORT")
    anthropic_key: str = Field(default="", validation_alias="ANTHROPIC_API_KEY")
    deepgram_key: str = Field(default="", validation_alias="DEEPGRAM_API_KEY")
    cartesia_key: str = Field(default="", validation_alias="CARTESIA_API_KEY")
    # Archie's database, as its read-only account; unset, there is no news and no library.
    archie_database_url: str = Field(default="", validation_alias="ARCHIE_DATABASE_URL")
    owner_emails: str = Field(default="", validation_alias="OWNER_EMAILS")
    openai_key: str = Field(default="", validation_alias="OPENAI_API_KEY")


def get_settings() -> Settings:
    """Read the settings from the current environment."""
    return Settings()
