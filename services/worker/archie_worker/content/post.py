"""The X post whose video a `transcribe` job works on, carried in its payload."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from archie_worker import content

# The payload key holding a `VideoPost`; a podcast's job has `episode.EPISODE_KEY` instead.
POST_KEY = "post"


@dataclass(frozen=True)
class VideoPost:
    """A post's title and text (its whole thread, blank when it is only a video) and the video to transcribe."""

    title: str
    text: str
    video: content.PostVideo

    def to_payload(self) -> dict[str, Any]:
        """The post as JSON-ready data."""
        return {
            "title": content.strip_nul(self.title),
            "text": content.strip_nul(self.text),
            "media_url": self.video.media_url,
            "playlist_url": self.video.playlist_url,
        }

    @classmethod
    def from_payload(cls, data: Mapping[str, Any]) -> VideoPost:
        """The post back from `to_payload` data."""
        return cls(
            title=data["title"],
            text=data["text"],
            video=content.PostVideo(media_url=data["media_url"], playlist_url=data["playlist_url"]),
        )
