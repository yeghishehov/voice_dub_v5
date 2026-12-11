// VOICE_DUB_V5 Config & Constants

export const CONFIG = {
    DEFAULT_API_KEY: "",
    MODEL_ID: "gemini-3.1-flash-lite", // Matching VOICE_DUB_V4
    TTS_MODEL_ID: "gemini-3.8-flash-tts",

    // Voice mappings (Gemini TTS multilingual prebuilt voices)
    VOICES: (() => {
        const geminiVoices = {
            "Мужской (Puck — энергичный)": "Puck",
            "Мужской (Charon — информативный)": "Charon",
            "Мужской (Fenrir — выразительный)": "Fenrir",
            "Мужской (Orus — уверенный)": "Orus",
            "Мужской (Alnilam — твёрдый)": "Alnilam",
            "Мужской (Schedar — ровный)": "Schedar",
            "Женский (Kore — уверенный)": "Kore",
            "Женский (Aoede — лёгкий)": "Aoede",
            "Женский (Leda — мягкий)": "Leda",
            "Женский (Zephyr — яркий)": "Zephyr",
            "Женский (Callirrhoe — спокойный)": "Callirrhoe",
            "Женский (Autonoe — тёплый)": "Autonoe"
        };
        return {
            "Русский": { ...geminiVoices },
            "Английский": { ...geminiVoices },
            "Персидский": { ...geminiVoices },
            "Испанский": { ...geminiVoices },
            "Египетский": { ...geminiVoices }
        };
    })(),

    LANG_CODES: {
        "Русский": "ru",
        "Английский": "en",
        "Персидский": "fa",
        "Испанский": "es",
        "Египетский": "ar",
    },

    LANG_NAMES: {
        "Русский": "Russian",
        "Английский": "English",
        "Персидский": "Persian (Farsi)",
        "Испанский": "Spanish",
        "Египетский": "Egyptian Arabic (Masri dialect)",
    },

    LANG_FILE_NAMES: {
        "Русский": "Russian",
        "Английский": "English",
        "Персидский": "Persian",
        "Испанский": "Spanish",
        "Египетский": "Egyptian",
        "Армянский": "Armenian"
    },

    SOURCE_LANGS: {
        "Армянский": {
            "csv_name": "armenian",
            "col_name": "Армянский",
            "prompt_lang": "Armenian (Armenian alphabet)",
        },
        "Русский": {
            "csv_name": "russian",
            "col_name": "Русский",
            "prompt_lang": "Russian (Cyrillic alphabet)",
        },
    }
};
