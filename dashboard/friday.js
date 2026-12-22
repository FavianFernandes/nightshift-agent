const $ = id => document.getElementById(`friday-${id}`);
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const speech = window.speechSynthesis;
let run;
let visible = false;
let briefing = [];
let answer = [];
let generation = 0;
let recognition;
let micBusy = false;

function renderFacts(target, facts) {
  target.replaceChildren(...facts.map(fact => {
    const item = document.createElement('p');
    item.textContent = fact.text;
    if (fact.refs.length) {
      const refs = document.createElement('small');
      refs.className = 'friday-refs';
      refs.textContent = `Evidence: ${fact.refs.join(' · ')}`;
      item.append(refs);
    }
    return item;
  }));
}

function speak(facts) {
  if (!speech || !facts.length) return;
  speech.cancel();
  const utterance = new SpeechSynthesisUtterance(facts.map(fact => fact.text).join(' '));
  utterance.onerror = event => {
    if (!['interrupted', 'canceled'].includes(event.error)) $('status').textContent = 'Speech playback is unavailable. The text is still shown below.';
  };
  speech.speak(utterance);
}

export function showFriday(nextRun) {
  const nextVisible = !document.getElementById('friday').hidden;
  if (nextVisible === visible && nextRun === run) return;
  visible = nextVisible;
  run = nextRun;
  const current = ++generation;
  recognition?.abort();
  speech?.cancel();
  if (!visible) return;
  briefing = [];
  answer = [];
  $('answer').replaceChildren();
  $('speak').disabled = true;
  $('read').disabled = true;
  $('ask').disabled = !run;
  $('mode').textContent = '';
  $('status').textContent = Recognition && navigator.mediaDevices?.getUserMedia ? '' : 'Speech recognition is unavailable. Type a question instead.';
  $('briefing').textContent = run ? 'Reading recorded evidence…' : 'Select a recorded run to hear its briefing.';
  if (run) void loadBriefing(run, current);
}

async function loadBriefing(key, current) {
  try {
    const response = await fetch(`/api/friday/briefing?run=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (current !== generation) return;
    briefing = data.facts;
    renderFacts($('briefing'), briefing);
    $('read').disabled = !speech || !briefing.length;
    $('mode').textContent = data.groq ? 'Groq question routing enabled: submitted text goes to Groq. Run evidence stays local.' :
      'Local evidence mode: questions stay on this server.';
  } catch {
    if (current === generation) $('briefing').textContent = 'Could not load the briefing. Reopen FRIDAY or select another run to retry.';
  }
}

$('form').onsubmit = async event => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (!run || !question || $('ask').disabled) return;
  const current = generation;
  $('ask').disabled = true;
  $('speak').disabled = true;
  $('answer').replaceChildren();
  $('status').textContent = 'Checking recorded evidence…';
  try {
    const response = await fetch('/api/friday/ask', { method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', 'X-Nightshift-Action': 'friday-question' },
      body: JSON.stringify({ run, question }) });
    if (!response.ok) throw new Error(response.status === 429 ? 'FRIDAY is already answering. Try again shortly.' : 'Could not answer for this run.');
    const data = await response.json();
    if (current !== generation) return;
    answer = data.facts;
    renderFacts($('answer'), answer);
    $('status').textContent = data.mode === 'omega_groq' ? 'Question interpreted by Omega / Groq · answer from local records' :
      data.mode === 'local_after_provider_failure' ? 'Groq unavailable or returned invalid output · local evidence answer' : 'Local evidence answer';
    $('speak').disabled = !speech || !answer.length;
  } catch (error) {
    if (current === generation) $('status').textContent = error.message === 'FRIDAY is already answering. Try again shortly.' ? error.message : 'Could not answer for this run. Try again.';
  } finally {
    if (current === generation) $('ask').disabled = !run;
  }
};

$('mic').disabled = !Recognition || !navigator.mediaDevices?.getUserMedia;
$('mic').onclick = async () => {
  if (micBusy || !Recognition) return;
  micBusy = true;
  $('mic').disabled = true;
  const current = generation;
  const done = () => { recognition = undefined; micBusy = false; $('mic').disabled = false; };
  try {
    speech?.cancel();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
    if (current !== generation) { done(); return; }
    recognition = new Recognition();
    recognition.lang = document.documentElement.lang;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = event => {
      if (current !== generation) return;
      $('question').value = event.results[0][0].transcript.slice(0, 500);
      $('status').textContent = 'Review the transcript, then select Ask.';
    };
    recognition.onerror = () => { if (current === generation) $('status').textContent = 'Could not transcribe. Type your question instead.'; };
    recognition.onend = () => {
      if (current === generation && $('status').textContent === 'Listening for one question…') $('status').textContent = 'No transcript received. You can type instead.';
      done();
    };
    recognition.start();
    $('status').textContent = 'Listening for one question…';
  } catch {
    if (current === generation) $('status').textContent = 'Microphone permission or speech recognition unavailable. Type your question instead.';
    done();
  }
};
$('read').onclick = () => speak(briefing);
$('speak').onclick = () => speak(answer);
$('stop').onclick = () => speech?.cancel();
$('stop').disabled = !speech;
