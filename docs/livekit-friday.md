# Phase 14B: original LiveKit FRIDAY

The dedicated `voice.nightshift` worker reuses the original `voice/agent.py` engine settings: multilingual Deepgram Nova-3, Groq GPT-OSS 20B, Rime Coda, Silero VAD, and LiveKit interruption handling. The original ElevenLabs fallback for Kannada, Telugu and Tamil is available when configured. The legacy customer-support launcher remains separate and is not used by NightShift: there is no voice mode switch, worker dispatch tool or dashboard mutation path in the NightShift agent.

## Start privately (Windows PowerShell)

```powershell
py -3.11 -m venv .venv-voice
.\.venv-voice\Scripts\python.exe -m pip install -r voice/requirements-nightshift.txt
npm.cmd run dashboard
```

The Phase 14B requirements file pins the direct dependencies, including the previously missing ElevenLabs plugin. The original `voice/requirements.txt` is retained for reference. The dashboard remains on **http://127.0.0.1:4317/**; run the Python worker on the same computer. Do not tunnel or port-forward the dashboard.

Configure `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `DEEPGRAM_API_KEY`, `GROQ_API_KEY`, and `RIME_API_KEY` privately in the ignored repository `.env` or worker environment. `ELEVEN_API_KEY` (or the original `ELEVENLABS_API_KEY`) is optional. Keep provider and LiveKit keys out of client code and room metadata. In another terminal, list recorded run keys and select one explicitly:

```powershell
(Invoke-RestMethod http://127.0.0.1:4317/api/dashboard).runs | Select-Object key, simulation
$env:NIGHTSHIFT_VOICE_RUN = '<exact recorded run key>'
.\.venv-voice\Scripts\python.exe -m voice.nightshift start
```

Set `NIGHTSHIFT_VOICE_PORT` if the dashboard uses a different loopback port. Use explicit LiveKit dispatch for the named agent `nightshift-friday` in a private room you control; join with your authorized audio client and grant microphone access there. The browser FRIDAY page is **not** a LiveKit client; it remains available as a fallback at **http://127.0.0.1:4317/#friday**. The worker also has a LiveKit `console` mode for operator audio checks without dispatching to a room.

## Evidence and language boundaries

Voice questions are classified by Groq into a fixed list of topics: morning briefing, incidents, regions, devices, causes, repairs, verification, escalations, or recovery. The LLM sees a bounded transcript, never incident records or provider credentials, and has no tools. The worker fetches bounded facts for that topic from the same local read model as browser FRIDAY, using a fixed GET-only loopback API. It reads factual excerpts verbatim, including synthetic and uncertainty labels; the spoken intro and unavailable reply are localized, but stored English facts are **not** machine-translated. For full evidence and citations, use dashboard FRIDAY. Unknown or unavailable records do not become invented answers. The configured run is fixed by the operator and cannot be changed by a room or voice message.

A live deployment sends microphone audio to LiveKit/Deepgram, question text to Groq, and the spoken evidence excerpt to the configured TTS provider. Use private rooms and only data approved for those services. Session recording is disabled by this worker; that does not override provider retention policies. There is no feature to approve, repair or modify any incident by voice.

## Verification

```powershell
npm.cmd test
.\.venv-voice\Scripts\python.exe -m pip check
.\.venv-voice\Scripts\python.exe -m unittest discover -s voice/tests -v
```

Python coverage initializes the actual provider plugins and Silero locally with placeholder keys, exercises the Python GET client against a real local dashboard backed by persisted synthetic Omega records, then drives the voice agent's answer node against that API with a fixture Groq decision. Authenticated provider calls, room audio, speech quality, and interruptions during live playback still require an operator smoke test with private credentials, audio hardware and an authorized room.
