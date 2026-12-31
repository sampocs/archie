"""Builds and runs one call: listening, turn checks, LLM, voice."""

import asyncio
import datetime
import logging
import zoneinfo

import sqlalchemy
from fastapi import WebSocket
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import (
    EndFrame,
    Frame,
    LLMMessagesAppendFrame,
    OutputTransportMessageUrgentFrame,
    TTSSpeakFrame,
)
from pipecat.observers.user_bot_latency_observer import LatencyBreakdown, UserBotLatencyObserver
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    AssistantTurnStoppedMessage,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
    UserTurnStoppedMessage,
)
from pipecat.processors.audio.audio_buffer_processor import AudioBufferProcessor
from pipecat.services.anthropic.llm import AnthropicLLMService
from pipecat.services.cartesia.tts import CartesiaTTSService
from pipecat.services.deepgram.stt import DeepgramSTTService
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport
from pipecat.workers.runner import WorkerRunner

from call_archie import config, events, library, memory, news, prompts, serializer, taps, tools, turns

logger = logging.getLogger("call_archie.call")

# How much audio per track is held before it is written to disk.
_AUDIO_BUFFER_BYTES = memory.SAMPLE_RATE * 2 * 5
# The brief is written on this clock, so "today" means the same on both.
_TIMEZONE = zoneinfo.ZoneInfo("America/Chicago")


async def _load_news(settings: config.Settings) -> tuple[library.Library | None, list[library.Story], bool]:
    """The library, today's stories, and whether the news couldn't be read."""
    if not settings.archie_database_url:
        return None, [], True
    try:
        archive = library.Library(
            database_url=settings.archie_database_url,
            owner_emails=settings.owner_emails,
            openai_key=settings.openai_key,
        )
        return archive, await asyncio.to_thread(archive.stories), False
    except (sqlalchemy.exc.SQLAlchemyError, LookupError, ValueError) as error:
        logger.warning("could not read the news: %s", type(error).__name__)
        return None, [], True


