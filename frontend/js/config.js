const localHosts = new Set(['localhost', '127.0.0.1']);
const configuredApiBase = globalThis.LUMINA_CONFIG?.API_BASE_URL;
const defaultApiBase = typeof window !== 'undefined' && localHosts.has(window.location.hostname)
  ? 'http://localhost:8000'
  : 'https://mentor-mentee-2ok6.onrender.com';

export const API_BASE_URL = String(configuredApiBase || defaultApiBase).replace(/\/$/, '');

export const STUN_SERVERS = {
  iceCandidatePoolSize: 4,
  iceServers: [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ]
};

export const GROQ_CONFIG = {
  defaultModel: "qwen/qwen3.8-27b"
};

export const GEMINI_CONFIG = {
  defaultModel: 'gemini-3.8-flash'
};
