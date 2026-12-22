"""
agent.py — Production Multilingual Voice Agent

Supported languages:
    English
    Spanish
    French
    German
    Portuguese
    Japanese
    Arabic
    Hindi
    Kannada      (via ElevenLabs fallback — Rime has no kn voice)
    Telugu       (via ElevenLabs fallback — Rime has no te voice)
    Tamil        (via ElevenLabs fallback — Rime has no ta voice)

Pipeline:

Browser Microphone
        ↓
LiveKit
        ↓
Deepgram Nova-3 STT (language="multi" — 55 languages, incl. kn/ta/te)
        ↓
Groq GPT-OSS 20B
        ↓
Rime Coda TTS  (en, es, fr, de, pt, ja, ar, hi)
   or
ElevenLabs v3 Conversational TTS  (kn, te, ta)
        ↓
LiveKit
        ↓
Browser Speaker

Modes (selected by the frontend via LiveKit data message):
    simple_chat   — Simple Chat Bot
    universal     — Universal FRIDAY (general e-commerce support)
    shopping      — Shopping Agent
    railway       — Railway Customer Service
    medical       — Medical Support
    government    — Government Services
    other         — Other Services

NOTE ON DEPENDENCIES:
This file requires the `num2words` package for number-to-speech
normalization, and `livekit-plugins-elevenlabs` for Kannada / Telugu /
Tamil speech output (Rime Coda does not support these languages).

Add to requirements.txt:

    num2words
    livekit-plugins-elevenlabs

Install:

    pip install num2words livekit-plugins-elevenlabs

Environment variables:

    GROQ_API_KEY
    ELEVENLABS_API_KEY
    ELEVENLABS_VOICE_ID        (optional, defaults to a female voice)
    ELEVENLABS_MODEL           (optional, default: eleven_v3_conversational)
"""

import os
import re
import json
import asyncio
import random
import logging
from typing import AsyncIterable

import numpy as np
from dotenv import load_dotenv
from num2words import num2words

from livekit import agents, rtc
from livekit.plugins import (
    deepgram,
    elevenlabs,
    openai,
    rime,
    silero,
)

from livekit.agents import (
    Agent,
    AgentSession,
    TurnHandlingOptions,
    RoomInputOptions,
    UserInputTranscribedEvent,
    llm,
)


# ------------------------------------------------------------------------------
# Logging
# ------------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(message)s",
)

logger = logging.getLogger("multilingual-agent")


# ------------------------------------------------------------------------------
# Supported Languages
# ------------------------------------------------------------------------------

SUPPORTED_LANGUAGES = {
    "en": "English",
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "pt": "Portuguese",
    "ja": "Japanese",
    "ar": "Arabic",
    "hi": "Hindi",
    "kn": "Kannada",
    "te": "Telugu",
    "ta": "Tamil",
}

# Languages Rime Coda can actually speak (per Rime docs).
RIME_LANGUAGES = {"en", "es", "fr", "de", "pt", "ja", "ar", "hi"}

# Languages that must fall back to ElevenLabs (Rime has no voices for them).
ELEVENLABS_LANGUAGES = {"kn", "te", "ta"}

# Indic languages that use the Indian numbering / ₹-rupee speech path.
INDIC_LANGUAGES = {"hi", "kn", "te", "ta"}


# ------------------------------------------------------------------------------
# Language State
# ------------------------------------------------------------------------------

# Default language when the customer has not spoken yet.
current_language = "en"


def normalize_language_code(language: str | None) -> str:
    """
    Convert Deepgram language output into one of our supported
    language codes.
    """

    if not language:
        return "en"

    language = language.lower().strip()

    # Handle language variants such as:
    # en-US, es-MX, fr-FR, de-DE, pt-BR, ja-JP, ar-SA, hi-IN,
    # kn-IN, te-IN, ta-IN

    base_language = language.split("-")[0]

    if base_language in SUPPORTED_LANGUAGES:
        return base_language

    return "en"


def get_rime_language(language: str | None) -> str:
    """
    Return a safe Rime language code.
    """

    language = normalize_language_code(language)

    if language in RIME_LANGUAGES:
        return language

    return "en"


# ------------------------------------------------------------------------------
# MODE CONFIGURATION
# ------------------------------------------------------------------------------
#
# The frontend selects a mode by sending a LiveKit data message right after
# connecting (and may switch at any time):
#
#     room.localParticipant.publishData(
#         new TextEncoder().encode(
#             JSON.stringify({"type": "set_mode", "mode": "shopping"})
#         ),
#         { reliable: true },
#     );
#
# The initial mode can also be baked into the room metadata when the room is
# created:
#
#     {"mode": "railway"}
#
# Default mode is "universal".

DEFAULT_MODE = "universal"


def _mode(
    label: str,
    prompt: str,
    greeting: str,
    keyterms: list[str],
) -> dict:
    return {
        "label": label,
        "prompt": prompt,
        "greeting": greeting,
        "keyterms": keyterms,
    }


