export type Capability = 'chat' | 'image' | 'video' | 'coding' | 'search' | 'audio';

export type ProviderHealthStatus =
  | 'Verified'
  | 'Configured'
  | 'Cooldown'
  | 'Quota low'
  | 'Invalid key'
  | 'Not connected';

export interface ProviderDefinition {
  id: string;
  name: string;
  capability: Capability;
  defaultModel: string;
  availableModels: string[];
  envKeyName: string;
  isBuiltInGemini?: boolean;
  priority: number;
  enabled: boolean;
  description: string;
}

export interface ProviderRuntimeState {
  id: string;
  name: string;
  capability: Capability;
  model: string;
  availableModels: string[];
  priority: number;
  enabled: boolean;
  isBuiltInGemini: boolean;
  hasKey: boolean;
  verified: boolean;
  keyHint: string;
  keySource: 'managed' | 'env' | 'vault' | 'none';
  status: ProviderHealthStatus;
  quotaUsedPct: number;
  requestCount: number;
  errorCount: number;
  cooldownUntil: number | null;
  lastError?: string;
}

export interface ModelCatalogItem {
  id: string;
  name: string;
  apiModel: string;
  providerId: string;
  providerName: string;
  type: 'Chat' | 'Image' | 'Video' | 'Coding' | 'Search' | 'Audio';
  capability: Capability;
  contextWindow: string;
  note: string;
  requiresPaidGemini?: boolean;
}

export const CAPABILITY_LABELS: Record<Capability, string> = {
  chat: 'AI Chat',
  image: 'AI Image',
  video: 'AI Video',
  coding: 'AI Coding',
  search: 'AI Search',
  audio: 'AI Audio',
};