async def run(websocket: WebSocket, settings: config.Settings) -> None:
    """Hold one call on an accepted websocket until it ends."""
    call_events = events.Events()
    record = memory.CallRecord(settings.data_dir)
    rules = turns.TurnRules()
    archive, stories, unavailable = await _load_news(settings)
    heard = await asyncio.to_thread(memory.heard_stories, settings.data_dir)
    desk = news.NewsDesk(
        stories=stories,
        heard=[news.Heard(headline=old.headline, source_ids=tuple(old.source_ids)) for old in heard],
        call_events=call_events,
        on_heard=lambda story: record.add_heard(headline=story.headline, source_ids=story.source_ids),
    )
    toolbox = tools.Toolbox(
        desk=desk,
        archive=archive,
        anthropic_key=settings.anthropic_key,
        model=settings.model,
        call_events=call_events,
    )
    greeting = prompts.greeting(total=len(stories), unheard=len(stories) - len(desk.heard), unavailable=unavailable)

    transport = FastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            add_wav_header=False,
            serializer=serializer.BrowserSerializer(),
        ),
    )
    stt = DeepgramSTTService(api_key=settings.deepgram_key)
    llm = AnthropicLLMService(
        api_key=settings.anthropic_key,
        settings=AnthropicLLMService.Settings(
            model=settings.model,
            system_instruction=prompts.system(
                headlines=[story.headline for story in stories],
                heard=desk.heard,
                today=datetime.datetime.now(_TIMEZONE).date(),
            ),
            max_tokens=1024,
            effort="low",
            enable_prompt_caching=True,
            # Pipecat runs only the last tool call of a reply and silently drops the others.
            extra={"tool_choice": {"type": "auto", "disable_parallel_tool_use": True}},
        ),
    )
    tts = CartesiaTTSService(api_key=settings.cartesia_key, settings=CartesiaTTSService.Settings(voice=settings.voice))

    analyzer = LocalSmartTurnAnalyzerV3(
        params=SmartTurnParams(stop_secs=rules.unsure_silence_secs - rules.vad_stop_secs)
    )
    strategies = turns.strategies(analyzer=analyzer, rules=rules, call_events=call_events)
    toolbox.register(llm)
    context = LLMContext([{"role": "user", "content": prompts.CALL_STARTED_NOTE}], tools=toolbox.schemas())
    user_side, assistant_side = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            vad_analyzer=taps.ScoredVADAnalyzer(
                call_events=call_events, params=VADParams(stop_secs=rules.vad_stop_secs)
            ),
            user_turn_strategies=strategies,
        ),
    )
    turns.only_words_interrupt(user_side, strategies)
    recorder = AudioBufferProcessor(
        sample_rate=memory.SAMPLE_RATE,
        num_channels=memory.CHANNELS,
        buffer_size=_AUDIO_BUFFER_BYTES,
        auto_start_recording=True,
    )

    observer = taps.CallObserver(call_events)
    # So a cough can't drop a story or a lookup the radio started.
    [start] = strategies.start
    start.is_working = observer.working
    latency = UserBotLatencyObserver()
    pipeline = Pipeline([transport.input(), stt, user_side, llm, tts, transport.output(), recorder, assistant_side])
    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(
            audio_in_sample_rate=serializer.INPUT_SAMPLE_RATE,
            audio_out_sample_rate=serializer.OUTPUT_SAMPLE_RATE,
            enable_metrics=True,
        ),
        observers=[observer, latency],
        # Pipecat's own client protocol, which the page doesn't speak. It would send every frame's text a second time.
        enable_rtvi=False,
    )

    outbox: asyncio.Queue[events.Event] = asyncio.Queue()
    call_events.listen(record.add_event)
    call_events.listen(outbox.put_nowait)
    call_events.listen(desk.on_event)

    queued: set[asyncio.Task] = set()

    def queue(frame: Frame) -> None:
        task = asyncio.create_task(worker.queue_frame(frame))
        queued.add(task)
        task.add_done_callback(queued.discard)

    turn = user_side._user_turn_controller
    radio = news.Radio(
        desk,
        busy=lambda: observer.busy() or turn._user_turn,
        tell=lambda note: queue(LLMMessagesAppendFrame(messages=[{"role": "user", "content": note}], run_llm=True)),
        say=lambda line: queue(TTSSpeakFrame(line, append_to_context=True)),
        hang_up=lambda: queue(EndFrame()),
    )
    call_events.listen(radio.on_event)

    async def send_events() -> None:
        while True:
            event = await outbox.get()
            await worker.queue_frame(OutputTransportMessageUrgentFrame(message=event.as_message()))

    @user_side.event_handler("on_user_turn_stopped")
    async def on_user_said(aggregator: object, strategy: object, message: UserTurnStoppedMessage) -> None:
        # A turn with no words was only a noise: say so, or it looks like a turn still waiting.
        kind = events.Kind.USER_SAID if message.content else events.Kind.IGNORED
        call_events.emit(kind, text=message.content)

    @assistant_side.event_handler("on_assistant_turn_stopped")
    async def on_archie_said(aggregator: object, message: AssistantTurnStoppedMessage) -> None:
        if message.content:
            call_events.emit(events.Kind.ARCHIE_SAID, text=message.content, interrupted=message.interrupted)
        lost = taps.unspoken(observer.take_generated(), message.content or "") if message.interrupted else ""
        if lost:
            call_events.emit(events.Kind.NEVER_SPOKEN, text=lost)

    @latency.event_handler("on_latency_breakdown")
    async def on_latency(observer_: object, breakdown: LatencyBreakdown) -> None:
        # Lines Archie starts on its own, like the greeting, have nothing to be late after.
        if not any(part.key == "endpointing_wait" for part in breakdown.contributions):
            return
        fields = {"total_secs", "contributions"}
        call_events.emit(events.Kind.LATENCY, **breakdown.model_dump(mode="json", include=fields))

    @recorder.event_handler("on_audio_data")
    async def on_audio(processor: object, audio: bytes, sample_rate: int, num_channels: int) -> None:
        record.add_audio(audio)
        # Where the recording sits on the call's clock, so the page can find a turn's audio in it. The microphone
        # never stops sending, so the audio on disk ends now.
        call_events.emit(events.Kind.RECORDED, secs=round(record.recorded_secs(), 3))

    @transport.event_handler("on_client_connected")
    async def on_connected(transport_: object, client: object) -> None:
        nonlocal show
        call_events.emit(events.Kind.CALL_STARTED, call_id=record.id, model=settings.model)
        await worker.queue_frame(TTSSpeakFrame(greeting, append_to_context=True))
        show = asyncio.create_task(radio.run())

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(transport_: object, client: object) -> None:
        await worker.cancel()

    show: asyncio.Task | None = None
    sender = asyncio.create_task(send_events())
    time_limit = asyncio.get_running_loop().call_later(
        config.MAX_CALL_SECS, lambda: asyncio.ensure_future(worker.cancel(reason="time limit"))
    )
    try:
        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        await runner.run()
    finally:
        time_limit.cancel()
        sender.cancel()
        if show:
            show.cancel()
        if archive:
            archive.close()
        call_events.emit(events.Kind.CALL_ENDED)
        await asyncio.sleep(0)
        await asyncio.to_thread(memory.delete_old_recordings, settings.data_dir)
        record.close()
        logger.info("call %s ended", record.id)
