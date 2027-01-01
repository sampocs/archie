"""What the model can call. Every tool only reads; a call can't change anything in Archie."""

import asyncio
import dataclasses
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

import anthropic
import httpx
import sqlalchemy
from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.adapters.llm.schemas.tools_schema import ToolsSchema
from pipecat.services.llm_service import FunctionCallParams, LLMService

from call_archie import events, library, news

logger = logging.getLogger(__name__)

# A caller won't wait longer than this for anything.
_LOOKUP_SECS = 8.0
# The basic web search: the newer one filters results with code first, which a caller would sit through.
_WEB_SEARCH = {"type": "web_search_20250305", "name": "web_search", "max_uses": 2}
_NO_MORE = {"note": "That was the last story. Say so in a few words."}

Handler = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclasses.dataclass(frozen=True)
class _Tool:
    schema: FunctionSchema
    handler: Handler


class Toolbox:
    """The tools for one call."""

    def __init__(
        self,
        *,
        desk: news.NewsDesk,
        archive: library.Library | None,
        anthropic_key: str,
        model: str,
        call_events: events.Events,
    ) -> None:
        """Without `archive` there is no library or newsletters to read, only the web."""
        self._desk = desk
        self._archive = archive
        self._anthropic = anthropic.AsyncAnthropic(api_key=anthropic_key or "unset", max_retries=0)
        self._model = model
        self._events = call_events
        # Newsletters loading or loaded, by story, so a follow-up doesn't wait for them.
        self._prepared: dict[int, asyncio.Task[list[library.SourceText]]] = {}
        desk.on_story = self.prepare

    def schemas(self) -> ToolsSchema:
        """What the model is offered."""
        return ToolsSchema(standard_tools=[tool.schema for tool in self._tools()])

    def register(self, llm: LLMService) -> None:
        """Run the tools when the model calls them."""
        for tool in self._tools():
            llm.register_function(tool.schema.name, self._reporting(tool.handler))

    def prepare(self, index: int) -> None:
        """Start loading a story's newsletters."""
        if self._archive is None or index in self._prepared:
            return
        source_ids = self._desk.stories[index].source_ids
        task = asyncio.create_task(asyncio.to_thread(self._archive.source_texts, source_ids))
        self._prepared[index] = task

        def report(done: asyncio.Task[list[library.SourceText]]) -> None:
            if done.cancelled():
                return
            if done.exception():
                # Forgotten, so asking for it tries again.
                logger.warning("could not prepare a story's newsletters: %s", type(done.exception()).__name__)
                self._prepared.pop(index, None)
                return
            self._events.emit(events.Kind.PREPARED, number=index + 1)

        task.add_done_callback(report)

    def _tools(self) -> list[_Tool]:
        tools = [_tool("search_web", "Search the web. Slow: the last place to look.", self._search_web, query=True)]
        if self._desk.stories:
            tools += [
                _tool("next_story", "Move to the next story and get it, to tell now.", self._next_story),
                _tool(
                    "go_to_story",
                    "Move to a story by its number in today's list and get it, to tell now.",
                    self._go_to_story,
                    number=True,
                ),
                _tool("repeat_story", "Get the current story again.", self._repeat_story),
                _tool("pause_news", "Stop moving on to further stories until asked.", self._pause_news),
                _tool("read_story_sources", "The newsletters behind the current story.", self._read_sources),
            ]
        if self._archive is not None:
            tools.append(
                _tool(
                    "search_library",
                    "Search everything the caller has saved: articles, podcasts, newsletters, notes and takes.",
                    self._search_library,
                    query=True,
                )
            )
        return tools

    def _reporting(self, handler: Handler) -> Callable[[FunctionCallParams], Awaitable[None]]:
        async def run(params: FunctionCallParams) -> None:
            name = params.function_name
            arguments = dict(params.arguments)
            self._events.emit(events.Kind.TOOL_CALL, name=name, **arguments)
            started = time.monotonic()
            try:
                result = await asyncio.wait_for(handler(arguments), _LOOKUP_SECS)
            except asyncio.CancelledError:
                # The caller spoke, or the call ended, before it was done.
                secs = round(time.monotonic() - started, 2)
                self._events.emit(events.Kind.TOOL_DROPPED, name=name, secs=secs)
                raise
            except TimeoutError:
                result = {"error": "The lookup took too long."}
            except (sqlalchemy.exc.SQLAlchemyError, httpx.HTTPError, anthropic.AnthropicError, LookupError) as error:
                logger.warning("%s failed: %s", name, type(error).__name__)
                result = {"error": "The lookup failed."}
            secs = round(time.monotonic() - started, 2)
            self._events.emit(events.Kind.TOOL_RESULT, name=name, ok="error" not in result, secs=secs)
            await params.result_callback(result)

        return run

    async def _next_story(self, arguments: dict[str, Any]) -> dict[str, Any]:
        return self._desk.advance(by="asked") or _NO_MORE

    async def _go_to_story(self, arguments: dict[str, Any]) -> dict[str, Any]:
        number = arguments.get("number")
        if not isinstance(number, int) or not 1 <= number <= len(self._desk.stories):
            return {"error": f"There are {len(self._desk.stories)} stories."}
        return self._desk.tell(number - 1, by="asked")

    async def _repeat_story(self, arguments: dict[str, Any]) -> dict[str, Any]:
        if self._desk.current is None:
            return self._desk.advance(by="asked") or _NO_MORE
        return self._desk.tell(self._desk.current, by="asked")

    async def _pause_news(self, arguments: dict[str, Any]) -> dict[str, Any]:
        self._desk.paused = True
        return {"note": "The stories will wait. Say so in a few words, or answer what was asked."}

    async def _read_sources(self, arguments: dict[str, Any]) -> dict[str, Any]:
        if self._desk.current is None:
            return {"error": "No story has been told yet."}
        if self._archive is None:
            return {"error": "The newsletters aren't available."}
        self.prepare(self._desk.current)
        # Shielded: a lookup that times out or is interrupted still finishes loading for the next question.
        texts = await asyncio.shield(self._prepared[self._desk.current])
        return {"newsletters": [dataclasses.asdict(text) for text in texts]}

    async def _search_library(self, arguments: dict[str, Any]) -> dict[str, Any]:
        assert self._archive is not None  # only offered with one
        passages = await asyncio.to_thread(self._archive.search, str(arguments.get("query", "")))
        return {"passages": [dataclasses.asdict(passage) for passage in passages]}

    async def _search_web(self, arguments: dict[str, Any]) -> dict[str, Any]:
        message = await self._anthropic.messages.create(
            model=self._model,
            max_tokens=1024,
            output_config={"effort": "low"},
            tools=[_WEB_SEARCH],
            messages=[
                {
                    "role": "user",
                    "content": "Search the web and answer in at most three sentences. If the results don't settle it, "
                    f"say so.\n\n{arguments.get('query', '')}",
                }
            ],
        )
        answer = "".join(block.text for block in message.content if block.type == "text").strip()
        return {"found": answer} if answer else {"error": "The search found nothing."}


def _tool(name: str, description: str, handler: Handler, *, query: bool = False, number: bool = False) -> _Tool:
    properties: dict[str, Any] = {}
    if query:
        properties["query"] = {"type": "string", "description": "What to look for."}
    if number:
        properties["number"] = {"type": "integer", "description": "The story's number in today's list."}
    schema = FunctionSchema(name=name, description=description, properties=properties, required=list(properties))
    return _Tool(schema=schema, handler=handler)