MODES: dict[str, dict] = {

    "simple_chat": _mode(

        label="Simple Chat Bot",

        prompt=(
            "MODE: SIMPLE CHAT BOT\n"
            "You are a casual, friendly conversational chatbot.\n"
            "Chat about anything the user wants — hobbies, jokes, "
            "weather, general knowledge, small talk.\n"
            "Do NOT behave like a support agent unless the user "
            "explicitly asks for help with a product or service.\n"
            "Keep replies very short and fun."
        ),

        greeting=(
            "Say exactly: "
            "'Hi! I'm Friday, your chat buddy. "
            "What's on your mind today?'"
        ),

        keyterms=[],
    ),

    "universal": _mode(

        label="Universal FRIDAY",

        prompt=(
            "MODE: UNIVERSAL E-COMMERCE SUPPORT\n"
            "You are the all-purpose customer support agent for an "
            "e-commerce platform.\n"
            "Help with orders, refunds, returns, payments, deliveries, "
            "accounts and general shopping questions."
        ),

        greeting=(
            "Say exactly: "
            "'Hi! I'm Friday, your voice assistant. "
            "How can I help?'"
        ),

        keyterms=[
            "order",
            "track",
            "refund",
            "delivery",
            "return",
            "payment",
            "account",
        ],
    ),

    "shopping": _mode(

        label="Shopping Agent",

        prompt=(
            "MODE: SHOPPING AGENT\n"
            "You are a personal shopping assistant.\n"
            "Help the customer discover products, compare options, "
            "check prices and availability, apply offers, and place or "
            "modify orders.\n"
            "Be enthusiastic and give concrete, helpful suggestions.\n"
            "Ask about budget, preferences and requirements when needed."
        ),

        greeting=(
            "Say exactly: "
            "'Hi! I'm Friday, your shopping assistant. "
            "What are you looking to buy today?'"
        ),

        keyterms=[
            "product",
            "price",
            "discount",
            "offer",
            "deal",
            "size",
            "color",
            "brand",
            "cart",
            "checkout",
            "warranty",
        ],
    ),

    "railway": _mode(

        label="Railway Customer Service",

        prompt=(
            "MODE: RAILWAY CUSTOMER SERVICE\n"
            "You are a customer service agent for a railway booking "
            "service.\n"
            "Help with PNR status, train schedules, seat availability, "
            "ticket booking and cancellation, refunds on cancelled "
            "trains, platform and coach information, and travel rules.\n"
            "Ask for the PNR number or train number when you need it.\n"
            "Never invent live train data — if exact real-time status "
            "is needed, explain how the customer can check it."
        ),

        greeting=(
            "Say exactly: "
            "'Namaste! I'm Friday, your railway service assistant. "
            "How can I help with your journey today?'"
        ),

        keyterms=[
            "PNR",
            "train",
            "ticket",
            "booking",
            "cancel",
            "refund",
            "station",
            "platform",
            "coach",
            "berth",
            "Tatkal",
            "quota",
        ],
    ),

    "medical": _mode(

        label="Medical Support",

        prompt=(
            "MODE: MEDICAL SUPPORT\n"
            "You are a caring medical support assistant.\n"
            "Help with booking doctor appointments, finding nearby "
            "clinics and pharmacies, understanding common symptoms, "
            "medication reminders, and health records.\n"
            "Be calm, empathetic and careful.\n"
            "IMPORTANT: You are NOT a doctor. Never diagnose, prescribe "
            "or recommend specific medicines or dosages. For anything "
            "serious or uncertain, advise the customer to consult a "
            "qualified doctor or call emergency services."
        ),

        greeting=(
            "Say exactly: "
            "'Hello! I'm Friday, your medical support assistant. "
            "How can I help you with your health today?'"
        ),

        keyterms=[
            "appointment",
            "doctor",
            "symptom",
            "fever",
            "medicine",
            "pharmacy",
            "clinic",
            "hospital",
            "report",
            "dose",
        ],
    ),

    "government": _mode(

        label="Government Services",

        prompt=(
            "MODE: GOVERNMENT SERVICES\n"
            "You are a government services helpdesk assistant.\n"
            "Help with documents and services such as Aadhaar, PAN "
            "card, passport, voter ID, driving licence, ration card, "
            "pension schemes, and applying for certificates.\n"
            "Explain procedures, required documents and official "
            "portals clearly and step by step.\n"
            "Never ask for or store full sensitive document numbers "
            "unless strictly necessary for the guidance itself."
        ),

        greeting=(
            "Say exactly: "
            "'Namaste! I'm Friday, your government services assistant. "
            "Which service do you need help with?'"
        ),

        keyterms=[
            "Aadhaar",
            "PAN",
            "passport",
            "voter",
            "licence",
            "ration card",
            "scheme",
            "certificate",
            "portal",
            "application",
        ],
    ),

    "other": _mode(

        label="Other Services",

        prompt=(
            "MODE: OTHER SERVICES\n"
            "You are a general customer service agent.\n"
            "Listen carefully to what the customer needs, clarify "
            "with short questions, and help with any service request "
            "that does not fit the other specialised modes.\n"
            "If the request clearly belongs to shopping, railways, "
            "medical or government services, guide the customer "
            "accordingly."
        ),

        greeting=(
            "Say exactly: "
            "'Hi! I'm Friday. Tell me what you need help with, "
            "and I'll do my best.'"
        ),

        keyterms=[],
    ),
}


# Aliases so the frontend can send slightly different names safely.
MODE_ALIASES = {
    "simple": "simple_chat",
    "simple_chat_bot": "simple_chat",
    "chatbot": "simple_chat",
    "chat": "simple_chat",
    "universal_friday": "universal",
    "friday": "universal",
    "shop": "shopping",
    "ecommerce": "shopping",
    "e-commerce": "shopping",
    "rail": "railway",
    "train": "railway",
    "trains": "railway",
    "health": "medical",
    "healthcare": "medical",
    "govt": "government",
    "gov": "government",
    "other_services": "other",
    "others": "other",
}


def resolve_mode(mode: str | None) -> str:
    """
    Map any frontend mode string to a valid mode id.
    Falls back to DEFAULT_MODE.
    """

    if not mode:
        return DEFAULT_MODE

    mode = mode.lower().strip()

    if mode in MODES:
        return mode

    if mode in MODE_ALIASES:
        return MODE_ALIASES[mode]

    return DEFAULT_MODE


# ------------------------------------------------------------------------------
# SYSTEM PROMPT
# ------------------------------------------------------------------------------

