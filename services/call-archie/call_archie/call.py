"""Builds and runs one call: listening, turn checks, LLM, voice."""

import asyncio
import logging

from fastapi import WebSocket
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import OutputTransportMessageUrgentFrame, TTSSpeakFrame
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
from pipecat.turns.user_turn_completion import UserTurnCompletionConfig
from pipecat.turns.user_turn_strategies import FilterIncompleteUserTurnStrategies
from pipecat.workers.runner import WorkerRunner

from call_archie import config, events, memory, prompts, serializer, taps, turns

logger = logging.getLogger("call_archie.call")

# How much audio per track is held before it is written to disk.
_AUDIO_BUFFER_BYTES = memory.SAMPLE_RATE * 2 * 5


async def run(websocket: WebSocket, settings: config.Settings) -> None:
    """Hold one call on an accepted websocket until it ends."""
    call_events = events.Events()
    record = memory.CallRecord(settings.data_dir)
    rules = turns.TurnRules()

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
            system_instruction=prompts.SYSTEM,
            max_tokens=1024,
            effort="low",
            enable_prompt_caching=True,
        ),
    )
    tts = CartesiaTTSService(api_key=settings.cartesia_key, settings=CartesiaTTSService.Settings(voice=settings.voice))

    context = LLMContext([{"role": "user", "content": prompts.CALL_STARTED_NOTE}])
    user_side, assistant_side = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            vad_analyzer=taps.ScoredVADAnalyzer(
                call_events=call_events, params=VADParams(stop_secs=rules.vad_stop_secs)
            ),
            user_turn_strategies=_turn_strategies(rules, call_events),
        ),
    )
    recorder = AudioBufferProcessor(
        sample_rate=memory.SAMPLE_RATE,
        num_channels=memory.CHANNELS,
        buffer_size=_AUDIO_BUFFER_BYTES,
        auto_start_recording=True,
    )

    observer = taps.CallObserver(call_events)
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
    )

    outbox: asyncio.Queue[events.Event] = asyncio.Queue()
    call_events.listen(record.add_event)
    call_events.listen(outbox.put_nowait)

    async def send_events() -> None:
        while True:
            event = await outbox.get()
            await worker.queue_frame(OutputTransportMessageUrgentFrame(message=event.as_message()))

    @user_side.event_handler("on_user_turn_stopped")
    async def on_sam_said(aggregator: object, strategy: object, message: UserTurnStoppedMessage) -> None:
        if message.content:
            call_events.emit(events.Kind.SAM_SAID, text=message.content)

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

    @transport.event_handler("on_client_connected")
    async def on_connected(transport_: object, client: object) -> None:
        call_events.emit(events.Kind.CALL_STARTED, call_id=record.id, model=settings.model)
        await worker.queue_frame(TTSSpeakFrame(prompts.GREETING, append_to_context=True))

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(transport_: object, client: object) -> None:
        await worker.cancel()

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
        call_events.emit(events.Kind.CALL_ENDED)
        await asyncio.sleep(0)
        await asyncio.to_thread(memory.delete_old_recordings, settings.data_dir)
        record.close()
        logger.info("call %s ended", record.id)


def _turn_strategies(rules: turns.TurnRules, call_events: events.Events) -> FilterIncompleteUserTurnStrategies:
    analyzer = LocalSmartTurnAnalyzerV3(
        params=SmartTurnParams(stop_secs=rules.unsure_silence_secs - rules.vad_stop_secs)
    )
    return FilterIncompleteUserTurnStrategies(
        start=[turns.RealWordsStartStrategy(call_events)],
        stop=[turns.HoldingTurnStopStrategy(turn_analyzer=analyzer, rules=rules, call_events=call_events)],
        config=UserTurnCompletionConfig(
            incomplete_short_timeout=rules.incomplete_wait_secs,
            incomplete_long_timeout=rules.incomplete_wait_secs,
            incomplete_short_prompt=prompts.SHORT_PROMPT,
            incomplete_long_prompt=prompts.SHORT_PROMPT,
        ),
    )
