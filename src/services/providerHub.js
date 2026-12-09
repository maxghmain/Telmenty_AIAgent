/**
 * ============================================================================
 * ศูนย์รวมผู้ให้บริการ Free API Key ทั่วโลก (src/services/providerHub.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   รวบรวมลิงก์สมัคร Free Tier API Key จากผู้ให้บริการทั่วโลก 11+ ค่าย
 *   เพื่อให้ผู้ใช้สมัครและนำคีย์มาใส่ใน Pool ยิ่งมีหลายคีย์จากหลายค่าย ระบบยิ่งสลับทำงานต่อเนื่องได้ไม่สะดุด
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้าง Catalog เริ่มต้น 7 ค่าย
 *   - 2026-11-26 | Thanaphon Phetsuwan | ขยายเป็น 11 ค่ายฟรีทั่วโลกพร้อมระบุโควตาฟรีและ Endpoint จริง
 */

export const FREE_PROVIDER_HUB = [
  {
    id: 'gemini',
    name: 'Google AI Studio (Gemini)',
    region: 'Global',
    defaultModel: 'gemini-3.8-flash',
    models: [
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite-preview',
      'gemini-3.6-flash',
      'gemini-4-hydrogen',
      'gemini-3-flash-preview',
      'gemma-4-31b-it'
    ],
    signupUrl: 'https://aistudio.google.com/apikey',
    freeTierTH: 'บรรจุ 7 โมเดลฟรีที่ใช้งานได้จริง (Gemini 3.5/3.6/3.8/4 Hydrogen + Gemma 4 31B 14.4K RPD) — 1 คีย์วนลูปอัตโนมัติ',
    freeTierEN: 'Includes 7 active free-tier models (Gemini 3.5/3.6/3.8/4 Hydrogen + Gemma 4 31B 14.4K RPD) — 1 key auto-rotates.'
  },
  {
    id: 'groq',
    name: 'Groq Cloud (LPU)',
    region: 'USA / Global',
    defaultModel: 'openai/gpt-oss-20b',
    models: [
      'openai/gpt-oss-20b',
      'openai/gpt-oss-120b',
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-safeguard-20b',
      'meta-llama/llama-prompt-guard-2-86m',
      'meta-llama/llama-prompt-guard-2-22m',
      'whisper-large-v3',
      'whisper-large-v3-turbo'
    ],
    signupUrl: 'https://console.groq.com/keys',
    freeTierTH: 'บรรจุ 8 โมเดล (GPT-OSS 20B/120B, Qwen3.8, Safeguard, Prompt-Guard, Whisper) — กรอก 1 คีย์ วนลูปอัตโนมัติทั้ง 8 Pool',
    freeTierEN: 'Includes 8-model pool (GPT-OSS 20B/120B, Qwen3.8, Safeguard, Prompt-Guard, Whisper) — 1 key auto-rotates across all pools.'
  },
  {
    id: 'cerebras',
    name: 'Cerebras Inference',
    region: 'USA / Global',
    defaultModel: 'llama-3.3-70b',
    signupUrl: 'https://cloud.cerebras.ai/',
    freeTierTH: 'ฟรี Token ต่อวันสูงมาก ตอบสนองระดับเสี้ยววินาที เหมาะกับการวนลูป Tool Call',
    freeTierEN: 'High daily free token allowance with sub-second latency for tool-call loops.'
  },
  {
    id: 'kobai',
    name: 'Kob AI API',
    region: 'Global Gateway',
    defaultModel: 'deepseek-v4.1-flash',
    models: [
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash:1017',
      'google/gemini-3.8-flash',
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.2-astra-pro',
      'qwen/qwen4-max',
      'x-ai/grok-4.7',
      'glm-5.4',
      'mistral-large-4',
      'gemma4:31b'
    ],
    signupUrl: 'https://kob-ai.dev/',
    freeTierTH: 'OpenAI-compatible Gateway ฟรี 0$ รองรับ DeepSeek V4.1 Flash, Gemini 3.8, Claude 5.5, GPT-6.2, Qwen4, Grok 4.7',
    freeTierEN: 'Free $0 OpenAI-compatible gateway supporting DeepSeek V4.1 Flash, Gemini 3.8, Claude 5.5, GPT-6.2, Qwen4, Grok 4.7.'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (:free models)',
    region: 'Global Aggregator',
    defaultModel: 'google/gemma-4-31b-it:free',
    models: [
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'inclusionai/ling-3.2-flash:free',
      'baidu/ernie-5.5-flash-preview:free',
      'liquid/lfm-3-1.7b:free',
      'particle-ai/particle-1:free',
      'recursive/flint-v1.0:free'
    ],
    signupUrl: 'https://openrouter.ai/keys',
    freeTierTH: 'บรรจุ 11 โมเดล :free (Gemma 4, Nemotron 3.5/Ultra, ERNIE 5.5, Ling 3.2) + อัปเดตอัตโนมัติทุก 10 นาที',
    freeTierEN: 'Includes 11 :free models (Gemma 4, Nemotron 3.5/Ultra, ERNIE 5.5, Ling 3.2) + 10-min auto-sync.'
  },
  {
    id: 'sambanova',
    name: 'SambaNova Cloud',
    region: 'USA / Global',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    signupUrl: 'https://cloud.sambanova.ai/apis',
    freeTierTH: 'ฟรี API Key สำหรับ Llama 3.3 70B และ DeepSeek ความเร็วสูงสำหรับนักพัฒนา',
    freeTierEN: 'Free developer API key for fast Llama 3.3 70B and DeepSeek inference.'
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM (Build)',
    region: 'Global',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    signupUrl: 'https://build.nvidia.com/',
    freeTierTH: 'ฟรี Developer Credits 1,000+ API calls สำหรับ Llama, Mistral, Qwen และ DeepSeek',
    freeTierEN: 'Free developer credits (1,000+ calls) for Llama, Mistral, Qwen, and DeepSeek.'
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Inference',
    region: 'Global / EU',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    signupUrl: 'https://huggingface.co/settings/tokens',
    freeTierTH: 'ใช้ HF Access Token ฟรีโควตา Serverless Inference รองรับโมเดล Open-Source มากมาย',
    freeTierEN: 'Free HF Token for Serverless Inference across open-source models.'
  },
  {
    id: 'mistral',
    name: 'Mistral AI (La Plateforme)',
    region: 'Europe (France)',
    defaultModel: 'mistral-small-latest',
    signupUrl: 'https://console.mistral.ai/api-keys/',
    freeTierTH: 'มี Experiment Free Tier ฟรีสำหรับนักพัฒนา (ต้องยืนยันเบอร์โทรศัพท์)',
    freeTierEN: 'Free Experiment tier for developers (phone verification required).'
  },
  {
    id: 'github',
    name: 'GitHub Models',
    region: 'Global',
    defaultModel: 'gpt-4o-mini',
    signupUrl: 'https://github.com/settings/tokens',
    freeTierTH: 'ใช้ GitHub Personal Access Token ฟรีโควตาทดลอง GPT-4o / Llama / DeepSeek',
    freeTierEN: 'Use GitHub PAT for free rate-limited access to GPT-4o-mini, Llama, and more.'
  },
  {
    id: 'together',
    name: 'Together AI (Free Models)',
    region: 'USA / Global',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo-Free',
    signupUrl: 'https://api.together.xyz/settings/api-keys',
    freeTierTH: '[อาจต้องผูกบัตร/Billing] มีโมเดลฟรีบางส่วนและเครดิตเริ่มต้น',
    freeTierEN: '[Card/Billing may apply] Offers starter credits and select free models.'
  },
  {
    id: 'cohere',
    name: 'Cohere API (No Card)',
    region: 'Canada / Global',
    defaultModel: 'command-a-03-2025',
    signupUrl: 'https://dashboard.cohere.com/api-keys',
    freeTierTH: 'ไม่ต้องผูกบัตร · ฟรี 1,000 calls/เดือน (Command A, Aya, North)',
    freeTierEN: 'No credit card · 1,000 free calls/month (Command A, Aya, North).'
  },
  {
    id: 'opencode',
    name: 'OpenCode Zen (No Card)',
    region: 'Global',
    defaultModel: 'space-bunny-free',
    signupUrl: 'https://opencode.ai/auth',
    freeTierTH: 'ไม่ต้องผูกบัตร · 22 โมเดลฟรีสาย Coding & Reasoning',
    freeTierEN: 'No credit card · 22 free coding & reasoning models.'
  },
  {
    id: 'kilocode',
    name: 'Kilo Code (No Card)',
    region: 'Global',
    defaultModel: 'dots-studio-dots-3-note-preview-free',
    signupUrl: 'https://app.kilo.ai/profile',
    freeTierTH: 'ไม่ต้องผูกบัตร · 18 โมเดลฟรีสาย Coding Gateway',
    freeTierEN: 'No credit card · 18 free coding-optimized models.'
  },
  {
    id: 'llm7',
    name: 'LLM7.io (No Card)',
    region: 'Global',
    defaultModel: 'glm-5.3-flash',
    signupUrl: 'https://token.llm7.io',
    freeTierTH: 'ไม่ต้องผูกบัตร · 11 โมเดลฟรีรวม GLM-5.3-Flash & GPT-4o-mini',
    freeTierEN: 'No credit card · 11 free models including GLM-5.3-Flash & GPT-4o-mini.'
  },
  {
    id: 'ovhcloud',
    name: 'OVHcloud AI (Zero-Key / No Card)',
    region: 'EU / Global',
    defaultModel: 'qwen3.8-27b',
    signupUrl: 'https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/',
    freeTierTH: 'ไม่ต้องผูกบัตร · ใช้แบบ anonymous ได้ทันที (ใส่ Key เป็น anonymous)',
    freeTierEN: 'No credit card · Supports anonymous free tier (use "anonymous" as key).'
  },
  {
    id: 'zhipu',
    name: 'Z AI / Zhipu GLM (No Card)',
    region: 'China / Global',
    defaultModel: 'glm-4.7',
    signupUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    freeTierTH: 'ไม่ต้องผูกบัตร · GLM-4.7 ฟรี 200K Context',
    freeTierEN: 'No credit card · Free GLM-4.7 with 200K context.'
  },
  {
    id: 'chutes',
    name: 'Chutes.ai (No Card)',
    region: 'Global',
    defaultModel: 'deepseek-ai/DeepSeek-R1',
    signupUrl: 'https://chutes.ai/',
    freeTierTH: 'ไม่ต้องผูกบัตร · DeepSeek-R1 & Llama 3.1 70B',
    freeTierEN: 'No credit card · DeepSeek-R1 & Llama 3.1 70B.'
  },
  {
    id: 'glhf',
    name: 'Glhf.chat (No Card)',
    region: 'Global',
    defaultModel: 'meta-llama/Meta-Llama-3.1-70B-Instruct',
    signupUrl: 'https://glhf.chat/',
    freeTierTH: 'ไม่ต้องผูกบัตร · ฟรีไม่จำกัดสำหรับโมเดล Open-Source',
    freeTierEN: 'No credit card · Unlimited free inference for open models.'
  },
  {
    id: 'ollamacloud',
    name: 'Ollama Cloud (No Card)',
    region: 'Global',
    defaultModel: 'deepseek-v4-pro:0813',
    signupUrl: 'https://ollama.com/settings/keys',
    freeTierTH: 'ไม่ต้องผูกบัตร · DeepSeek-V4-Pro & MiniMax-M3',
    freeTierEN: 'No credit card · DeepSeek-V4-Pro & MiniMax-M3.'
  },
  {
    id: 'modelscope',
    name: 'ModelScope (No Card)',
    region: 'China / Global',
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
    signupUrl: 'https://modelscope.cn/my/myaccesstoken',
    freeTierTH: 'ไม่ต้องผูกบัตร · 33 โมเดล (DeepSeek-V4.1 / Nex) 2,000 RPD ฟรี',
    freeTierEN: 'No credit card · 33 models (DeepSeek-V4.1 / Nex), 2,000 RPD free.'
  },
  {
    id: 'agnes',
    name: 'Agnes AI (No Card)',
    region: 'Global',
    defaultModel: 'agnes-3.0-flash',
    signupUrl: 'https://platform.agnes-ai.com/settings/apiKeys',
    freeTierTH: 'ไม่ต้องผูกบัตร · 6 โมเดล Multimodal & Agentic',
    freeTierEN: 'No credit card · 6 multimodal & agentic models.'
  },
  {
    id: 'gonka',
    name: 'Gonka Broker (No Card)',
    region: 'Global',
    defaultModel: 'zai-org-glm-5-3-flash',
    signupUrl: 'https://app.gonkabroker.com/signup',
    freeTierTH: 'ไม่ต้องผูกบัตร · 4 โมเดล 400K Context',
    freeTierEN: 'No credit card · 4 models with 400K context.'
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow (No Card)',
    region: 'China / Global',
    defaultModel: 'tencent-hunyuan-mt-7b',
    signupUrl: 'https://cloud.siliconflow.cn/account/ak',
    freeTierTH: 'ไม่ต้องผูกบัตร · ฟรี 1,000 RPM สำหรับโมเดลฟรี',
    freeTierEN: 'No credit card · 1,000 RPM free tier.'
  }
];