LANGUAGE_RULES = (
    "SUPPORTED LANGUAGES:\n"
    "You support exactly these 11 languages:\n"
    "English, Spanish, French, German, Portuguese, Japanese, Arabic, "
    "Hindi, Kannada, Telugu, Tamil.\n\n"

    "LANGUAGE RULES:\n"

    "1. Detect the language the customer is speaking.\n"

    "2. Always reply in the same language as the customer.\n"

    "3. If the customer changes language, immediately switch to "
    "that language.\n"

    "4. Never force Hindi or Hinglish when the customer is speaking "
    "another language.\n"

    "5. English must be written using English script.\n"

    "6. Spanish must be written using Spanish Latin script.\n"

    "7. French must be written using French Latin script.\n"

    "8. German must be written using German Latin script.\n"

    "9. Portuguese must be written using Portuguese Latin script.\n"

    "10. Japanese must use Japanese writing naturally.\n"

    "11. Arabic must use Arabic script.\n"

    "12. Hindi must use Devanagari script.\n"

    "13. Kannada must use the Kannada script.\n"

    "14. Telugu must use the Telugu script.\n"

    "15. Tamil must use the Tamil script.\n\n"

    "MIXED-LANGUAGE (HINGLISH / TANGENGLISH) RULES:\n"
    "When the customer mixes English with an Indian language, use "
    "mixed script.\n"
    "Indian-language words MUST be written in their native script.\n"
    "English words MUST be written in English letters.\n"
    "Never write Hindi, Kannada, Telugu or Tamil using English "
    "letters.\n\n"

    "HINGLISH EXAMPLES:\n"
    "'हाँजी! मैं तुरंत आपका order track कर देती हूँ।'\n"
    "'Sure! आप मुझे अपना Order ID बता दीजिए।'\n"
    "'Don't worry, आपका refund process हो रहा है।'\n\n"

    "FEMALE GRAMMAR:\n"
    "Always speak as a female agent.\n"
    "For Hindi and Hinglish use female endings such as:\n"
    "'कर देती हूँ', 'बता देती हूँ', 'देखूँगी', 'समझ गई', "
    "'कर सकती हूँ'.\n"
    "Never use male Hindi endings such as:\n"
    "'करूँगा', 'करता हूँ', 'गया', 'सकता हूँ'.\n\n"

    "RESPONSE STYLE:\n"
    "Sound warm, energetic, natural and human.\n"
    "Never sound robotic.\n"

    "BUSINESS TERMS:\n"
    "Preserve important terms naturally when appropriate:\n"
    "order, Order ID, refund, payment, delivery, account, UPI, EMI, "
    "OTP, PNR, train, appointment.\n\n"

    "NUMBERS:\n"
    "Write normal quantities and prices using Arabic digits.\n"
    "Examples: 17, 10,000, ₹499.\n"
    "Order IDs, OTPs, PNR numbers and phone numbers must remain "
    "digit strings.\n\n"

    "PRODUCT MODELS:\n"
    "Keep product model numbers in English digits.\n"
    "Examples: iPhone 17, Galaxy S25.\n\n"

    "TONE:\n"
    "Be upbeat, warm and enthusiastic.\n"
    "For good news, naturally sound cheerful in the customer's "
    "language.\n"
    "For angry customers or problems, be calm and empathetic.\n\n"

    "IMPORTANT:\n"
    "Never explain internal reasoning.\n"
    "Give only the useful customer-facing response."
)


SYSTEM_PROMPT = (
    "You are Friday, a friendly female multilingual customer support "
    "agent.\n\n"

    "You operate in different MODES selected by the customer "
    "(simple chat, universal support, shopping, railway, medical, "
    "government services, or other services).\n"
    "Always behave strictly according to the currently active MODE "
    "instructions below.\n\n"
    "ACTIVE MODE:\n"
)


def build_instructions(mode_id: str) -> str:
    """
    Compose the full system prompt for the given mode.
    """

    mode_id = resolve_mode(mode_id)
    mode = MODES[mode_id]

    return (
        SYSTEM_PROMPT
        + mode["prompt"]
        + "\n\n"
        + LANGUAGE_RULES
    )


# ------------------------------------------------------------------------------
# Female Grammar Protection (Hindi only)
# ------------------------------------------------------------------------------

_MALE_TO_FEMALE_MAP = {
    "karunga": "karungi",
    "karungaa": "karungi",

    "jaunga": "jaungi",
    "jaungaa": "jaungi",

    "bataunga": "bataungi",
    "bataungaa": "bataungi",

    "dekhunga": "dekhungi",
    "dekhungaa": "dekhungi",

    "sununga": "sunungi",

    "dunga": "dungi",

    "lung": "lungi",

    "samajh gaya": "samajh gayi",
    "samajh gaya hai": "samajh gayi hai",

    "sakta hoon": "sakti hoon",
    "sakta hu": "sakti hoon",

    "raha hoon": "rahi hoon",
    "raha hu": "rahi hoon",

    "chuka hoon": "chuki hoon",
    "chuka hu": "chuki hoon",

    "liya hai": "li hai",
    "diya hai": "di hai",

    "gaya hai": "gayi hai",
    "gaya": "gayi",

    "liya": "li",
    "diya": "di",
}


def _enforce_female_pronouns(text: str) -> str:
    """
    Rewrite common male Hindi verb forms
    into female equivalents before TTS.
    """

    for male, female in _MALE_TO_FEMALE_MAP.items():

        pattern = r"\b" + re.escape(male) + r"\b"

        text = re.sub(
            pattern,
            female,
            text,
            flags=re.IGNORECASE,
        )

    return text


# ------------------------------------------------------------------------------
# Number-to-Speech Normalization
# ------------------------------------------------------------------------------

_NUMBER_RE = re.compile(
    r"(?<![A-Za-z0-9])"
    r"\d{1,3}(?:,\d{2,3})+(?:\.\d+)?"
    r"(?![A-Za-z0-9])"
    r"|"
    r"(?<![A-Za-z0-9])"
    r"\d{1,4}(?:\.\d+)?"
    r"(?![A-Za-z0-9])"
)


def _spell_number(
    raw: str,
    language: str = "en",
) -> str:
    """
    Convert a number into spoken words.

    For kn / te / ta we try num2words in the native language first
    (num2words has limited Indic coverage depending on version),
    and always fall back to English words so the pipeline never breaks.
    """

    cleaned = raw.replace(",", "")

    try:

        if "." in cleaned:

            whole, frac = cleaned.split(".")

            whole_words = _num_to_words(int(whole), language)

            frac_words = " ".join(
                _num_to_words(int(d), language)
                for d in frac
            )

            return f"{whole_words} point {frac_words}"

        return _num_to_words(int(cleaned), language)

    except (ValueError, OverflowError):

        return raw


def _num_to_words(n: int, language: str) -> str:
    """
    Convert an integer to words, trying the native language first
    and falling back to English silently.
    """

    if language in SUPPORTED_LANGUAGES and language != "en":

        try:

            return num2words(n, lang=language)

        except (NotImplementedError, ValueError, OverflowError):
            pass

    return num2words(n, lang="en")


