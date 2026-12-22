import json
from queue import Empty, Queue
from threading import Thread
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from livekit import agents
from livekit.agents import llm
from livekit.plugins import deepgram, elevenlabs, openai, rime, silero

from voice.agent import build_nightshift_engine, normalize_language_code, tts_for_language
from voice.nightshift import NightShiftFriday, route_question
from voice.nightshift_data import EvidenceUnavailable, NightShiftEvidence


class FixtureRouter:
    def __init__(self, reply):
        self.reply = reply
        self.request = None

    def chat(self, **options):
        self.request = options
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    async def __aiter__(self):
        yield SimpleNamespace(delta=SimpleNamespace(content=self.reply))


class EngineTest(unittest.IsolatedAsyncioTestCase):
    async def test_original_engine_initializes_offline(self):
        fake_keys = {name: 'fixture-placeholder' for name in ('DEEPGRAM_API_KEY', 'GROQ_API_KEY', 'RIME_API_KEY', 'ELEVEN_API_KEY')}
        with patch.dict(os.environ, fake_keys, clear=True):
            session = build_nightshift_engine()
            self.assertIsInstance(session, agents.AgentSession)
            self.assertIsInstance(session.stt, deepgram.STT)
            self.assertIsInstance(session.llm, openai.LLM)
            self.assertIsInstance(session.tts, rime.TTS)
            self.assertIsInstance(session.vad, silero.VAD)
            self.assertEqual(normalize_language_code('hi-IN'), 'hi')
            for language in ('hi', 'ja', 'te', 'kn', 'ta'):
                engine, name = tts_for_language(language)
                self.assertEqual(name, 'rime' if language in ('hi', 'ja') else 'elevenlabs')
                self.assertIsInstance(engine, rime.TTS if name == 'rime' else elevenlabs.TTS)
                await engine.aclose()
            await session.aclose()

    async def test_router_rejects_non_topic_and_extra_fields(self):
        for fixture in ('not json', '{"topic":"start_repair"}', '{"topic":"repairs","command":"execute"}'):
            self.assertEqual(await route_question(FixtureRouter(fixture), 'Do something'), 'unknown')


class NightShiftConnectionTest(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        root = Path(__file__).resolve().parents[2]
        # Do not load .env or hand real credentials to the fixture server.
        env = {key: os.environ[key] for key in ('PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP') if key in os.environ}
        env['NIGHTSHIFT_FRIDAY_GROQ'] = '0'
        process = subprocess.Popen(['node', str(root / 'voice/tests/dashboard-fixture.mjs'), directory.name],
                                   cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        cls.addClassCleanup(cls.stop_fixture, process)
        ready = Queue()
        Thread(target=lambda: ready.put(process.stdout.readline()), daemon=True).start()
        try:
            cls.port = int(ready.get(timeout=60))
        except (Empty, ValueError) as exc:
            raise RuntimeError('Could not start the local dashboard fixture; run npm.cmd run build first') from exc

    @staticmethod
    def stop_fixture(process):
        process.stdin.close()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        process.stdout.close()

    async def test_data_connection_uses_persisted_records(self):
        evidence = NightShiftEvidence('integration/voice-test:1', self.port)
        for topic, expected in {'briefing': '9 observations', 'regions': 'India', 'devices': 'android',
                                'incidents': 'healthy controls', 'causes': 'no verified root cause',
                                'repairs': 'candidate ready', 'verification': 'not an actual sonar',
                                'escalations': 'awaiting review', 'recovery': 'no recovery events'}.items():
            report = await evidence.read(topic)
            self.assertEqual(report['provenance'], 'synthetic')
            self.assertIn(expected.lower(), json.dumps(report).lower())
        with self.assertRaises(EvidenceUnavailable):
            await NightShiftEvidence('missing', self.port).read('briefing')
        with self.assertRaises(ValueError):
            await evidence.read('start_repair')

    async def test_voice_node_combines_router_and_actual_dashboard(self):
        router = FixtureRouter('{"topic":"regions"}')
        agent = NightShiftFriday(NightShiftEvidence('integration/voice-test:1', self.port), router)
        agent.language = 'hi'
        ctx = llm.ChatContext.empty()
        ctx.add_message(role='user', content='कौन से क्षेत्र प्रभावित थे?')
        result = ' '.join([text async for text in agent.llm_node(ctx, [], None)])
        self.assertIn('रिकॉर्ड के अनुसार', result)
        self.assertIn('This run is synthetic', result)
        self.assertIn('India, mobile, android, chromium: fail', result)
        request = router.request
        self.assertNotIn('tools', request)
        self.assertNotIn('voice-test', str(request['chat_ctx'].items))
        self.assertEqual(request['conn_options'].max_retry, 0)

        router.reply = '{"topic":"start_repair"}'
        denial = ' '.join([text async for text in agent.llm_node(ctx, [], None)])
        self.assertIn('जवाब नहीं', denial)
        self.assertNotIn('India', denial)
