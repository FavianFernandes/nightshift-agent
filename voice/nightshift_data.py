"""GET-only bridge to one explicitly selected local NightShift run."""

import asyncio
import http.client
import json
from urllib.parse import urlencode

TOPICS = ("briefing", "incidents", "regions", "devices", "causes", "repairs",
          "verification", "escalations", "recovery")


class EvidenceUnavailable(Exception):
    """An absent or invalid local record, with no response body disclosed."""


class NightShiftEvidence:
    def __init__(self, run: str, port: int = 4317):
        if not run.strip() or len(run) > 256 or not 1 <= port <= 65535:
            raise ValueError("Set a valid NightShift run key and loopback port")
        self.run = run
        self.port = port

    async def read(self, topic: str) -> dict:
        if topic not in TOPICS:
            raise ValueError("Unsupported evidence topic")
        return await asyncio.to_thread(self._read, topic)

    def _read(self, topic: str) -> dict:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            path = "/api/friday/voice?" + urlencode({"run": self.run, "topic": topic})
            connection.request("GET", path)
            response = connection.getresponse()
            if response.status != 200:
                raise EvidenceUnavailable("Selected run or local dashboard unavailable")
            body = response.read(131_073)
            if len(body) > 131_072:
                raise EvidenceUnavailable("Local response too large")
            value = json.loads(body)
            if not isinstance(value, dict) or value.get("provenance") not in {
                "synthetic", "mixed", "non-synthetic", "not recorded",
            } or not isinstance(value.get("facts"), list) or not 1 <= len(value["facts"]) <= 8:
                raise EvidenceUnavailable("Unexpected local evidence format")
            for fact in value["facts"]:
                if not isinstance(fact, dict) or not isinstance(fact.get("text"), str) or not fact["text"].strip() or \
                        not isinstance(fact.get("refs"), list) or not all(isinstance(ref, str) for ref in fact["refs"]):
                    raise EvidenceUnavailable("Unexpected local evidence format")
            return value
        except (OSError, http.client.HTTPException, ValueError) as exc:
            raise EvidenceUnavailable("Local NightShift evidence unavailable") from exc
        finally:
            connection.close()


def spoken_evidence(report: dict, intro: str, topic: str) -> str:
    # Read facts verbatim. Do not prompt the LLM with stored data or speak long evidence IDs.
    scope = {"synthetic": "This run is synthetic.", "mixed": "This run contains mixed provenance."}.get(report["provenance"], "")
    facts = report["facts"]
    limit = 6 if topic == "briefing" else 4
    excerpt = "See dashboard FRIDAY for the remaining facts and evidence references." if len(facts) > limit else ""
    return " ".join(part for part in [intro, scope, *(fact["text"] for fact in facts[:limit]), excerpt] if part)


async def answer_turn(evidence: NightShiftEvidence, topic: str, intro: str, unavailable: str) -> str:
    if topic not in TOPICS:
        return unavailable
    try:
        return spoken_evidence(await evidence.read(topic), intro, topic)
    except EvidenceUnavailable:
        return unavailable