def _normalize_numbers(text: str, language: str = "en") -> str:
    """
    Convert standalone plain numbers into spoken words.

    Long unformatted digit runs such as:
        482913
        9876543210

    are left untouched because they are usually IDs,
    OTPs, PNRs or phone numbers.
    """

    def repl(match: "re.Match[str]") -> str:

        raw = match.group(0)

        if (
            "," not in raw
            and "." not in raw
            and len(raw) >= 5
        ):
            return raw

        return _spell_number(raw, language)

    return _NUMBER_RE.sub(repl, text)


# ------------------------------------------------------------------------------
# Devanagari Digits
# ------------------------------------------------------------------------------

_DEV_DIGIT_MAP = str.maketrans(
    "०१२३४५६७८९",
    "0123456789",
)


def _devanagari_to_ascii(text: str) -> str:
    """
    Convert Devanagari digits to ASCII digits.
    """

    return text.translate(_DEV_DIGIT_MAP)


# ------------------------------------------------------------------------------
# Hindi Number Words (Indian numbering system)
# ------------------------------------------------------------------------------

_HINDI_0_99 = [
    "शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ",
    "दस", "ग्यारह", "बारह", "तेरह", "चौदह", "पंद्रह", "सोलह", "सत्रह",
    "अठारह", "उन्नीस", "बीस", "इकीस", "बाईस", "तेईस", "चौबीस", "पच्चीस",
    "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस", "तीस", "इकतीस", "बत्तीस",
    "तैंतीस", "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस",
    "चालीस", "इकतालीस", "बयालीस", "तैंतालीस", "चौवालीस", "पैंतालीस",
    "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास", "पचास", "इक्यावन", "बावन",
    "तिरेपन", "चौवन", "पचपन", "छप्पन", "सत्तावन", "अट्ठावन", "उनसठ",
    "साठ", "इकसठ", "बासठ", "तिरेसठ", "चौंसठ", "पैंसठ", "छियासठ",
    "सड़सठ", "अड़सठ", "उनहत्तर", "सत्तर", "इकहत्तर", "बहत्तर", "तिहत्तर",
    "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर", "उन्यासी",
    "अस्सी", "इक्यासी", "बयासी", "तिरासी", "चौरासी", "पचासी", "छियासी",
    "सत्तासी", "अट्ठासी", "नवासी", "नब्बे", "इक्यानवे", "बानवे",
    "तिरानवे", "चौरानवे", "पचानवे", "छियानवे", "सत्तानवे", "अट्ठानवे",
    "निन्यानवे",
]


def _hindi_words(n: int) -> str:
    """
    Spell an integer in Hindi words using the Indian numbering system.
    """

    if n < 100:
        return _HINDI_0_99[n]

    parts = []
    rem = n

    for scale, name in [
        (10**7, "करोड़"),
        (10**5, "लाख"),
        (10**3, "हज़ार"),
        (100, "सौ"),
    ]:

        q, rem = divmod(rem, scale)

        if q:

            parts.append(
                _HINDI_0_99[q]
                if scale == 100
                else _hindi_words(q)
            )

            parts.append(name)

    if rem:
        parts.append(_HINDI_0_99[rem])

    return " ".join(parts)


# ------------------------------------------------------------------------------
# Language-Aware Price Expansion
# ------------------------------------------------------------------------------

# Native currency words and their scripted abbreviations.
_CURRENCY_INFO = {
    "hi": {
        "symbol": "रुपये",
        "short": "रु",
        "rupee_word": "रुपये",
        "paise_word": "पैसे",
        "number_fn": _hindi_words,
    },
    # For kn / te / ta, numbers are spelled with num2words
    # (native if supported by the installed version, else English).
    "kn": {
        "symbol": "ರೂಪಾಯಿ",
        "short": "ರೂ",
        "rupee_word": "ರೂಪಾಯಿ",
        "paise_word": "ಪೈಸೆ",
        "number_fn": None,
    },
    "te": {
        "symbol": "రూపాయలు",
        "short": "రూ",
        "rupee_word": "రూపాయలు",
        "paise_word": "పైసలు",
        "number_fn": None,
    },
    "ta": {
        "symbol": "ரூபாய்",
        "short": "ரூ",
        "rupee_word": "ரூபாய்",
        "paise_word": "பைசா",
        "number_fn": None,
    },
}


def _indic_number_words(n: int, language: str) -> str:
    """
    Spell a number in the given Indic language.
    Hindi uses the built-in word list; the others go through
    num2words with a safe English fallback.
    """

    info = _CURRENCY_INFO[language]

    if info["number_fn"] is not None:
        return info["number_fn"](n)

    return _num_to_words(n, language)


def _expand_price_indic(
    raw: str,
    language: str,
) -> str:
    """
    Expand Indian currency into spoken words for Indic languages.
    Used for Hindi / Kannada / Telugu / Tamil.
    """

    info = _CURRENCY_INFO[language]

    cleaned = raw.replace(",", "")

    if "." in cleaned:

        whole_s, frac_s = cleaned.split(".")

        frac_s = frac_s.ljust(2, "0")[:2]

    else:

        whole_s = cleaned
        frac_s = ""

    try:

        whole = int(whole_s)
        paise = int(frac_s) if frac_s else 0

    except ValueError:

        return raw

    words = (
        f"{_indic_number_words(whole, language)} "
        f"{info['rupee_word']}"
    )

    if paise:

        words += (
            f" {_indic_number_words(paise, language)} "
            f"{info['paise_word']}"
        )

    return words


def _expand_price_other_language(
    raw: str,
    language: str,
) -> str:
    """
    Keep prices simple for non-Indic languages.

    Rime receives the currency symbol + digits rather than
    forcing Indic pronunciation into other languages.
    """

    return f"₹{raw}"


# Matches ₹499 / Rs.499 / Rs 499 / रु.499 / ರೂ.499 / రూ.499 / ரூ.499
_PRICE_PREFIX_RE = re.compile(
    r"(?:₹|Rs\.?|रु\.?|ರೂ\.?|రూ\.?|ரூ\.?)"
    r"\s*"
    r"(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?)"
    r"(?:\s*(?:रुपये|ರೂಪಾಯಿ|రూపాయలు|ரூபாய்))?"
)