export const PROVIDER_CATALOG: Record<Capability, ProviderDefinition[]> = {
  chat: [
    {
      id: 'gemini-chat',
      name: 'Google Gemini',
      capability: 'chat',
      defaultModel: 'gemini-4-hydrogen',
      availableModels: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-4-neon', 'gemini-4-carbon'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Managed server-side Gemini 4 & 3.5 models with multimodal understanding.',
    },
    {
      id: 'openai-chat',
      name: 'OpenAI',
      capability: 'chat',
      defaultModel: 'gpt-4o',
      availableModels: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o3-mini'],
      envKeyName: 'OPENAI_API_KEY',
      priority: 2,
      enabled: true,
      description: 'OpenAI GPT series chat completions with SSE streaming.',
    },
    {
      id: 'anthropic-chat',
      name: 'Anthropic',
      capability: 'chat',
      defaultModel: 'claude-sonnet-4-20250514',
      availableModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
      envKeyName: 'ANTHROPIC_API_KEY',
      priority: 3,
      enabled: true,
      description: 'Anthropic Claude models for nuanced reasoning and writing.',
    },
    {
      id: 'groq-chat',
      name: 'Groq',
      capability: 'chat',
      defaultModel: 'meta-llama/llama-4-maverick-17b-128e-instruct',
      availableModels: ['meta-llama/llama-4-maverick-17b-128e-instruct', 'llama-3.3-70b-versatile'],
      envKeyName: 'GROQ_API_KEY',
      priority: 4,
      enabled: true,
      description: 'Ultra-low-latency Llama 4 inference.',
    },
    {
      id: 'openrouter-chat',
      name: 'OpenRouter',
      capability: 'chat',
      defaultModel: 'openai/gpt-4o-mini',
      availableModels: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'meta-llama/llama-3.3-70b-instruct'],
      envKeyName: 'OPENROUTER_API_KEY',
      priority: 5,
      enabled: true,
      description: 'Unified multi-model fallback router.',
    },
  ],
  image: [
    {
      id: 'gemini-image',
      name: 'Google Gemini Image',
      capability: 'image',
      defaultModel: 'gemini-3.1-flash-lite-image',
      availableModels: ['gemini-3.1-flash-lite-image', 'gemini-nano-banana-3', 'gemini-3-pro-image'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Gemini image generation & image-to-image editing (requires billing-enabled key).',
    },
    {
      id: 'replicate-image',
      name: 'Replicate (Flux)',
      capability: 'image',
      defaultModel: 'black-forest-labs/flux-1.1-pro',
      availableModels: ['black-forest-labs/flux-1.1-pro', 'black-forest-labs/flux-schnell'],
      envKeyName: 'REPLICATE_API_TOKEN',
      priority: 2,
      enabled: true,
      description: 'Flux Pro and Schnell studio image generation.',
    },
    {
      id: 'openai-image',
      name: 'OpenAI Images',
      capability: 'image',
      defaultModel: 'gpt-image-1',
      availableModels: ['gpt-image-1', 'dall-e-3'],
      envKeyName: 'OPENAI_API_KEY',
      priority: 3,
      enabled: true,
      description: 'OpenAI GPT Image & DALL-E 3 generation.',
    },
    {
      id: 'stability-image',
      name: 'Stability AI',
      capability: 'image',
      defaultModel: 'stable-image-core',
      availableModels: ['stable-image-core', 'sd3.5-large'],
      envKeyName: 'STABILITY_API_KEY',
      priority: 4,
      enabled: true,
      description: 'Stable Diffusion 3.5 & Stable Image Core.',
    },
    {
      id: 'fal-image',
      name: 'FAL AI',
      capability: 'image',
      defaultModel: 'fal-ai/flux/dev',
      availableModels: ['fal-ai/flux/dev', 'fal-ai/flux-pro/v1.1'],
      envKeyName: 'FAL_KEY',
      priority: 5,
      enabled: true,
      description: 'Fast hosted Flux image pipelines.',
    },
  ],
  video: [
    {
      id: 'gemini-video',
      name: 'Google Gemini Omni',
      capability: 'video',
      defaultModel: 'gemini-omni-1.2-flash',
      availableModels: ['gemini-omni-1.2-flash'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Omni Flash text-to-video and image-to-video (requires billing-enabled key).',
    },
    {
      id: 'replicate-video',
      name: 'Replicate Video',
      capability: 'video',
      defaultModel: 'minimax/video-01',
      availableModels: ['minimax/video-01', 'luma/ray'],
      envKeyName: 'REPLICATE_API_TOKEN',
      priority: 2,
      enabled: true,
      description: 'Async video synthesis via Replicate predictions.',
    },
    {
      id: 'runway-video',
      name: 'Runway Gen',
      capability: 'video',
      defaultModel: 'gen4_turbo',
      availableModels: ['gen4_turbo', 'gen3a_turbo'],
      envKeyName: 'RUNWAY_API_KEY',
      priority: 3,
      enabled: true,
      description: 'Runway cinematic video generation.',
    },
    {
      id: 'luma-video',
      name: 'Luma Dream Machine',
      capability: 'video',
      defaultModel: 'ray-2',
      availableModels: ['ray-2', 'ray-flash-2'],
      envKeyName: 'LUMA_API_KEY',
      priority: 4,
      enabled: true,
      description: 'High-motion keyframe and prompt video synthesis.',
    },
    {
      id: 'fal-video',
      name: 'FAL Video',
      capability: 'video',
      defaultModel: 'fal-ai/kling-video/v1.6/standard/text-to-video',
      availableModels: ['fal-ai/kling-video/v1.6/standard/text-to-video'],
      envKeyName: 'FAL_KEY',
      priority: 5,
      enabled: true,
      description: 'FAL hosted video generation queue.',
    },
  ],
  coding: [
    {
      id: 'gemini-coding',
      name: 'Google Gemini',
      capability: 'coding',
      defaultModel: 'gemini-4-hydrogen',
      availableModels: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Fast code generation, debugging, and project analysis.',
    },
    {
      id: 'anthropic-coding',
      name: 'Anthropic Claude',
      capability: 'coding',
      defaultModel: 'claude-sonnet-4-20250514',
      availableModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
      envKeyName: 'ANTHROPIC_API_KEY',
      priority: 2,
      enabled: true,
      description: 'Deep refactoring and multi-file architecture assistant.',
    },
    {
      id: 'openai-coding',
      name: 'OpenAI',
      capability: 'coding',
      defaultModel: 'gpt-4.1',
      availableModels: ['gpt-4.1', 'gpt-4o', 'o3-mini'],
      envKeyName: 'OPENAI_API_KEY',
      priority: 3,
      enabled: true,
      description: 'OpenAI coding and reasoning models.',
    },
    {
      id: 'groq-coding',
      name: 'Groq',
      capability: 'coding',
      defaultModel: 'meta-llama/llama-4-maverick-17b-128e-instruct',
      availableModels: ['meta-llama/llama-4-maverick-17b-128e-instruct', 'llama-3.3-70b-versatile'],
      envKeyName: 'GROQ_API_KEY',
      priority: 4,
      enabled: true,
      description: 'Instant code completion and explanations.',
    },
    {
      id: 'openrouter-coding',
      name: 'OpenRouter',
      capability: 'coding',
      defaultModel: 'deepseek/deepseek-chat-v3-0324',
      availableModels: ['deepseek/deepseek-chat-v3-0324', 'qwen/qwen-2.5-coder-32b-instruct'],
      envKeyName: 'OPENROUTER_API_KEY',
      priority: 5,
      enabled: true,
      description: 'DeepSeek & Qwen Coder fallback route.',
    },
  ],
  search: [
    {
      id: 'gemini-search',
      name: 'Google Search Grounding',
      capability: 'search',
      defaultModel: 'gemini-4-hydrogen',
      availableModels: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Real-time Google Search grounding with verified web citations.',
    },
    {
      id: 'tavily-search',
      name: 'Tavily Search',
      capability: 'search',
      defaultModel: 'tavily-advanced',
      availableModels: ['tavily-advanced', 'tavily-basic'],
      envKeyName: 'TAVILY_API_KEY',
      priority: 2,
      enabled: true,
      description: 'AI-native web research and answer synthesis.',
    },
    {
      id: 'perplexity-search',
      name: 'Perplexity Sonar',
      capability: 'search',
      defaultModel: 'sonar-pro',
      availableModels: ['sonar-pro', 'sonar'],
      envKeyName: 'PERPLEXITY_API_KEY',
      priority: 3,
      enabled: true,
      description: 'Live citation-backed web answers.',
    },
    {
      id: 'serper-search',
      name: 'Serper Web Search',
      capability: 'search',
      defaultModel: 'serper-google',
      availableModels: ['serper-google'],
      envKeyName: 'SERPER_API_KEY',
      priority: 4,
      enabled: true,
      description: 'SERP organic search results with Gemini summary.',
    },
    {
      id: 'brave-search',
      name: 'Brave Search',
      capability: 'search',
      defaultModel: 'brave-web',
      availableModels: ['brave-web'],
      envKeyName: 'BRAVE_API_KEY',
      priority: 5,
      enabled: true,
      description: 'Independent web search index with citation extraction.',
    },
  ],
  audio: [
    {
      id: 'gemini-audio',
      name: 'Google Gemini Audio',
      capability: 'audio',
      defaultModel: 'gemini-3.8-flash-lite-tts',
      availableModels: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.5-transcribe'],
      envKeyName: 'GEMINI_API_KEY',
      isBuiltInGemini: true,
      priority: 1,
      enabled: true,
      description: 'Native Gemini 3.8 speech synthesis (WAV) and Gemini 3.5 audio transcription.',
    },
    {
      id: 'elevenlabs-audio',
      name: 'ElevenLabs',
      capability: 'audio',
      defaultModel: 'eleven_multilingual_v2',
      availableModels: ['eleven_multilingual_v2', 'eleven_flash_v2_5'],
      envKeyName: 'ELEVENLABS_API_KEY',
      priority: 2,
      enabled: true,
      description: 'Expressive multilingual voice synthesis.',
    },
    {
      id: 'openai-audio',
      name: 'OpenAI Audio',
      capability: 'audio',
      defaultModel: 'gpt-4o-mini-tts',
      availableModels: ['gpt-4o-mini-tts', 'tts-1', 'whisper-1'],
      envKeyName: 'OPENAI_API_KEY',
      priority: 3,
      enabled: true,
      description: 'OpenAI TTS and Whisper transcription.',
    },
    {
      id: 'groq-audio',
      name: 'Groq Whisper',
      capability: 'audio',
      defaultModel: 'whisper-large-v3-turbo',
      availableModels: ['whisper-large-v3-turbo', 'whisper-large-v3'],
      envKeyName: 'GROQ_API_KEY',
      priority: 4,
      enabled: true,
      description: 'High-speed speech-to-text transcription.',
    },
    {
      id: 'deepgram-audio',
      name: 'Deepgram',
      capability: 'audio',
      defaultModel: 'nova-3',
      availableModels: ['nova-3', 'aura-2-asteria-en'],
      envKeyName: 'DEEPGRAM_API_KEY',
      priority: 5,
      enabled: true,
      description: 'Low-latency Nova transcription & Aura speech.',
    },
  ],
};

export const MODEL_CATALOG: ModelCatalogItem[] = [
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    apiModel: 'gemini-4-hydrogen',
    providerId: 'gemini-chat',
    providerName: 'Google Gemini',
    type: 'Chat',
    capability: 'chat',
    contextWindow: '1M',
    note: 'Fast multimodal reasoning',
  },
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash Lite',
    apiModel: 'gemini-3.5-flash-lite',
    providerId: 'gemini-chat',
    providerName: 'Google Gemini',
    type: 'Chat',
    capability: 'chat',
    contextWindow: '1M',
    note: 'Low-latency everyday tasks',
  },
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    apiModel: 'gemini-4-neon',
    providerId: 'gemini-coding',
    providerName: 'Google Gemini',
    type: 'Coding',
    capability: 'coding',
    contextWindow: '1M',
    note: 'Advanced coding & STEM',
    requiresPaidGemini: true,
  },
  {
    id: 'gpt-4o',
    name: 'GPT-5 / 4o Pro',
    apiModel: 'gpt-4o',
    providerId: 'openai-chat',
    providerName: 'OpenAI',
    type: 'Chat',
    capability: 'chat',
    contextWindow: '400K',
    note: 'Balanced general model',
  },
  {
    id: 'claude-sonnet-4',
    name: 'Claude Opus / Sonnet',
    apiModel: 'claude-sonnet-4-20250514',
    providerId: 'anthropic-chat',
    providerName: 'Anthropic',
    type: 'Coding',
    capability: 'coding',
    contextWindow: '500K',
    note: 'Deep reasoning & code',
  },
  {
    id: 'llama-4-maverick',
    name: 'Llama 4 Maverick',
    apiModel: 'meta-llama/llama-4-maverick-17b-128e-instruct',
    providerId: 'groq-chat',
    providerName: 'Groq',
    type: 'Chat',
    capability: 'chat',
    contextWindow: '128K',
    note: 'High-speed open weights',
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    name: 'Gemini Flash Image',
    apiModel: 'gemini-3.1-flash-lite-image',
    providerId: 'gemini-image',
    providerName: 'Google Gemini',
    type: 'Image',
    capability: 'image',
    contextWindow: 'Media',
    note: 'Image generation & editing',
    requiresPaidGemini: true,
  },
  {
    id: 'flux-1.1-pro',
    name: 'Flux Pro 1.1',
    apiModel: 'black-forest-labs/flux-1.1-pro',
    providerId: 'replicate-image',
    providerName: 'Replicate',
    type: 'Image',
    capability: 'image',
    contextWindow: 'Media',
    note: 'Photoreal studio imagery',
  },
  {
    id: 'gemini-omni-1.2-flash',
    name: 'Veo / Gemini Omni',
    apiModel: 'gemini-omni-1.2-flash',
    providerId: 'gemini-video',
    providerName: 'Google Gemini',
    type: 'Video',
    capability: 'video',
    contextWindow: 'Media',
    note: 'Cinematic motion generation',
    requiresPaidGemini: true,
  },
  {
    id: 'gemini-search-grounding',
    name: 'Gemini Web Grounding',
    apiModel: 'gemini-4-hydrogen',
    providerId: 'gemini-search',
    providerName: 'Google Search',
    type: 'Search',
    capability: 'search',
    contextWindow: 'Live Web',
    note: 'Real-time cited research',
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    name: 'Gemini 3.8 TTS',
    apiModel: 'gemini-3.8-flash-lite-tts',
    providerId: 'gemini-audio',
    providerName: 'Google Gemini',
    type: 'Audio',
    capability: 'audio',
    contextWindow: '24kHz WAV',
    note: 'Natural speech synthesis',
  },
  {
    id: 'eleven-multilingual-v2',
    name: 'ElevenLabs v3',
    apiModel: 'eleven_multilingual_v2',
    providerId: 'elevenlabs-audio',
    providerName: 'ElevenLabs',
    type: 'Audio',
    capability: 'audio',
    contextWindow: 'Audio',
    note: 'Expressive studio voice',
  },
];

export const HEADER_CHAT_MODELS = [
  'Gemini 4 Hydrogen',
  'Gemini 3.5 Flash Lite',
  'GPT-5 / 4o Pro',
  'Claude Opus / Sonnet',
  'Llama 4 Maverick',
];
