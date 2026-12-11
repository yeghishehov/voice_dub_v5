// js/tts.js - Client-Side Google Gemini TTS Engine
import { CONFIG } from './config.js';

export class GeminiTTS {
    /**
     * Synthesize text to WAV Blob using Google Gemini TTS API (v1beta).
     * @param {string} text
     * @param {string} voice Prebuilt Gemini voice name (e.g. "Puck", "Kore")
     * @param {string} rate e.g. "+0%", "+10%", "-10%"
     * @param {string} pitch e.g. "+0Hz", "-10Hz", "+10Hz"
     * @param {string} apiKey Gemini API key
     * @param {{targetLang?: string, style?: string}} options
     * @returns {Promise<Blob>}
     */
    static async synthesize(text, voice = "Puck", rate = "+0%", pitch = "+0Hz", apiKey = CONFIG.DEFAULT_API_KEY, options = {}) {
        const cleanText = (text || "").trim();
        if (!cleanText) {
            throw new Error("Text parameter is empty");
        }
        const key = (apiKey || "").trim();
        if (!key) {
            throw new Error("Gemini API key is missing");
        }

        // Fall back to a valid Gemini voice if an old Edge TTS voice ID is present
        const resolvedVoice = (!voice || voice.includes("-") || voice.includes("Neural")) ? "Puck" : voice;
        const modelId = CONFIG.TTS_MODEL_ID || "gemini-3.8-flash-tts";
        // Explicit v1beta endpoint required for gemini-3.8-flash-tts
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(key)}`;

        const stylePrompt = this.buildStylePrompt(options.targetLang, pitch, options.style);
        const textPart = stylePrompt
            ? { text: cleanText, speechMetadata: { style: stylePrompt } }
            : { text: cleanText };

        const requestBody = {
            contents: [
                {
                    role: "user",
                    parts: [textPart]
                }
            ],
            generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName: resolvedVoice
                        }
                    }
                }
            }
        };

        let lastError = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 30000);

                const response = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(requestBody),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (!response.ok) {
                    const errJson = await response.json().catch(() => null);
                    const errMsg = errJson?.error?.message || `HTTP ${response.status} ${response.statusText}`;
                    // Retry on rate limit or transient server errors
                    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
                        lastError = new Error(errMsg);
                        await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
                        continue;
                    }
                    throw new Error(`Gemini TTS API Error: ${errMsg}`);
                }

                const data = await response.json();
                const parts = data?.candidates?.[0]?.content?.parts || [];
                const audioPart = parts.find(p => p.inlineData && p.inlineData.data);

                if (!audioPart) {
                    const finishReason = data?.candidates?.[0]?.finishReason;
                    throw new Error(finishReason
                        ? `No audio returned by Gemini TTS (finishReason: ${finishReason})`
                        : "Empty audio response from Gemini TTS");
                }

                const mimeType = audioPart.inlineData.mimeType || "audio/L16;codec=pcm;rate=24000";
                const rawBytes = this.base64ToUint8Array(audioPart.inlineData.data);
                if (rawBytes.length === 0) {
                    throw new Error("Decoded audio from Gemini TTS is empty");
                }

                // If the API returned a compressed container (MP3/OGG/etc.), return it directly
                if (/audio\/(mpeg|mp3|ogg|webm|aac|flac)/i.test(mimeType) && !this.isRiffWave(rawBytes)) {
                    return new Blob([rawBytes], { type: mimeType.split(';')[0] });
                }

                let sampleRate = this.parseSampleRate(mimeType, 24000);
                let pcmSamples;

                // If the API returned a WAV container, extract strictly the 'data' chunk PCM
                if (this.isRiffWave(rawBytes)) {
                    const parsed = this.extractWavPcm(rawBytes);
                    sampleRate = parsed.sampleRate || sampleRate;
                    pcmSamples = parsed.pcmSamples;
                } else {
                    pcmSamples = new Int16Array(rawBytes.buffer, rawBytes.byteOffset, Math.floor(rawBytes.byteLength / 2));
                }

                if (pcmSamples.length === 0) {
                    throw new Error("Decoded PCM audio from Gemini TTS is empty");
                }

                // Trim trailing hiss/noise and apply smooth fade-in / fade-out
                pcmSamples = this.cleanPcmEdges(pcmSamples, sampleRate);

                // Apply optional speed adjustment if rate != "+0%"
                const speedFactor = this.parseRateFactor(rate);
                if (Math.abs(speedFactor - 1.0) > 0.01) {
                    pcmSamples = this.resamplePcm(pcmSamples, speedFactor);
                }

                return this.pcmToWavBlob(pcmSamples, sampleRate);
            } catch (err) {
                lastError = err;
                if (attempt < 2 && (err.name === "AbortError" || /network|fetch/i.test(err.message))) {
                    await new Promise(r => setTimeout(r, 1200 * (attempt + 1)));
                    continue;
                }
                throw err;
            }
        }

        throw lastError || new Error("Gemini TTS synthesis failed");
    }

    static buildStylePrompt(targetLang, pitch, customStyle) {
        const hints = [];
        if (targetLang) {
            const langDesc = CONFIG.LANG_NAMES?.[targetLang] || targetLang;
            hints.push(`Speak naturally in ${langDesc}`);
        }
        const pitchMap = {
            "-20Hz": "deep bass vocal tone",
            "-10Hz": "low-pitched vocal tone",
            "+10Hz": "bright higher-pitched vocal tone",
            "+20Hz": "high expressive vocal tone"
        };
        if (pitch && pitchMap[pitch]) {
            hints.push(pitchMap[pitch]);
        }
        if (customStyle && customStyle.trim()) {
            hints.push(customStyle.trim());
        }
        return hints.join(", ");
    }

    static parseSampleRate(mimeType, fallback = 24000) {
        const match = String(mimeType).match(/rate=(\d+)/i);
        return match ? parseInt(match[1], 10) : fallback;
    }

    static parseRateFactor(rateStr) {
        if (!rateStr || rateStr === "+0%" || rateStr === "0%") return 1.0;
        const match = String(rateStr).match(/([+-]?\d+)%/);
        if (!match) return 1.0;
        const pct = parseInt(match[1], 10);
        return Math.max(0.5, Math.min(2.0, 1.0 + pct / 100));
    }

    static base64ToUint8Array(base64) {
        const binaryStr = atob(base64);
        const len = binaryStr.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
        }
        return bytes;
    }

    static isRiffWave(bytes) {
        return bytes.length >= 12 &&
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
            bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45; // WAVE
    }

    static extractWavPcm(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let offset = 12;
        let sampleRate = 24000;
        let dataOffset = 44;
        let dataSize = bytes.byteLength - 44;

        while (offset + 8 <= bytes.byteLength) {
            const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
            const size = view.getUint32(offset + 4, true);
            if (id === 'fmt ' && offset + 16 <= bytes.byteLength) {
                sampleRate = view.getUint32(offset + 12, true);
            } else if (id === 'data') {
                dataOffset = offset + 8;
                dataSize = Math.min(size, bytes.byteLength - dataOffset);
                break;
            }
            offset += 8 + size + (size % 2);
        }

        const sampleCount = Math.max(0, Math.floor(dataSize / 2));
        const pcmSamples = new Int16Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            pcmSamples[i] = view.getInt16(dataOffset + i * 2, true);
        }
        return { sampleRate, pcmSamples };
    }

    /**
     * Trims trailing low-energy noise/hiss and applies smooth fade-in/fade-out.
     */
    static cleanPcmEdges(samples, sampleRate = 24000) {
        const frameSize = Math.max(1, Math.floor(sampleRate * 0.01)); // 10ms frames
        const totalFrames = Math.floor(samples.length / frameSize);
        let lastSpeechFrame = totalFrames - 1;

        // Scan backwards to strip trailing silence or low-amplitude static/hiss
        while (lastSpeechFrame > 0) {
            const start = lastSpeechFrame * frameSize;
            const end = Math.min(samples.length, start + frameSize);
            let sumSq = 0;
            let peak = 0;
            for (let i = start; i < end; i++) {
                const abs = Math.abs(samples[i]);
                if (abs > peak) peak = abs;
                sumSq += abs * abs;
            }
            const rms = Math.sqrt(sumSq / (end - start));
            if (rms >= 320 || peak >= 1100) {
                break;
            }
            lastSpeechFrame--;
        }

        // Keep up to 80ms of natural decay after the last speech frame
        const tailSamples = Math.floor(sampleRate * 0.08);
        const trimmedLength = Math.min(samples.length, (lastSpeechFrame + 1) * frameSize + tailSamples);
        const out = samples.slice(0, Math.max(frameSize, trimmedLength));

        // 5ms fade-in
        const fadeInLen = Math.min(out.length, Math.floor(sampleRate * 0.005));
        for (let i = 0; i < fadeInLen; i++) {
            out[i] = Math.round(out[i] * (i / fadeInLen));
        }

        // 30ms cosine fade-out at the end
        const fadeOutLen = Math.min(out.length, Math.floor(sampleRate * 0.03));
        const fadeStart = out.length - fadeOutLen;
        for (let i = 0; i < fadeOutLen; i++) {
            const gain = 0.5 * (1 + Math.cos((Math.PI * i) / fadeOutLen));
            out[fadeStart + i] = Math.round(out[fadeStart + i] * gain);
        }

        return out;
    }

    static resamplePcm(samples, speedFactor) {
        const newLength = Math.max(1, Math.floor(samples.length / speedFactor));
        const out = new Int16Array(newLength);
        for (let i = 0; i < newLength; i++) {
            const srcPos = i * speedFactor;
            const idx = Math.floor(srcPos);
            const frac = srcPos - idx;
            const s0 = samples[idx] ?? 0;
            const s1 = samples[Math.min(idx + 1, samples.length - 1)] ?? s0;
            out[i] = Math.round(s0 + (s1 - s0) * frac);
        }
        return out;
    }

    static pcmToWavBlob(pcmSamples, sampleRate = 24000) {
        const numChannels = 1;
        const bitsPerSample = 16;
        const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
        const blockAlign = numChannels * (bitsPerSample / 8);
        const dataSize = pcmSamples.length * 2;

        const buffer = new ArrayBuffer(44 + dataSize);
        const view = new DataView(buffer);

        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) {
                view.setUint8(offset + i, str.charCodeAt(i));
            }
        };

        writeStr(0, "RIFF");
        view.setUint32(4, 36 + dataSize, true);
        writeStr(8, "WAVE");
        writeStr(12, "fmt ");
        view.setUint32(16, 16, true); // PCM chunk size
        view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
        view.setUint16(22, numChannels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, byteRate, true);
        view.setUint16(32, blockAlign, true);
        view.setUint16(34, bitsPerSample, true);
        writeStr(36, "data");
        view.setUint32(40, dataSize, true);

        const wavBytes = new Uint8Array(buffer);
        wavBytes.set(new Uint8Array(pcmSamples.buffer, pcmSamples.byteOffset, dataSize), 44);

        return new Blob([buffer], { type: "audio/wav" });
    }
}

export class TTSManager {
    /**
     * Synthesize audio for all translated phrases using Gemini TTS.
     * @param {Array<Object>} phrases
     * @param {string} voice
     * @param {string} apiKey
     * @param {function(string):void} progressCb
     * @param {string} uiLang
     * @param {string} targetLang
     * @returns {Promise<Array<Object>>}
     */
    static async synthesizePhrases(phrases, voice = "Puck", apiKey = CONFIG.DEFAULT_API_KEY, progressCb = console.log, uiLang = 'en', targetLang = "") {
        const validPhrases = phrases.filter(p => p.targetText && p.targetText.trim().length > 0);
        const total = validPhrases.length;
        const isRu = uiLang === 'ru';

        progressCb(isRu
            ? `🎙️ Озвучивание ${total} фраз через Google Gemini TTS (${voice})...`
            : `🎙️ Voicing ${total} phrases via Google Gemini TTS (${voice})...`);

        let count = 0;
        for (let i = 0; i < validPhrases.length; i++) {
            const phrase = validPhrases[i];
            const text = phrase.targetText.trim();
            const voiceToUse = (!phrase.voice || phrase.voice.includes("-") || phrase.voice.includes("Neural"))
                ? voice
                : phrase.voice;
            const rateToUse = phrase.rate || '+0%';
            const pitchToUse = phrase.pitch || '+0Hz';

            progressCb(`🎙️ [${i + 1}/${total}] Gemini TTS: "${text.substring(0, 40)}..." (${voiceToUse}, ${rateToUse})`);

            try {
                const wavBlob = await GeminiTTS.synthesize(text, voiceToUse, rateToUse, pitchToUse, apiKey, {
                    targetLang,
                    style: phrase.style
                });
                const audioUrl = URL.createObjectURL(wavBlob);
                const durationSec = await this.getAudioDuration(audioUrl);

                phrase.audioBlob = wavBlob;
                phrase.audioUrl = audioUrl;
                phrase.audioDuration = durationSec;

                count++;
            } catch (err) {
                progressCb(isRu
                    ? `❌ Ошибка Gemini TTS для фразы #${phrase.id + 1}: ${err.message}`
                    : `❌ Gemini TTS error for phrase #${phrase.id + 1}: ${err.message}`);
            }

            if (i < validPhrases.length - 1) {
                await new Promise(r => setTimeout(r, 400));
            }
        }

        if (count === 0) {
            throw new Error(isRu
                ? "Не удалось озвучить ни одну фразу через Gemini TTS. Проверьте API ключ и подключение к интернету."
                : "Failed to synthesize phrases via Gemini TTS. Please check your API key and internet connection.");
        }

        progressCb(isRu
            ? `✅ Успешно озвучено фраз через Gemini TTS: ${count}/${total}`
            : `✅ Successfully voiced phrases via Gemini TTS: ${count}/${total}`);
        return phrases;
    }

    static getAudioDuration(url) {
        return new Promise((resolve) => {
            const audio = new Audio();
            audio.onloadedmetadata = () => {
                resolve(audio.duration || 1.0);
            };
            audio.onerror = () => resolve(1.0);
            audio.src = url;
        });
    }
}