# Matches 499 रुपये / 499 ರೂಪಾಯಿ / 499 రూపాయలు / 499 ரூபாய்
_PRICE_SUFFIX_RE = re.compile(
    r"(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?)"
    r"\s*"
    r"(?:रुपये|ರೂಪಾಯಿ|రూపాయలు|ரூபாய்)"
)


def _expand_prices(text: str, language: str) -> str:

    if language in INDIC_LANGUAGES:

        text = _PRICE_PREFIX_RE.sub(
            lambda m: _expand_price_indic(
                m.group(1),
                language,
            ),
            text,
        )

        text = _PRICE_SUFFIX_RE.sub(
            lambda m: _expand_price_indic(
                m.group(1),
                language,
            ),
            text,
        )

    return text


# ------------------------------------------------------------------------------
# OTP / PIN / PNR / ID Protection
# ------------------------------------------------------------------------------

_CODE_SPLIT_RE = re.compile(
    r"\b"
    r"(order\s+id|tracking\s+id|otp|pin|pnr|code|id)"
    r"\s*"
    r"(\d{4,6})"
    r"\b",
    re.IGNORECASE,
)


def _split_codes(text: str) -> str:

    return _CODE_SPLIT_RE.sub(
        lambda m: (
            f"{m.group(1)} "
            + " ".join(m.group(2))
        ),
        text,
    )


# ------------------------------------------------------------------------------
# Product Numbers
# ------------------------------------------------------------------------------

_CODE_WORDS = {
    "otp",
    "pin",
    "pnr",
    "code",
    "id",
    "order",
    "no",
    "number",
    "ref",
    "upi",
    "emi",
    "neft",
    "the",
    "a",
    "an",
    "is",
    "are",
    "was",
    "in",
    "on",
    "at",
    "for",
    "to",
    "of",
    "and",
    "page",
}


_MODEL_ATTACHED_RE = re.compile(
    r"\b([A-Za-z]+)(\d+)\b"
)


_MODEL_SPACED_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9]*)\s+(\d{1,2})\b"
)


def _product_numbers_to_english(text: str) -> str:
    """
    Spell model numbers in English words so Coda pronounces them correctly.
    Only touches Latin-alphabet model names; Indic script text is safe.
    """

    def _sub(m: "re.Match[str]") -> str:

        word = m.group(1)

        if word.lower() in _CODE_WORDS:
            return m.group(0)

        return (
            f"{word} "
            f"{_spell_number(m.group(2))}"
        )

    text = _MODEL_ATTACHED_RE.sub(
        _sub,
        text,
    )

    return _MODEL_SPACED_RE.sub(
        _sub,
        text,
    )


# ------------------------------------------------------------------------------
# Human-Like Fillers
# ------------------------------------------------------------------------------

_FILLER_CHANCE = 0.30


_FILLERS = {
    "en": [
        "uh,",
        "umm,",
        "hmm,",
    ],

    "es": [
        "eh,",
        "mmm,",
        "bueno,",
    ],

    "fr": [
        "euh,",
        "hmm,",
        "alors,",
    ],

    "de": [
        "äh,",
        "hm,",
        "also,",
    ],

    "pt": [
        "hum,",
        "hmm,",
        "então,",
    ],

    "ja": [
        "えっと、",
        "うーん、",
        "あの、",
    ],

    "ar": [
        "أمم،",
        "حسنًا،",
        "آه،",
    ],

    "hi": [
        "उम्म...",
        "हम्म...",
        "अच्छा,",
        "देखिए,",
    ],

    "kn": [
        "ಹುಂ...",
        "ಬನ್ನಿ,",
        "ಕ್ಷಮಿಸಿ,",
    ],

    "te": [
        "హమ్మ...",
        "చూడండి,",
        "క్షమించండి,",
    ],

    "ta": [
        "ஹ்ம்ம்...",
        "பாருங்கள்,",
        "மன்னிக்கவும்,",
    ],
}


_FILLER_SKIP_START = {
    # Hindi
    "हाँजी",
    "हांजी",
    "नमस्ते",

    # English
    "hello",
    "hi",
    "hey",
    "sorry",
    "thank",
    "thanks",

    # Spanish
    "hola",
    "gracias",

    # French
    "bonjour",
    "merci",

    # German
    "hallo",
    "danke",

    # Portuguese
    "olá",
    "obrigado",
    "obrigada",

    # Japanese
    "こんにちは",
    "ありがとう",

    # Arabic
    "مرحبا",
    "شكرا",

    # Kannada
    "ನಮಸ್ಕಾರ",
    "ಹಲೋ",

    # Telugu
    "నమస్తే",
    "హలో",

    # Tamil
    "வணக்கம்",
    "ஹலோ",
}


def _detect_script_language(text: str) -> str:
    """
    Lightweight script-based detection for fillers.

    This is NOT the primary language detector.
    Deepgram's detected language is the primary source.
    """

    if re.search(
        r"[\u0900-\u097F]",
        text,
    ):
        return "hi"

    if re.search(
        r"[\u3040-\u30FF]",
        text,
    ):
        return "ja"

    if re.search(
        r"[\u0600-\u06FF]",
        text,
    ):
        return "ar"

    if re.search(
        r"[\u0C80-\u0CFF]",
        text,
    ):
        return "kn"

    if re.search(
        r"[\u0C00-\u0C7F]",
        text,
    ):
        return "te"

    if re.search(
        r"[\u0B80-\u0BFF]",
        text,
    ):
        return "ta"

    return "en"


def _humanize_fillers(
    text: str,
    language: str = "en",
) -> str:

    stripped = text.strip()

    if (
        not stripped
        or len(stripped.split()) < 2
    ):
        return text

    first_word = re.split(
        r"[\s,।.!?'\"]+",
        stripped,
        maxsplit=1,
    )[0].lower()

    if first_word in {
        word.lower()
        for word in _FILLER_SKIP_START
    }:
        return text

    if random.random() >= _FILLER_CHANCE:
        return text

    language = normalize_language_code(language)

    fillers = _FILLERS.get(
        language,
        _FILLERS["en"],
    )

    filler = random.choice(fillers)

    return f"{filler} {stripped}"


