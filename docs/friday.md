# Phase 14: FRIDAY

From the repository root in Windows PowerShell, run `npm.cmd run dashboard` and open **http://127.0.0.1:4317/#friday**. Select a recorded run. FRIDAY presents its morning briefing and answers questions about that run’s incidents, tested regions and devices, hypotheses, repairs, verification, escalations and recovery. Answers show stored evidence IDs. Synthetic records are labelled; a synthetic passing fixture is not a real quality gate, and a plausible cause is not a confirmed one.

- **Read briefing aloud** and **Read answer aloud** use browser speech synthesis on explicit clicks. **Stop speaking** cancels playback. The text is always available.
- **Enable microphone & dictate** requests audio permission only on click. Supported browsers transcribe one utterance into the input; review it and press **Ask** yourself. No audio is sent to the Night Shift server. The browser may use its own remote speech service. Permission denial, missing hardware, and unsupported recognition leave the typed input available.
- Scope is the selected recorded run, not all of production or all historical records. Without a matching record, FRIDAY reports unknown information instead of inferring it.

## Optional Omega/Groq routing

Local evidence mode is the default and needs no credentials. To enable the existing Groq provider for question interpretation, configure `GROQ_API_KEY` privately in the ignored `.env` or server environment, then start:

```powershell
$env:NIGHTSHIFT_FRIDAY_GROQ = '1'
npm.cmd run dashboard
```

Only the submitted question goes to Groq, with a fixed topic list; selected-run data and evidence IDs are assembled locally and not sent. Do not type secrets into questions. Omega validates the routing schema, with no tools, at most one model turn, a 15-second deadline, and no retries. Missing or invalid provider results use a visibly labelled local answer. The deliberately constrained answer format presents records rather than open-ended model prose. The localhost endpoint accepts bounded questions and cannot start workers, approve repairs, or mutate the ledger.

Automated coverage uses the real Omega/Groq adapter against a fixture HTTP response. An authenticated Groq request and actual audio transcription/playback require your own optional provider configuration, browser and microphone/audio device.