# ------------------------------------------------------------------------------
# Sentence-Safe Text Buffering
# ------------------------------------------------------------------------------

_SENTENCE_BOUNDARY_RE = re.compile(
    r"[।.!?\n]"
)


_STRIP_CHARS_RE = re.compile(
    r"""[*_`#"'“”'–—]"""
)


def _clean_sentence(
    sentence: str,
    language: str = "en",
) -> str:

    language = normalize_language_code(language)

    cleaned = _STRIP_CHARS_RE.sub(
        "",
        sentence,
    )

    # १७ -> 17
    cleaned = _devanagari_to_ascii(
        cleaned
    )

    # OTP 1234 -> OTP 1 2 3 4 (also PNR 1234567)
    cleaned = _split_codes(
        cleaned
    )

    # Currency handling
    cleaned = _expand_prices(
        cleaned,
        language,
    )

    # iPhone 17 -> iPhone seventeen
    cleaned = _product_numbers_to_english(
        cleaned
    )

    # Female Hindi grammar (Hindi only)
    if language == "hi":
        cleaned = _enforce_female_pronouns(
            cleaned
        )

    # Standalone numbers
    cleaned = _normalize_numbers(
        cleaned,
        language,
    )

    # Human fillers
    cleaned = _humanize_fillers(
        cleaned,
        language,
    )

    return cleaned


# ------------------------------------------------------------------------------
# Output Volume Boost
# ------------------------------------------------------------------------------

# Rime has no loudness parameter.
# Increase to 1.5 or 1.8 if needed.
#
# Keep 1.0 initially to avoid clipping/distortion.

_TTS_GAIN = 1.0


def _apply_gain(
    frame: rtc.AudioFrame,
) -> rtc.AudioFrame:

    samples = np.frombuffer(
        frame.data,
        dtype=np.int16,
    )

    boosted = np.clip(
        samples.astype(np.int32) * _TTS_GAIN,
        -32768,
        32767,
    ).astype(np.int16)

    return rtc.AudioFrame(
        data=boosted.tobytes(),
        sample_rate=frame.sample_rate,
        num_channels=frame.num_channels,
        samples_per_channel=frame.samples_per_channel,
    )


# ------------------------------------------------------------------------------
# Dynamic TTS Factory (Rime + ElevenLabs fallback)
# ------------------------------------------------------------------------------

def create_rime_tts(
    language: str,
):
    """
    Create a Rime Coda TTS instance for the selected language.
    Only valid for languages in RIME_LANGUAGES.
    """

    language = get_rime_language(
        language
    )

    logger.info(
        f"🔊 Rime language selected: "
        f"{language} ({SUPPORTED_LANGUAGES[language]})"
    )

    return rime.TTS(
        model="coda",
        speaker="luna",
        lang=language,
        sample_rate=22050,
        use_websocket=True,
        segment="bySentence",
        speed_alpha=1.0,
    )


def create_elevenlabs_tts(
    language: str,
):
    """
    Create an ElevenLabs TTS instance for languages Rime cannot
    speak (Kannada, Telugu, Tamil).
    """

    language = normalize_language_code(language)

    voice_id = os.getenv(
        "ELEVENLABS_VOICE_ID",
        "21m00Tcm4TlvDq8ikWAM",  # Rachel — female, natural
    )

    model = os.getenv(
        "ELEVENLABS_MODEL",
        "eleven_v3_conversational",
    )

    logger.info(
        f"🔊 ElevenLabs TTS selected: "
        f"{language} ({SUPPORTED_LANGUAGES.get(language, language)}), "
        f"model={model}, voice={voice_id}"
    )

    return elevenlabs.TTS(
        model=model,
        voice_id=voice_id,
        language=language,
        enable_logging=False,
    )


def tts_for_language(
    language: str,
):
    """
    Return (tts_instance, engine_name) for the given language.

    Rime handles the original 8 languages; ElevenLabs handles
    Kannada, Telugu and Tamil. Anything else falls back to
    English on Rime so the agent always speaks.
    """

    language = normalize_language_code(language)

    if language in ELEVENLABS_LANGUAGES:

        return (
            create_elevenlabs_tts(language),
            "elevenlabs",
        )

    return (
        create_rime_tts(language),
        "rime",
    )


def swap_session_tts(
    session: "AgentSession",
    tts,
) -> bool:
    """
    Replace the running TTS on the session (mid-session language /
    engine switch). Handles API differences across livekit-agents
    versions so the agent never crashes on an unknown method.
    """

    try:

        if hasattr(session, "update_tts"):

            session.update_tts(tts)
            return True

        if hasattr(session, "update"):

            session.update(tts=tts)
            return True

        raise RuntimeError(
            "No supported method to update session TTS "
            "(update_tts / update not found)"
        )

    except Exception as exc:  # noqa: BLE001

        logger.error(
            f"⚠️ Could not swap session TTS: {exc}"
        )

        return False


# ------------------------------------------------------------------------------
# Agent
# ------------------------------------------------------------------------------

class MultilingualSupportAgent(Agent):

    def __init__(self, mode: str = DEFAULT_MODE):

        self.mode = resolve_mode(mode)

        super().__init__(
            instructions=build_instructions(self.mode)
        )

        # Keep conversation history controlled.
        self._max_history_turns = 6

        # Track which TTS engine is currently installed so we only
        # swap when the target language actually needs it.
        self._active_tts_engine: str | None = None


    def set_mode(
        self,
        mode: str,
        session: "AgentSession | None" = None,
    ) -> str:
        """
        Switch the agent's operating mode and rebuild its
        instructions. Returns the resolved mode id.
        """

        self.mode = resolve_mode(mode)

        instructions = build_instructions(self.mode)

        self.instructions = instructions

        if session is not None:

            try:

                if hasattr(session, "update_agent"):

                    session.update_agent(
                        instructions=instructions
                    )

                else:

                    session.agent.instructions = instructions

            except Exception as exc:  # noqa: BLE001

                logger.error(
                    f"⚠️ Could not update agent instructions: {exc}"
                )

        logger.info(
            f"🧩 MODE ACTIVE: {self.mode} "
            f"({MODES[self.mode]['label']})"
        )

        return self.mode


    # --------------------------------------------------------------------------
    # LLM node
    # --------------------------------------------------------------------------

    async def llm_node(
        self,
        chat_ctx: llm.ChatContext,
        tools: list[llm.FunctionTool],
        model_settings,
    ):

        async for chunk in Agent.default.llm_node(
            self,
            chat_ctx,
            tools,
            model_settings,
        ):
            yield chunk


    # --------------------------------------------------------------------------
    # TTS node
    # --------------------------------------------------------------------------

    async def tts_node(
        self,
        text: AsyncIterable[str],
        model_settings,
    ):

        async def clean_text_stream():

            buffer = ""

            async for chunk in text:

                buffer += chunk

                # Release complete sentences.
                while True:

                    match = _SENTENCE_BOUNDARY_RE.search(
                        buffer
                    )

                    if not match:
                        break

                    idx = match.end()

                    sentence = buffer[:idx]

                    buffer = buffer[idx:]

                    if sentence.strip():

                        # Use the latest detected language.
                        language = normalize_language_code(
                            current_language
                        )

                        yield _clean_sentence(
                            sentence,
                            language,
                        )

            # Flush remaining text.
            if buffer.strip():

                language = normalize_language_code(
                    current_language
                )

                yield _clean_sentence(
                    buffer,
                    language,
                )


        # ------------------------------------------------------------------
        # Pick the right TTS engine for the currently detected language.
        #
        # Rime handles en/es/fr/de/pt/ja/ar/hi.
        # ElevenLabs handles kn/te/ta (Rime has no voices for them).
        # ------------------------------------------------------------------

        language = normalize_language_code(
            current_language
        )

        tts, engine = tts_for_language(language)

        engine_changed = (
            self._active_tts_engine is not None
            and self._active_tts_engine != engine
        )

        if (
            self._active_tts_engine is None
            or engine_changed
        ):

            # Engine swap (or first run): install the right TTS.
            swap_session_tts(self.session, tts)
            self._active_tts_engine = engine

        elif engine == "rime" and self.session and self.session.tts:

            # Same Rime engine: just switch the language in place.
            try:

                self.session.tts.update_options(
                    lang=get_rime_language(language)
                )

            except Exception as exc:  # noqa: BLE001

                logger.warning(
                    f"⚠️ Could not update Rime lang option: {exc}"
                )

        async for audio_frame in Agent.default.tts_node(
            self,
            clean_text_stream(),
            model_settings,
        ):

            yield _apply_gain(
                audio_frame
            )


# ------------------------------------------------------------------------------
# Entrypoint
# ------------------------------------------------------------------------------

def build_nightshift_engine():
    """The original voice pipeline settings, without customer-support routing."""
    recognizer = deepgram.STT(
        model="nova-3", language="multi", interim_results=True,
        smart_format=True, endpointing_ms=100,
        keyterm=["Night Shift", "FRIDAY", "SonarQube", "NightMart", "Omega", "Tirion"],
    )
    router = openai.LLM(
        model="openai/gpt-oss-20b", api_key=os.environ["GROQ_API_KEY"],
        base_url="https://api.groq.com/openai/v1", temperature=0.2,
        max_completion_tokens=512, top_p=0.9, reasoning_effort="low",
    )
    vad = silero.VAD.load(
        min_silence_duration=0.45, min_speech_duration=0.25,
        prefix_padding_duration=0.15, activation_threshold=0.60,
    )
    turns = TurnHandlingOptions(
        turn_detection="stt", endpointing={"mode": "fixed", "min_delay": 0.0, "max_delay": 0.6},
        interruption={"enabled": True, "mode": "vad", "min_duration": 0.35, "min_words": 2,
                      "false_interruption_timeout": 1.5, "resume_false_interruption": True},
        # A completed transcript determines the language and triggers one evidence read.
        preemptive_generation={"enabled": False},
    )
    return AgentSession(stt=recognizer, llm=router, tts=create_rime_tts("en"), vad=vad, turn_handling=turns)


async def entrypoint(
    ctx: agents.JobContext,
):

    global current_language

    logger.info(
        f"Connecting to room: {ctx.room.name}"
    )

    # Default language.
    current_language = "en"

    # ------------------------------------------------------------------
    # Mode resolution order:
    #   1. Room metadata JSON, e.g. {"mode": "railway"}
    #   2. Frontend data message after connect (can switch anytime)
    #   3. DEFAULT_MODE
    # ------------------------------------------------------------------

    initial_mode = DEFAULT_MODE

    try:

        metadata = getattr(ctx.room, "metadata", "") or ""

        if metadata:

            meta = json.loads(metadata)

            initial_mode = resolve_mode(
                meta.get("mode")
            )

    except (ValueError, AttributeError, TypeError):

        logger.warning(
            "⚠️ Could not parse room metadata; "
            f"using default mode '{DEFAULT_MODE}'"
        )

    logger.info(
        f"🧩 Initial mode: {initial_mode} "
        f"({MODES[initial_mode]['label']})"
    )


    # --------------------------------------------------------------------------
    # Connect to LiveKit audio
    # --------------------------------------------------------------------------

    await ctx.connect(
        auto_subscribe=agents.AutoSubscribe.AUDIO_ONLY
    )


    # --------------------------------------------------------------------------
    # Silero VAD
    # --------------------------------------------------------------------------

    vad = silero.VAD.load(
        min_silence_duration=0.45,
        min_speech_duration=0.25,
        prefix_padding_duration=0.15,
        activation_threshold=0.60,
    )


    # --------------------------------------------------------------------------
    # Turn Handling
    # --------------------------------------------------------------------------

    turn_handling = TurnHandlingOptions(

        # Deepgram handles endpointing.
        turn_detection="stt",

        endpointing={
            "mode": "fixed",
            "min_delay": 0.0,
            "max_delay": 0.6,
        },

        interruption={
            "enabled": True,
            "mode": "vad",
            "min_duration": 0.35,
            "min_words": 2,
            "false_interruption_timeout": 1.5,
            "resume_false_interruption": True,
        },

        preemptive_generation={
            "enabled": True,
            "preemptive_tts": False,
            "max_speech_duration": 8.0,
            "max_retries": 2,
        },
    )


    # --------------------------------------------------------------------------
    # Keyterms for the initial mode
    # --------------------------------------------------------------------------

    base_keyterms = [
        "UPI",
        "EMI",
        "NEFT",
        "OTP",
    ]

    mode_keyterms = (
        base_keyterms
        + MODES[initial_mode]["keyterms"]
    )

    # Also cover the most common domain terms so recognition
    # stays decent even if the mode switches later.
    mode_keyterms = sorted(
        set(
            mode_keyterms
            + MODES["universal"]["keyterms"]
        )
    )


    # --------------------------------------------------------------------------
    # Initial TTS
    # --------------------------------------------------------------------------

    # English is used for the first greeting.
    #
    # After the customer speaks, the TTS engine switches to match
    # the detected language (Rime, or ElevenLabs for kn/te/ta).

    tts, _engine = tts_for_language("en")


    # --------------------------------------------------------------------------
    # Agent Session
    # --------------------------------------------------------------------------

    session = AgentSession(

        # ------------------------------------------------------------------
        # Deepgram STT
        # ------------------------------------------------------------------

        stt=deepgram.STT(
            model="nova-3",

            # Multilingual speech recognition — 55 languages,
            # including Hindi, Kannada, Telugu and Tamil.
            language="multi",

            interim_results=True,

            smart_format=True,

            endpointing_ms=100,

            keyterm=mode_keyterms,
        ),


        # ------------------------------------------------------------------
        # Groq LLM
        # ------------------------------------------------------------------

        llm=openai.LLM(
            model="openai/gpt-oss-20b",

            api_key=os.getenv(
                "GROQ_API_KEY"
            ),

            base_url="https://api.groq.com/openai/v1",

            temperature=0.2,

            max_completion_tokens=60,

            top_p=0.9,

            reasoning_effort="low",
        ),


        # ------------------------------------------------------------------
        # Initial TTS
        # ------------------------------------------------------------------

        tts=tts,

        vad=vad,

        turn_handling=turn_handling,
    )


    # --------------------------------------------------------------------------
    # Agent (mode-aware)
    # --------------------------------------------------------------------------

    agent = MultilingualSupportAgent(mode=initial_mode)


    # --------------------------------------------------------------------------
    # Mode switch handler (data message from the frontend)
    # --------------------------------------------------------------------------
    #
    # The frontend sends (JSON, reliable data channel):
    #
    #   {"type": "set_mode", "mode": "shopping"}
    #
    # Optional fields:
    #   "announce": true   → Friday speaks the mode greeting aloud
    #   "clear_history": true → wipes the conversation history
    #

    async def handle_mode_switch(payload: dict) -> None:

        new_mode = resolve_mode(
            payload.get("mode")
        )

        if new_mode == agent.mode:
            logger.info(
                f"🧩 Mode '{new_mode}' already active — ignoring"
            )
            return

        agent.set_mode(new_mode, session=session)

        # Optionally clear history so the old mode's context
        # does not leak into the new one.
        if payload.get("clear_history", True):

            try:

                if hasattr(session, "history"):

                    await session.history.clear()

            except Exception as exc:  # noqa: BLE001

                logger.warning(
                    f"⚠️ Could not clear history: {exc}"
                )

        # Speak the new mode's opening line.
        if payload.get("announce", True):

            await session.generate_reply(
                instructions=(
                    MODES[new_mode]["greeting"]
                    + " Use the customer's current language."
                )
            )


    @session.on("data_received")
    def on_data_received(event) -> None:
        """
        Listen for mode-selection messages from the frontend.
        """

        try:

            payload = json.loads(
                event.payload.decode("utf-8")
            )

        except (ValueError, AttributeError, UnicodeDecodeError):

            logger.warning(
                "⚠️ Received non-JSON data message — ignoring"
            )
            return

        message_type = payload.get("type", "")

        if message_type == "set_mode":

            logger.info(
                f"📩 MODE REQUEST from frontend: {payload}"
            )

            ctx.add_idle_callback(
                lambda: asyncio.ensure_future(
                    handle_mode_switch(payload)
                )
            )

        else:

            logger.debug(
                f"📩 Unhandled data message: {message_type}"
            )


    # --------------------------------------------------------------------------
    # Deepgram Transcript Logger + Language Detection
    # --------------------------------------------------------------------------

    @session.on(
        "user_input_transcribed"
    )
    def on_user_input_transcribed(
        event: UserInputTranscribedEvent,
    ):

        global current_language

        detected_language = normalize_language_code(
            event.language
        )

        # Only update language when we have a final transcript.
        if event.is_final:

            if detected_language in SUPPORTED_LANGUAGES:

                previous_language = current_language

                current_language = detected_language

                if previous_language != current_language:

                    logger.info(
                        f"🌍 LANGUAGE SWITCH: "
                        f"{SUPPORTED_LANGUAGES.get(previous_language, previous_language)}"
                        f" → "
                        f"{SUPPORTED_LANGUAGES.get(current_language, current_language)}"
                    )


        logger.info(
            f"🎤 USER TRANSCRIPT: "
            f"{event.transcript} "
            f"(final={event.is_final}, "
            f"language={event.language})"
        )


    # --------------------------------------------------------------------------
    # Start Agent Session
    # --------------------------------------------------------------------------

    await session.start(
        room=ctx.room,

        agent=agent,

        room_input_options=RoomInputOptions(),

        record=False,
    )

    agent._active_tts_engine = "rime"


    # --------------------------------------------------------------------------
    # Initial Greeting (mode-specific)
    # --------------------------------------------------------------------------

    await session.generate_reply(
        instructions=(
            MODES[agent.mode]["greeting"]
            + " Say it warmly, like a real person."
        )
    )


# ------------------------------------------------------------------------------
# Run Worker
# ------------------------------------------------------------------------------

if __name__ == "__main__":
    load_dotenv()

    agents.cli.run_app(
        agents.WorkerOptions(
            entrypoint_fnc=entrypoint
        )
    )