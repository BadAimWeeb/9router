<div align="center">
  <img src="./images/9router.png?1" alt="9Router Dashboard" width="800"/>
  
  # 9Router - FREE AI Router & Token Saver
  
  **Never stop coding. Save 20-40% tokens with RTK + auto-fallback to FREE & cheap AI models.**
  
  **Connect All AI Code Tools (Claude Code, Cursor, Antigravity, Copilot, Codex, Gemini, OpenCode, Cline, OpenClaw...) to 40+ AI Providers & 100+ Models.**
  
  [![npm](https://img.shields.io/npm/v/9router.svg)](https://www.npmjs.com/package/9router)
  [![Downloads](https://img.shields.io/npm/dm/9router.svg)](https://www.npmjs.com/package/9router)
  [![Docker Pulls](https://img.shields.io/docker/pulls/decolua/9router.svg?logo=docker&label=Docker%20pulls)](https://hub.docker.com/r/decolua/9router)
  [![GHCR](https://img.shields.io/badge/GHCR-decolua%2F9router-blue?logo=github)](https://github.com/decolua/9router/pkgs/container/9router)
  [![License](https://img.shields.io/npm/l/9router.svg)](https://github.com/decolua/9router/blob/main/LICENSE)

<a href="https://trendshift.io/repositories/22628" target="_blank"><img src="https://trendshift.io/api/badge/repositories/22628" alt="decolua%2F9router | Trendshift" style="width: 250px; height: 55px;" width="250" height="55"/></a>

[🚀 Quick Start](#-quick-start) • [💡 Features](#-key-features) • [📖 Setup](#-setup-guide) • [🌐 Website](https://9router.com)

[🇧🇷 Português (Brasil)](./i18n/README.pt-BR.md) • [🇻🇳 Tiếng Việt](./i18n/README.vi.md) • [🇨🇳 中文](./i18n/README.zh-CN.md) • [🇯🇵 日本語](./i18n/README.ja-JP.md) • [🇷🇺 Русский](./i18n/README.ru.md) • [🇹🇭 ไทย](./i18n/README.th.md) • [🇮🇷 فارسی](./i18n/README.fa_IR.md) • [🇮🇩 Indonesia](./i18n/README.id-ID.md) • [🇪🇸 Español](./i18n/README.es.md) • [🇫🇷 Français](./i18n/README.fr.md)

</div>

---

## 🤔 Why 9Router?

**Stop wasting money, tokens and hitting limits:**

- ❌ Subscription quota expires unused every month
- ❌ Rate limits stop you mid-coding
- ❌ Tool outputs (git diff, grep, ls...) burn tokens fast
- ❌ Expensive APIs ($20-50/month per provider)
- ❌ Manual switching between providers

**9Router solves this:**

- ✅ **RTK Token Saver** - Auto-compress tool_result content, save 20-40% tokens per request
- ✅ **Maximize subscriptions** - Track quota, use every bit before reset
- ✅ **Auto fallback** - Subscription → Cheap → Free, zero downtime
- ✅ **Multi-account** - Round-robin between accounts per provider
- ✅ **Universal** - Works with Claude Code, Codex, Cursor, Cline, any CLI tool

---

## 🔄 How It Works

```
┌─────────────┐
│  Your CLI   │  (Claude Code, Codex, OpenClaw, Cursor, Cline...)
│   Tool      │
└──────┬──────┘
       │ http://localhost:20128/v1
       ↓
┌─────────────────────────────────────────────┐
│           9Router (Smart Router)            │
│  • RTK Token Saver (cut tool_result tokens) │
│  • Format translation (OpenAI ↔ Claude)     │
│  • Quota tracking                           │
│  • Auto token refresh                       │
└──────┬──────────────────────────────────────┘
       │
       ├─→ [Tier 1: SUBSCRIPTION] Claude Code, Codex, GitHub Copilot
       │   ↓ quota exhausted
       ├─→ [Tier 2: CHEAP] GLM ($0.6/1M), MiniMax ($0.2/1M)
       │   ↓ budget limit
       └─→ [Tier 3: FREE] Kiro, OpenCode Free, Vertex ($300 credits)

Result: Never stop coding, minimal cost + 20-40% token savings via RTK
```

---

## ⚡ Quick Start

**1. Install globally:**

```bash
npm install -g 9router
9router
```

🎉 Dashboard opens at `http://localhost:20128`

**2. Connect a FREE provider (no signup needed):**

Dashboard → Providers → Connect **Kiro AI** (~50 credits/month free: Claude 4.5 + GLM-5 + MiniMax) or **OpenCode Free** (no auth) → Done!

**3. Use in your CLI tool:**

```
Claude Code/Codex/OpenClaw/Cursor/Cline Settings:
  Endpoint: http://localhost:20128/v1
  API Key: [copy from dashboard]
  Model: kr/claude-sonnet-4.5
```

**That's it!** Start coding with FREE AI models.

**Alternative: run from source (this repository):**

This repository package is private (`9router-app`), so source/Docker execution is the expected local development path.

```bash
cp .env.example .env
npm install
PORT=20128 NEXT_PUBLIC_BASE_URL=http://localhost:20128 npm run dev
```

Production mode:

```bash
# Create Temporary Memory For Build
sudo fallocate -l 2G /swapfile_temp
sudo chmod 600 /swapfile_temp
sudo mkswap /swapfile_temp
sudo swapon /swapfile_temp

export MAKEFLAGS="-j1"
export DLIB_NO_GUI_SUPPORT=1
export CFLAGS="-mno-avx"

npm run build

# Clear temporary swap
sudo swapoff /swapfile_temp
sudo rm /swapfile_temp

PORT=20128 HOSTNAME=0.0.0.0 NEXT_PUBLIC_BASE_URL=http://localhost:20128 npm run start
```

Default URLs:

- Dashboard: `http://localhost:20128/dashboard`
- OpenAI-compatible API: `http://localhost:20128/v1`

---

## Video Guides

<div align="center">

<table>
  <tr>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=X69n5Lm06Yw">
        <img src="https://img.youtube.com/vi/X69n5Lm06Yw/maxresdefault.jpg" alt="Tiết kiệm chi phí LLM với 9Router" width="300"/>
      </a><br/>
      <b>🇻🇳 Tiếng Việt</b><br/>
      <sub>Tiết kiệm chi phí LLM cho OpenClaw với 9Router<br/>by <a href="https://www.youtube.com/c/M%C3%ACAIblog">Mì AI</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://youtu.be/VQAw612S27Y">
        <img src="https://img.youtube.com/vi/VQAw612S27Y/maxresdefault.jpg" alt="9Router + Claude Code FREE Unlimited Setup" width="300"/>
      </a><br/>
      <b>🇵🇰 اردو / हिन्दी</b><br/>
      <sub>9Router + Claude Code FREE Unlimited Setup<br/>by <a href="https://www.youtube.com/@BuildAIWithHamid">Build AI With Hamid</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=raEyZPg5xE0">
        <img src="https://img.youtube.com/vi/raEyZPg5xE0/maxresdefault.jpg" alt="9Router Setup Tutorial" width="300"/>
      </a><br/>
      <b>🇺🇸 English</b><br/>
      <sub>9Router + Claude Code FREE Setup<br/>by <a href="https://www.youtube.com/@BuildAIWithHamid">Build AI With Hamid</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://youtu.be/3dF5GIYMrcQ?si=bAyfyiHbARJQAHj_">
        <img src="https://img.youtube.com/vi/3dF5GIYMrcQ/hqdefault.jpg" alt="9Router Setup Tutorial" width="300"/>
      </a><br/>
      <b>🇺🇸 English</b><br/>
      <sub>9Router + Claude Code FREE Setup<br/>by <a href="https://www.youtube.com/@BuildAIWithHamid">Build AI With Hamid</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=o3qYCyjrFYg">
        <img src="https://img.youtube.com/vi/o3qYCyjrFYg/maxresdefault.jpg" alt="Claude Code FREE Forever" width="300"/>
      </a><br/>
      <b>🇺🇸 English</b><br/>
      <sub>Claude Code FREE Forever — Unlimited Models<br/>by <a href="https://www.youtube.com/@BuildAIWithHamid">Build AI With Hamid</a></sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=Ttpc26m39Dw">
        <img src="https://img.youtube.com/vi/Ttpc26m39Dw/maxresdefault.jpg" alt="Claude CLI Free Setup" width="300"/>
      </a><br/>
      <b>🇺🇸 English</b><br/>
      <sub>Claude CLI Free Setup with 9Router 🚀<br/>by <a href="https://www.youtube.com/@CodeVerseSoban">CodeVerse Soban</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=G-5A_D5Pm6Y">
        <img src="https://img.youtube.com/vi/G-5A_D5Pm6Y/maxresdefault.jpg" alt="Cài đặt OpenClaw Free A-Z" width="300"/>
      </a><br/>
      <b>🇻🇳 Tiếng Việt</b><br/>
      <sub>Cài Đặt OpenClaw Free Từ A-Z + 9Router<br/>by <a href="https://www.youtube.com/@maigia">Mai Gia</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=JXmg8_gccgE">
        <img src="https://img.youtube.com/vi/JXmg8_gccgE/maxresdefault.jpg" alt="FREE OpenClaw with Claude Opus" width="300"/>
      </a><br/>
      <b>🇺🇸 English</b><br/>
      <sub>FREE OpenClaw + Claude Opus 4.6<br/>by <a href="https://www.youtube.com/@BuildAIWithHamid">Build AI With Hamid</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=CkVZZUSTXAI">
        <img src="https://img.youtube.com/vi/CkVZZUSTXAI/mqdefault.jpg" alt="Claude CLI Free Setup" width="300"/>
      </a><br/>
      <b>🇮🇩 Indonesia</b><br/>
      <sub>Koding 24 Jam Anti Rate Limit! Hemat Token AI 65% | Tutorial Quick Setup 9Router 🚀<br/>by <a href="https://www.youtube.com/@krisswuh">Krisswuh</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=TXGv4eofe1I">
        <img src="https://img.youtube.com/vi/TXGv4eofe1I/mqdefault.jpg" alt="Cara Deploy 9Router di Hugging Face GRATIS Non-Stop! | Alternatif VPS RAM 16GB" width="300"/>
      </a><br/>
      <b>🇮🇩 Indonesia</b><br/>
      <sub>Cara Deploy 9Router di Hugging Face GRATIS Non-Stop! | Alternatif VPS RAM 16GB<br/>by <a href="https://www.youtube.com/@krisswuh">Krisswuh</a></sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=GyX-DLvePW8">
        <img src="https://img.youtube.com/vi/GyX-DLvePW8/hqdefault.jpg" alt="این شکلی از هر API ای استفاده کن برای هوش مصنوعی" width="300"/>
      </a><br/>
      <b>🇮🇷 Persian-فارسی</b><br/>
      <sub dir="rtl">این شکلی از هر API ای استفاده کن برای هوش مصنوعی<br/>by <a href="https://www.youtube.com/@Matin_SenPai">Matin SenPai</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=hPusYX-5Pmw">
        <img src="https://img.youtube.com/vi/hPusYX-5Pmw/maxresdefault.jpg" alt="Hướng Dẫn Setup OpenClaw + 9Router: Tạo Bot Zalo AI Tự Động Từ A-Z" width="300"/>
      </a><br/>
      <b>🇻🇳 Tiếng Việt</b><br/>
      <sub>Hướng Dẫn Setup OpenClaw + 9Router: Tạo Bot Zalo AI Tự Động Từ A-Z<br/>by <a href="https://github.com/tuanminhhole">tuanminhhole</a></sub>
    </td>
    <td align="center" width="320">
      <a href="https://www.youtube.com/watch?v=hgnE7MKi3Y4">
        <img src="https://img.youtube.com/vi/hgnE7MKi3Y4/maxresdefault.jpg" alt="Bye Limit! Cara Bikin Sistem 'AI Unlimited' 100% Gratis Dengan 9Router!
" width="300"/>
      </a><br/>
      <b>🇮🇩 Indonesia</b><br/>
      <sub>Bye Limit! Cara Bikin Sistem "AI Unlimited" 100% Gratis Dengan 9Router!<br/>by <a href="https://www.youtube.com/@neptiver">neptiver</a></sub>
    </td>
    <td align="center" width="320"></td>
    <td align="center" width="320"></td>
  </tr>
</table>

</div>

> 🎬 **Made a video about 9Router?** Submit a [Pull Request](https://github.com/decolua/9router/pulls) adding your video to this section — we'll merge it!

---

## 🛠️ Supported CLI Tools

9Router works seamlessly with all major AI coding tools:

<div align="center">
  <table>
    <tr>
      <td align="center" width="120">
        <img src="./public/providers/claude.png" width="60" alt="Claude Code"/><br/>
        <b>Claude-Code</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/openclaw.png" width="60" alt="OpenClaw"/><br/>
        <b>OpenClaw</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/codex.png" width="60" alt="Codex"/><br/>
        <b>Codex</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/opencode.png" width="60" alt="OpenCode"/><br/>
        <b>OpenCode</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/cursor.png" width="60" alt="Cursor"/><br/>
        <b>Cursor</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/antigravity.png" width="60" alt="Antigravity"/><br/>
        <b>Antigravity</b>
      </td>
    </tr>
    <tr>
      <td align="center" width="120">
        <img src="./public/providers/cline.png" width="60" alt="Cline"/><br/>
        <b>Cline</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/continue.png" width="60" alt="Continue"/><br/>
        <b>Continue</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/droid.png" width="60" alt="Droid"/><br/>
        <b>Droid</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/roo.png" width="60" alt="Roo"/><br/>
        <b>Roo</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/copilot.png" width="60" alt="Copilot"/><br/>
        <b>Copilot</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/kilocode.png" width="60" alt="Kilo Code"/><br/>
        <b>Kilo Code</b>
      </td>
    </tr>
    <tr>
      <td align="center" width="120">
        <img src="./public/providers/opendesign.png" width="60" alt="OpenDesign"/><br/>
        <b>OpenDesign</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/jcode.png" width="60" alt="jcode"/><br/>
        <b>jcode</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/grok-cli.png" width="60" alt="Grok Build"/><br/>
        <b>Grok Build</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/devin-cli.png" width="60" alt="Devin CLI"/><br/>
        <b>Devin CLI</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/deepseek-tui.png" width="60" alt="DeepSeek TUI"/><br/>
        <b>DeepSeek TUI</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/qwen.png" width="60" alt="Qwen Code"/><br/>
        <b>Qwen Code</b>
      </td>
    </tr>
  </table>
</div>

---

## 🌐 Supported Providers

### 🔐 OAuth Providers

<div align="center">
  <table>
    <tr>
      <td align="center" width="120">
        <img src="./public/providers/claude.png" width="60" alt="Claude Code"/><br/>
        <b>Claude-Code</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/antigravity.png" width="60" alt="Antigravity"/><br/>
        <b>Antigravity</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/codex.png" width="60" alt="Codex"/><br/>
        <b>Codex</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/github.png" width="60" alt="GitHub"/><br/>
        <b>GitHub</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/cursor.png" width="60" alt="Cursor"/><br/>
        <b>Cursor</b>
      </td>
      <td align="center" width="120">
        <img src="./public/providers/kimchi.png" width="60" alt="Kimchi"/><br/>
        <b>Kimchi</b>
      </td>
    </tr>
  </table>
</div>

### 🆓 Free Providers

<div align="center">
  <table>
    <tr>
      <td align="center" width="150">
        <img src="./public/providers/kiro.png" width="70" alt="Kiro"/><br/>
        <b>Kiro AI</b><br/>
        <sub>Claude 4.5 + GLM-5 + MiniMax<br/>50 credits/month free</sub>
      </td>
      <td align="center" width="150">
        <img src="./public/providers/opencode.png" width="70" alt="OpenCode Free"/><br/>
        <b>OpenCode Free</b><br/>
        <sub>No auth • Auto-fetch models<br/>Free (model list varies)</sub>
      </td>
      <td align="center" width="150">
        <img src="./public/providers/gemini.png" width="70" alt="Vertex AI"/><br/>
        <b>Vertex AI</b><br/>
        <sub>Gemini 3 Pro + GLM-5 + DeepSeek<br/>$300 credits free</sub>
      </td>
    </tr>
  </table>
</div>

> **Note:** iFlow, Qwen Code and Gemini CLI free tiers were discontinued in 2026. Use Kiro / OpenCode Free / Vertex instead.
>
> **Kiro AI** moved to a paid model in Sep 2025 — the free tier is now capped at **50 credits/month** (plus 500 trial credits for new accounts in the first 30 days). Paid tiers: Pro $20/mo (1,000 credits), Pro+ $40/mo (2,000), Pro Max $100/mo (5,000), Power $200/mo (10,000).
> **OpenCode Free** model list fluctuates over time (some models free only for limited promos) — subject to change without notice.
> **Vertex AI**: the $300 free credit for new GCP accounts is still valid, but since Mar 2026 the **Gemini API endpoint no longer consumes these credits** — call the **Vertex AI Studio** endpoint instead.

### 🔑 API Key Providers (40+)

<div align="center">
  <table>
    <tr>
      <td align="center" width="100">
        <img src="./public/providers/openrouter.png" width="50" alt="OpenRouter"/><br/>
        <sub>OpenRouter</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/glm.png" width="50" alt="GLM"/><br/>
        <sub>GLM</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/kimi.png" width="50" alt="Kimi"/><br/>
        <sub>Kimi</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/minimax.png" width="50" alt="MiniMax"/><br/>
        <sub>MiniMax</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/openai.png" width="50" alt="OpenAI"/><br/>
        <sub>OpenAI</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/anthropic.png" width="50" alt="Anthropic"/><br/>
        <sub>Anthropic</sub>
      </td>
    </tr>
    <tr>
      <td align="center" width="100">
        <img src="./public/providers/gemini.png" width="50" alt="Gemini"/><br/>
        <sub>Gemini</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/deepseek.png" width="50" alt="DeepSeek"/><br/>
        <sub>DeepSeek</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/groq.png" width="50" alt="Groq"/><br/>
        <sub>Groq</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/xai.png" width="50" alt="xAI"/><br/>
        <sub>xAI</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/mistral.png" width="50" alt="Mistral"/><br/>
        <sub>Mistral</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/perplexity.png" width="50" alt="Perplexity"/><br/>
        <sub>Perplexity</sub>
      </td>
    </tr>
    <tr>
      <td align="center" width="100">
        <img src="./public/providers/together.png" width="50" alt="Together"/><br/>
        <sub>Together AI</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/fireworks.png" width="50" alt="Fireworks"/><br/>
        <sub>Fireworks</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/cerebras.png" width="50" alt="Cerebras"/><br/>
        <sub>Cerebras</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/cohere.png" width="50" alt="Cohere"/><br/>
        <sub>Cohere</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/nvidia.png" width="50" alt="NVIDIA"/><br/>
        <sub>NVIDIA</sub>
      </td>
      <td align="center" width="100">
        <img src="./public/providers/siliconflow.png" width="50" alt="SiliconFlow"/><br/>
        <sub>SiliconFlow</sub>
      </td>
    </tr>
  </table>
  <p><i>...and 20+ more providers including Nebius, Chutes, Hyperbolic, and custom OpenAI/Anthropic compatible endpoints</i></p>
</div>

#### OpenRouter upstream provider overrides

In **Providers → OpenRouter → Available Models**, click the **settings gear** on a chat model (use **Add Model** if it isn't listed). The dialog fetches the model's endpoints live from OpenRouter. Pick an endpoint and click **Save default**; the active override appears next to the model name. To remove it, save **Automatic (OpenRouter chooses)**. Changes apply without a restart.

For chat requests, append an [OpenRouter provider slug](https://openrouter.ai/docs/guides/routing/provider-selection) to the model ID: `openrouter/google/gemini-2.5-flash[google-vertex/us-east5]`. 9Router sends `google/gemini-2.5-flash` as the upstream model and `"provider": { "only": ["google-vertex/us-east5"] }`.

A request tag wins over an explicitly saved dashboard default. Otherwise, 9Router omits `provider` and lets OpenRouter choose automatically.

#### Model listing prices

`/v1/models` lists prices in USD per token under `pricing`. For chat combos, each listed rate is the highest known rate for that token category across all seats; a combo with an unpriced input or output seat does not list a price. These are estimates, not per-request charges.

In [Oh My Pi](https://github.com/can1357/oh-my-pi/blob/v19.4.5/docs/models.md), configure the gateway with `discovery.type: openai-models-list` and refresh the catalog with `omp models refresh`. OMP’s `proxy` discovery mode does not import listing prices.

#### OpenCode Go and Zen model catalogs

`GET /v1/models` and the chat picker exclude [Go decision and embedding models](https://opencode.ai/docs/go/#decision-models). Find `ocg/jev-1.14`, `ocg/gemini-decision-1` and `ocg/gpt-6-luna-decision` under **System One** or `GET /v1/models/systemone`; send decisions to `POST /v1/systemone`. Find `ocg/text-embedding-3-small`, `ocg/qwen3-embedding-8b` and `ocg/gemini-embedding-2` under **Embeddings** or `GET /v1/models/embedding`; send input to `POST /v1/embeddings`.

The [Go catalog](https://opencode.ai/inference/go/v1/models) does not list speech synthesis, transcription or video generation. Use a separate **OpenCode Zen** (`ocz/`) connection for the [pay-as-you-go catalog](https://opencode.ai/inference/v1/models). Go requests never fall back to Zen billing. Zen also serves decision and embedding models under its own prefix.

**Quota Tracker** shows the Zen member's monthly all-spend cap and spend in USD when a personal Console owner or admin key has **Budgets → Read**. This is not the workspace balance. Shared, daily and model-specific [budget policies](https://opencode.ai/docs/console/budgets/) can still reject requests. Inference-only and service account keys do not expose a personal budget.

| Zen feature | Discover | Example model | Request |
|---|---|---|---|
| Speech synthesis | `/v1/models/tts` | `ocz/sonic-3` | `POST /v1/audio/speech` |
| Transcription | `/v1/models/stt` | `ocz/whisper-large-v3` | `POST /v1/audio/transcriptions` |
| Video generation | `/v1/models/video` | `ocz/grok-imagine-video-1.5` | `POST /v1/videos/generations` |

Zen video jobs require an active 9Router API key, even on a local gateway. Each submission is billable. In the dashboard, use **Check status** instead of submitting again. In an API client, save the returned `request_id` and `x-9router-connection-id`. Poll `GET /v1/videos/{request_id}` with the same API key and send the connection ID as `x-connection-id`. A relative `video.url` uses the same gateway credentials. Never send your key to an external video URL.

#### Alibaba model catalogs

The China and International Coding Plan, Model Studio, and Token Plan providers load chat models from their own `/models` endpoints. In **Providers → Available Models**, use **Refresh models** to bypass the five-minute cache. If Alibaba is unavailable, 9Router keeps the last successful catalog for that connection. A bundled catalog is available for Singapore Studio, Coding Plan, and Token Plan; it is not used in other Studio regions.

For **Alibaba Studio**, choose the connection’s region when adding or editing an API key. Existing connections default to Singapore. Beijing, Hong Kong, Frankfurt, and Tokyo use Alibaba’s workspace-dedicated catalog and inference endpoints and require a **Workspace ID**. Virginia and Singapore use their regional DashScope endpoints. Select a connection above **Available Models** to see its own catalog. Singapore model IDs remain `alims-intl/<model>`; other regions use `alims-intl/<region>/<model>`. Retries stay in that region. Token Plan Personal and Team use separate subscription keys and remain Singapore-only.

On the **Alibaba Studio** provider page, **Add via Alibaba account (Singapore)** lets you approve creation of a standard Singapore Model Studio API key in the embedded browser. 9Router validates and saves the connection without showing the key in the dashboard. This is pay-as-you-go, not Token Plan or Coding Plan billing; use a subscription-specific key for those providers.

For optional quota tracking, open **Edit Connection → Connect Alibaba account** and sign in using the embedded browser. The callback stays on the 9Router server, so a remote dashboard works without exposing another port. This uses the same server-side Chromium setup as **Browser Workspace**. Quota Tracker shows reported Personal Token Plan windows, Coding Plan windows, or Model Studio free-tier quotas when Alibaba returns them; Team seat balances are not supported. The console session is encrypted on disk and survives restarts if `DATA_DIR` persists. It is excluded from dashboard database exports and does not change the inference API key. Disconnect quota from the same dialog, or sign in again when Alibaba expires the session.

For Studio, model-specific free quota tracking is available only in Singapore. Changing a Studio connection to another region disconnects free quota but does not clear the browser profile.

To also show the **Alibaba Cloud account balance** in Quota Tracker, sign in to the 9Router dashboard and open **Edit Connection → Add billing credentials** on a Studio connection. Use a separate RAM AccessKey for the same cloud account, with only the [`QueryAccountBalance` permission](https://www.alibabacloud.com/help/en/user-center/developer-reference/api-bssopenapi-2017-12-14-queryaccountbalance) (`bss:DescribeAcccount`), not a root AccessKey. Select the billing account site independently of the inference region. The existing Studio browser login does not authorize billing reads. The available amount and cash balance are account-wide, not per-model quota or Token Plan credit. 9Router stores the billing credentials encrypted, excludes them from dashboard database exports, and does not expose the balance to inference API keys.

To use **Alibaba Studio** and **Alibaba Token Plan** under the same Alibaba Cloud account, add a separate key from each provider’s **Get API Key** link. In the second connection’s **Edit Connection**, choose the first connection under **Saved Alibaba sign-in** to reuse its quota authorization. Disconnecting quota on one connection does not disconnect the other. The embedded browser also keeps its sign-in in the selected browser profile until Alibaba expires it; select that profile again to reuse it.

Alibaba sign-in runs in headless Chromium and still shows the interactive browser in the dashboard. If Alibaba rejects headless sign-in, set `WEB_LOGIN_HEADLESS=false` to use the headed browser setup.

### 🏠 Self-hosted Providers

For speech and embeddings served from **your own** machine — whisper.cpp,
faster-whisper, Speaches, Kokoro-FastAPI, openedai-speech, llama.cpp/llama-server,
vLLM, Infinity, text-embeddings-inference, or anything else that speaks the OpenAI
shape.

| Provider | Endpoint used | Typical server |
| --- | --- | --- |
| **Self-hosted STT** | `/v1/audio/transcriptions` | whisper.cpp, faster-whisper |
| **Self-hosted TTS** | `/v1/audio/speech` | Kokoro-FastAPI, openedai-speech |
| **Self-hosted Embedding** | `/v1/embeddings` | llama-server, vLLM, Infinity |

Every other speech provider is a named cloud service with a fixed endpoint. These
three read their address from **each connection**, so one provider can front
several machines and load-balance across them like any other.

Set it on the connection as `providerSpecificData.baseUrl`:

| Provider | Give it | Result |
| --- | --- | --- |
| Self-hosted STT | the full URL — `http://host:8080/v1/audio/transcriptions` | used as-is |
| Self-hosted TTS | the server root — `http://host:8880` | `+ /v1/audio/speech` |
| Self-hosted Embedding | the **OpenAI base**, `/v1` included — `http://host:8080/v1` | `+ /embeddings` |

> **Mind the `/v1` on embeddings.** The adapter appends `/embeddings`, so
> `http://host:8080` resolves to `http://host:8080/embeddings` and misses the
> OpenAI route — llama-server answers **501**. Give it the same base URL an OpenAI
> client would use. A full `.../v1/embeddings` is also accepted, so a value pasted
> from a `curl` example works too.

The API key is not checked by most local servers, but the field must be non-empty:
it is what gives the connection a credentials record, and `baseUrl` lives there.
Any placeholder works.

Self-hosted Embedding has **no cloud fallback by design** — a connection saved
without a `baseUrl` is reported as a configuration error rather than quietly
falling back to `api.openai.com`, which would send your input text and API key to
a third party under a provider named "Self-hosted".

### Cohere and Pollinations free tiers

Add an API-key connection under **Providers → Free Tier**. Models populate automatically from the upstream catalog; `/v1/models/embedding` lists embedding models without manual registration.

- **Cohere**: obtain an [evaluation key](https://dashboard.cohere.com/api-keys). Evaluation access is rate-limited, capped at 1,000 calls/month and not intended for production; production keys can incur charges. Supports chat (streaming, tools, vision and structured output where the model supports them), embeddings and transcription. Use `cohere/<model>`, such as `cohere/embed-v4.0`. Embeddings accept `input_type`, `dimensions`, `truncate` and multimodal content arrays; image inputs must be base64 data URIs. Transcription requires `language`, JSON output and a supported audio file up to 25MB. See [Cohere's API documentation](https://docs.cohere.com/).
- **Pollinations**: obtain a [secret `sk_` key](https://enter.pollinations.ai/keys); `pk_` app keys cannot authenticate generation. Only models explicitly marked `paid_only: false` with a supported endpoint are auto-listed. Requests consume Pollen, including Quest Pollen where eligible: free-tier placement does not mean unlimited or zero-cost generation. Account balance, key budget and model permissions apply. Supports chat, embeddings, images/edits, speech/voices, transcription, decisions and OpenAI-protocol realtime. Video generation and polling use the native job API when an eligible video model is available; upstream has no edit/extension endpoints. Use `pollinations/<publisher>/<model>`; realtime uses the same model prefix at `/v1/realtime`. 3D output is not exposed because 9Router has no 3D endpoint. See [Pollinations' API documentation](https://gen.pollinations.ai/docs).

---

## 💡 Key Features

| Feature                                                                           | What It Does                                                                             | Why It Matters                                    |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 🚀 **RTK Token Saver** ([RTK](https://github.com/rtk-ai/rtk) ⭐40K)               | Compress tool outputs (`git status`, `find`, `ls`, `tree`...) before sending to LLM      | Save input tokens per request                     |
| 🧠 **Headroom Token Saver** ([Headroom](https://github.com/chopratejas/headroom)) | Optional external `/v1/compress` proxy before provider routing                           | Save more context tokens without changing clients |
| 🪨 **Caveman Mode** ([Caveman](https://github.com/JuliusBrussee/caveman) ⭐52K)   | Inject caveman-speak prompt → LLM replies terse, technical substance preserved           | Save **up to 65% output tokens**                  |
| 🐴 **Ponytail** ([Ponytail](https://github.com/DietrichGebert/ponytail))          | Inject "lazy senior dev" prompt → LLM writes minimal, YAGNI-first code (Lite/Full/Ultra) | **Fewer output tokens, less refactoring**         |
| 🎯 **Smart 3-Tier Fallback**                                                      | Auto-route: Subscription → Cheap → Free                                                  | Never stop coding, zero downtime                  |
| 📊 **Real-Time Quota Tracking**                                                   | Live token count + reset countdown                                                       | Maximize subscription value                       |
| 🔄 **Format Translation**                                                         | OpenAI ↔ Claude ↔ Gemini ↔ Cursor ↔ Kiro ↔ Vertex                                        | Works with any CLI tool                           |
| 👥 **Multi-Account Support**                                                      | Multiple accounts per provider                                                           | Load balancing + redundancy                       |
| 🔄 **Auto Token Refresh**                                                         | OAuth tokens refresh automatically                                                       | No manual re-login needed                         |
| 🎨 **Custom Combos**                                                              | Create unlimited model combinations                                                      | Tailor fallback to your needs                     |
| 📝 **Request Logging**                                                            | Debug mode with full request/response logs                                               | Troubleshoot issues easily                        |
| 💾 **Cloud Sync**                                                                 | Sync config across devices                                                               | Same setup everywhere                             |
| 📊 **Usage Analytics**                                                            | Track tokens, cost, trends over time                                                     | Optimize spending                                 |
| 🌐 **Deploy Anywhere**                                                            | Localhost, VPS, Docker, Cloudflare Workers                                               | Flexible deployment options                       |

Set `X-9Router-Token-Saver: off` to bypass all token savers for one chat request.

<details>
<summary><b>📖 Feature Details</b></summary>

### 🚀 RTK Token Saver

Tool outputs (`git diff`, `grep`, `find`, `ls`, `tree`, log dumps...) often eat 30-50% of your prompt budget. RTK detects them and applies smart, lossless compression **before** the request hits the LLM:

- **Filters:** `git-status`, `find`, `ls`, `tree`, `dedup-log`, `search-list`, `build-output`, `pytest`, `go-test`
- **Auto-detect:** No config needed — RTK peeks the first 1KB of each `tool_result` and picks the right filter.
- **Safe by design:** If a filter fails, throws, or makes output bigger, RTK silently keeps the original text. Errors never break your request.
- **Universal:** Works across all formats (OpenAI, Claude, Gemini, Cursor, Kiro, OpenAI Responses) because it runs **before** any format translation.
- **Default ON:** Toggle anytime in Dashboard → Endpoint settings.

```
Without RTK: 47K tokens sent to LLM
With RTK:    28K tokens sent to LLM   (40% saved · same context · same answer)
```

### 🧠 Headroom Token Saver

Headroom is optional and runs separately. 9Router calls Headroom's local `/v1/compress` endpoint, then keeps normal routing, fallback, auth, and usage tracking:

```
Client → 9Router → Headroom /v1/compress → 9Router → provider
```

Local setup:

```bash
pip install "headroom-ai[proxy]"
headroom proxy --port 8787
```

Enable in Dashboard → Endpoint → Token Saver → Headroom. Default URL: `http://localhost:8787`.

Docker examples:

```bash
# Headroom service in same Docker network
http://headroom:8787

# Headroom running on host machine
http://host.docker.internal:8787
```

If Headroom is down or returns an error, 9Router fails open and sends the original request.

### 🐴 Ponytail (Lazy Senior Dev)

Ponytail injects a _"lazy senior dev"_ system prompt into every request, biasing the LLM toward minimal, YAGNI-first code — deletion over addition, stdlib over new deps, one-liners over abstractions. Adapted from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail).

- **Lite** — Build what's asked, name the lazier alternative.
- **Full** — YAGNI ladder enforced: stdlib → native → existing deps → one-liner → minimal code.
- **Ultra** — YAGNI extremist: deletion first, ship the one-liner, challenge the rest of the requirement in the same response.

```
Without Ponytail: verbose code, extra abstractions, "just in case" scaffolding
With Ponytail:    shortest working diff, no unrequested abstractions, fewer tokens
```

Never trades away: input validation, error handling that prevents data loss, security, accessibility, or anything explicitly requested. Enable in Dashboard → Endpoint → Ponytail. Stacks with Caveman (output terseness) and RTK (input compression).

### 🎯 Smart 3-Tier Fallback

Create combos with automatic fallback:

```
Combo: "my-coding-stack"
  1. cc/claude-opus-4-6        (your subscription)
  2. glm/glm-4.7               (cheap backup, $0.6/1M)
  3. kr/MiniMax-M2.5           (free fallback)

→ Auto switches when quota runs out or errors occur
```

### 📊 Real-Time Quota Tracking

- Token consumption per provider
- Reset countdown (5-hour, daily, weekly)
- Cost estimation for paid tiers
- Monthly spending reports

### API key budgets and quota sets

Under **Endpoint & Key → API Keys → Manage key quotas**, combine personal quotas with multiple reusable templates. Each key has independent balances. Personal pricing rules come first, followed by templates in the listed order. The first set supplies the base weight and missing-price fallback. Editing a linked template changes the rules for everyone using it, not previously recorded charges. Scope each quota to all models, specific `provider/model` IDs, `provider/*`, or model groups. Combos are metered by the models actually used. Limits can reset daily, weekly (Monday), monthly in server time, or never.

Use **Manage key quotas** for the key's own budget, personal quotas and linked templates. Existing key limits remain weighted. Choose **Hard cap** on the key budget to count all successful billed requests in its current period, including earlier requests paid by other tiers. A $100 monthly key cap and a $20 weighted allowance permit at most $100 before blocking, not $120. A final or in-flight request can still cross the threshold.

Personal and template quotas can also be **hard caps**. Leave the scope empty for a global cap, or select models, providers or groups for a conditional cap. Each matching cap tracks the full charge independently of the selected weighted tier. For example, a daily Codex token cap blocks only Codex, while a monthly key-wide USD cap applies to every model. A new personal or template cap starts at zero; editing an existing quota keeps its recorded usage. Caps never act as extra spending balances.

For **weighted budgets**, higher weights go first (0 to 1,000,000). Matching budgets with equal weight form one tier: each receives the full charge. If any matching budget in that tier is exhausted, the entire tier is skipped. Check **Block matching requests** on a quota to stop instead of falling back when that quota runs out. When no matching tier has capacity or any matching hard cap is exhausted, requests return HTTP 429.

For example, set two model quotas to weight 100, the base budget to 50 and a reserve to 10. Both matching model quotas are charged together until one runs out, then the base budget is charged, then the reserve. A single request is never split between tiers. Changing weights does not reset usage.

The first matching pricing rule sets a fixed USD charge per successful invocation, custom input/output rates per million tokens, or a multiplier on the original price. If neither the provider nor the price catalog has a price, the set's synthetic input/output rates apply before the multiplier. Explicit zero prices remain zero. Rates affect USD budgets, not token counts or provider spend reports. Use fixed charges for models without token counts. Usage is recorded on completion: concurrent requests or a final large request can cross a limit.

**Allow async jobs with quotas** is off by default under **Key settings & access**. Enabling it permits background and batch submissions even when weighted budgets are exhausted, but exhausted hard caps still block new matching submissions. No funds are reserved. A completed response (JSON or stream), an incomplete response reporting usage, or a successful batch result row debits the key's current balances on first return. Repeated reads do not charge again. Unretrieved results are not charged; outstanding jobs may exceed limits. Key expiry and model access rules still apply.

#### Quota API

Every active, unexpired key can read its own balances, even after exhausting a budget. This includes existing keys that previously had local reporting disabled. Send `Authorization: Bearer <key>` to `GET /api/v1/key` (also `/v1/key`). Missing, invalid, paused or expired keys receive HTTP 401. Never send a provider credential.

```bash
curl -H "Authorization: Bearer $NINEROUTER_API_KEY" http://localhost:20128/api/v1/key
```

The [OpenRouter current-key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) response reports the base USD limit, UTC usage totals and USD budgets. `data.effective_budget` is null when the applicable budget depends on the model. `data.local_quotas` adds named token and USD balances, weights, reset timestamps and hard stops. Usage counts a request once even when multiple budgets are charged. Older records without a separate billed amount use the recorded base charge or original cost. `GET /v1/usages` (Kimi) and `GET /key/info` (LiteLLM) always report **local** data only.

**Upstream quota view** (`quotaAccess`) determines whether `data.upstream_quotas` is included. This section has the same `mode`, `connections`, `aggregated` and `errors` as `GET /api/quota` for the same key. Provider balances are not added to local budgets.

| `quotaAccess` | Provider information visible to the key |
| --- | --- |
| `none` (default) | No upstream requests or section. The separate `/api/quota` endpoint returns 403. |
| `anonymized-account` | Individual balances with stable `conn-…` labels instead of account names, emails or IDs. |
| `anonymized-aggregate` | Compatible balances combined per provider. Single accounts, shared subscriptions and incompatible rows keep anonymous labels. Exhausted broader limits contribute no remaining capacity to dependent limits. |
| `full` | Real connection IDs, names, emails and provider quota visibility settings. Grant only to trusted users. |

In `anonymized-aggregate`, a quota may include `nextReplenishment: { at, amount }`, the earliest known future gain in the quota's own units. Gains scheduled at the same time are summed. This is a snapshot estimate, not a full reset or a guarantee of future availability. OpenCode Go, Command Code, and ClinePass rules apply to included plan usage, not any separate pay-as-you-go fallback.

By default, restricted keys see only providers reachable through their allowed models, groups and combos. Set `quotaProviders` in `PUT /api/keys/{id}` to give a key a **separate** provider list for quota viewing. For example, `{"quotaAccess":"anonymized-account","quotaProviders":["codex","claude"]}` shows only those two providers, even if the key can call different models. This never grants inference access. An empty list shows no providers; `null` restores the inference-based scope. `none` overrides any list.

Use `?force=1` to request a refresh where supported. Failed connections appear in `errors` as `unavailable`. If the upstream lookup fails or times out, `/api/v1/key` still returns the local balances with `data.upstream_quotas.error` set to `unavailable`.

#### Local quota reporting in omp and pi

Set `NINEROUTER_API_KEY` in your shell and replace the example host with your 9Router server. Keep the key out of config files. Every active key can read its own balances without a separate permission. **Upstream quota view** controls only provider account information.

When the gateway reports a refill, OMP's `/usage` Overview shows the amount and its share of the quota on visible rows, and the countdown uses the next refill time. Details retain a separate window reset time when it differs. Pi's `/9router-usage` shows the refill amount, share, and scheduled time.

Open **Endpoint & Key → Key settings & access → View configuration examples** for copyable configurations using this server’s URL. **CLI Tools → Oh My Pi / Pi → Manual Config** offers tool-specific choices alongside standard model setup. The **Default demo key** selector is shared across these examples and the media provider, batch and combo curl examples in this browser. It remembers only the key ID. Selecting a key masks its preview but includes the actual key when you copy a configuration or curl command. Browser tests also use the selected key. Use a limited demo key and a trusted endpoint. Choose **Use NINEROUTER_API_KEY** to clear the selection: curl then reads the shell variable, and browser tests send no key unless you supply a one-time override. The setup prompt for omp never includes the key.

**Native omp, multiple balances (Kimi format).** The built-in resolver needs a stored API key, not just `apiKey` in `models.yml`. Use a disposable profile with its own `kimi-code` base URL so the key never shares a profile with real Kimi credentials. Run in Bash with Node.js and omp installed:

```bash
(
  set -eu
  : "${NINEROUTER_API_KEY:?Set NINEROUTER_API_KEY first}"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  export PI_CODING_AGENT_DIR="$tmp/agent" KIMI_CODE_BASE_URL='http://localhost:20127/v1'
  cd "$tmp"
  mkdir "$PI_CODING_AGENT_DIR"
  node -e '
    const fs = require("node:fs");
    const provider = {baseUrl: process.env.KIMI_CODE_BASE_URL};
    fs.writeFileSync("agent/models.yml", JSON.stringify({providers: {"kimi-code": provider}}));
    const credential = {type: "api_key", key: process.env.NINEROUTER_API_KEY};
    console.log(JSON.stringify({version: 1, credentials: [{provider: "kimi-code", credential}]}));
  ' | omp auth import -
  omp usage --no-extensions --provider kimi-code
)
```

`GET /v1/usages` reports each named quota and the base budget in descending weight order. Kimi shows percentages, with units in the labels. An unlimited key reports spend. Keep your normal provider for inference.

**Native omp fallback (LiteLLM).** To keep the `9router` provider name, use this in `~/.omp/agent/models.yml` instead. These are alternative native configurations, not automatic retries between providers.

```yaml
providers:
  9router:
    baseUrl: http://localhost:20127/v1
    api: openai-completions
    apiKey: NINEROUTER_API_KEY
    discovery:
      type: litellm
```

`omp usage` reads `GET /key/info` for `sk-` keys. This shows one USD budget: the tightest one in the active tier, or the base USD limit when the tier depends on the model. Without a representable USD limit, only spend is reported. Use the OpenRouter endpoint for all named balances and token limits.

**9Router extension for omp.** Install once in your omp profile to sync native compaction for the active model and see permitted balances in `/usage`. Compaction works without quota access. No 9Router checkout is required.

1. Review the [extension source on GitHub](https://github.com/BadAimWeeb/9router/tree/master/integrations/9router-usage). Download all three files from your trusted gateway. Save `omp.js` as `index.js` so [omp loads it automatically](https://github.com/can1357/oh-my-pi/blob/main/docs/extension-loading.md). For `omp --profile NAME`, set `agent` below to that profile’s agent directory (normally `~/.omp/profiles/NAME/agent`) and use the same profile for the remaining steps.

   ```bash
   (
     set -eu
     agent="${PI_CODING_AGENT_DIR:-${PI_CONFIG_DIR:-$HOME/.omp}/agent}"
     dir="$agent/extensions/9router-usage"
     mkdir -p "$dir"
     tmp=$(mktemp -d "$dir/.install.XXXXXX")
     trap 'rm -rf "$tmp"' EXIT
     for file in quotas.js compaction.js omp.js; do
       curl -fsS "http://localhost:20127/api/integrations/9router-usage/$file" -o "$tmp/$file"
     done
     mv "$tmp/quotas.js" "$tmp/compaction.js" "$dir/"
     mv "$tmp/omp.js" "$dir/index.js"
   )
   ```

2. Register the installed entry once in your profile’s `config.yml` so it loads even when automatic discovery is disabled. Append to any existing `extensions` list and adjust the path for a named profile.

   ```yaml
   extensions:
     - ~/.omp/agent/extensions/9router-usage/index.js
   ```

   If `9router` already uses `openai-models-list`, no new provider configuration is necessary. Otherwise, merge this provider into the same profile’s `models.yml` (default `~/.omp/agent/models.yml`). Export `NINEROUTER_API_KEY` in the shell that starts omp. If migrating from a static setup, remove only generated 9Router compaction entries under `models` and `modelOverrides`. Keep hand-written settings and explicit opt-outs.

   ```yaml
   providers:
     9router:
       baseUrl: http://localhost:20127/v1
       apiKey: NINEROUTER_API_KEY
       api: openai-completions
       authHeader: true
       disableStrictTools: true
       discovery:
         type: openai-models-list
   ```

   omp discovers the models visible to the key. The extension refreshes the active model’s compaction settings at startup, on session switches and before the next prompt after a model change or five minutes. No YAML regeneration is needed.

3. Restart `omp` normally. Remove any previous `-e` argument for this extension to avoid loading it twice. Open `/usage` and press `r` for fresh 9Router balances without turning off background polling. Select a 9router model and use `/9router-sync` to refresh usage and native compaction together. Upstream quota windows are shown independently, so an exhausted account does not mark another account as blocked. To update the extension itself, repeat step 1 and restart omp.
4. Enter `/usage` in omp. The standalone `omp usage` command can skip auto-discovered extensions, so point it at the same installed entry when checking from a separate terminal:

   ```bash
   omp usage --provider 9router -e "${PI_CODING_AGENT_DIR:-${PI_CONFIG_DIR:-$HOME/.omp}/agent}/extensions/9router-usage/index.js"
   ```

   On HTTP 401, check that the key is active and unexpired. The extensions read `GET /api/v1/key` and only fall back to `GET /key/info` if the detailed endpoint is absent.

**Client-side video understanding.** With an omp build that supports `video_read` and the current 9Router extension, select `openai/gpt-6.3-astra` or `cx/gpt-6.3-astra` and attach a video. The original file stays with the harness. The selected upstream receives only the requested metadata, frames and audio; Codex uses a compatibility translation rather than the hosted Video Understanding app.

Other harnesses can check `capabilities.videoRead` on the exact `/v1/models` row. The `client` execution mode uses the [OpenAI client video protocol](https://developers.openai.com/api/docs/guides/tools-video-understanding): use `store: false` and replay the response output with your tool results. For Codex video history, use local compaction instead of the standalone `/v1/responses/compact` endpoint.

**Gateway-executed video understanding.** Set `NINEROUTER_HOSTED_VIDEO=1` and install `ffmpeg` and `ffprobe` on the gateway's `PATH`. Supported Astra routes then advertise `server` in `capabilities.videoRead.execution`. A valid 9Router API key is required, even if the gateway normally permits unauthenticated chat.

1. Upload a local video with `POST /v1/files`, multipart fields `file=@clip.mp4` and `purpose=user_data`.
2. Use the returned ID in `/v1/responses` with `tools: [{"type":"video_read","execution":"server"}]` and a user content part `{"type":"input_video_reference","execution":"server","file_id":"<uploaded ID>"}`. 9Router handles decoding and returns the tool results and answer as JSON or Responses events.
3. Keep the file ID for follow-ups, or remove the upload early with `DELETE /v1/files/<id>`. Uploads expire after 24 hours by default. For a shorter lifetime, send `expires_after[anchor]=created_at` and `expires_after[seconds]` between `3600` and `86400` with the upload. Reads never extend the expiry.

The original recording is stored temporarily on the gateway; selected frames and audio go to the routed upstream. Uploads are API-key scoped and local to one gateway process. Limits are 32 MiB per file, four files per key, and 128 MiB total. This is the video subset of the Files API, not general-purpose file storage. Remote video URLs, stored or background Responses, and `previous_response_id` are not supported. Replay inline history and include the uploaded reference for follow-ups. omp can keep decoding locally without uploading the original.

**Gemini-compatible video clients.** Clients that submit video inline to the Gemini API (including custom-endpoint integrations for [Antigravity CLI](https://antigravity.google/docs/install#point-the-cli-to-a-custom-endpoint) and [Antigravity SDK](https://antigravity.google/docs/sdk/authentication#advanced-endpoint-options-with-geminiapiendpoint)) can use 9Router's Gemini-compatible `POST /v1beta/models/<gemini-model>:generateContent` or `:streamGenerateContent?alt=sse`. Set the client base URL to the 9Router origin, supply a 9Router API key, and configure a Gemini API connection on the gateway. Use a video-capable Gemini model. The entire inline video (up to 32 MiB decoded per request) goes to Google unchanged, including native video options. No hosted upload or FFmpeg is needed. Google Files references and Antigravity OAuth upstream routing are not part of this path.

The same Gemini-compatible endpoints can route inline video to `openai/gpt-6.3-astra` or `cx/gpt-6.3-astra` with hosted video enabled. 9Router stages the attachment for that request, runs Astra's read loop internally, and returns a Gemini-format answer or function call. Only sampled media goes upstream, and the staged clip is retired when the request ends. Astra controls sampling; trim the clip before sending it if you need to restrict access to a specific time range.

Antigravity CLI can reject unknown model names before contacting the gateway. For that client, keep its recognized model selection and set `GOOGLE_GEMINI_BASE_URL` to `http://127.0.0.1:20128/gemini-astra/cx/gpt-6.3-astra` (adjust the origin as needed). Enable its `gemini` model provider and set `GEMINI_API_KEY` to your 9Router key. The base URL pins the upstream, including auxiliary text requests; the CLI's displayed model name does not choose the upstream. Video streaming returns a completed candidate after the internal reads, not token-by-token output.

**Experimental Skydive signaling.** Set `NINEROUTER_SKYDIVE_ACCOUNTS` to a JSON object mapping 9Router API key IDs to eligible Codex OAuth connection IDs (not the key or token values). The authenticated dashboard's `/api/keys` and `/api/providers` list the respective IDs. Restart the gateway. A compatible client with a configurable endpoint can send its WebRTC offer to `POST /v1/skydive` or `POST /realtime/sd` with `Authorization: Bearer <9Router key>`. Use a separate key per account; a key is pinned to its assigned connection, with no fallback on account denial or rate limit. Restricted keys must allow `cx/skydive` (or `cx/*`); usage-budgeted keys are rejected because the gateway cannot meter these sessions.

This forwards only signaling to the **undocumented** ChatGPT service. The client's screen, audio, and commands travel directly between the client and OpenAI; 9Router cannot see, stop, or apply approvals to an established session. Use only with accounts and regions already entitled to Skydive, and with trusted clients that implement their own input approvals and Stop control. Stock clients without a configurable endpoint are not supported. The relay does not impersonate the stock client, route through proxies, or bypass upstream denials. Limit exposure to trusted users.

**Optional processing tools for MCP and omp.** The [9Router processing integration](integrations/9router-processing/README.md) adds speech synthesis and transcription, image generation and editing, video generation and job polling, decisions, web search/fetch, embeddings, reranking, and document parsing. Run it as a local stdio MCP server in other harnesses, or load the separate omp extension. The MCP server also samples registered local videos with FFmpeg; omp can keep using its native video tool.

**pi extension.** Use this `~/.pi/agent/models.json` example, replacing the model ID with one served by your router. Current pi uses `$NINEROUTER_API_KEY`; on the older `@mariozechner` release omit the `$`. For pi, download [pi.js and quotas.js](https://github.com/BadAimWeeb/9router/tree/master/integrations/9router-usage) from your trusted gateway into a separate directory:

```bash
(
  set -eu
  dir="$HOME/.local/share/9router/usage"
  mkdir -p "$dir"
  for file in pi.js quotas.js; do
    curl -fsS "http://localhost:20127/api/integrations/9router-usage/$file" -o "$dir/$file"
  done
)
```

Run `pi -e "$HOME/.local/share/9router/usage/pi.js" --provider 9router --model openai/gpt-4o` and enter `/9router-usage`.

```json
{
  "providers": {
    "9router": {
      "baseUrl": "http://localhost:20127/v1",
      "api": "openai-completions",
      "apiKey": "$NINEROUTER_API_KEY",
      "models": [{ "id": "openai/gpt-4o" }]
    }
  }
}
```

### 🔄 Format Translation

Seamless translation between formats:

- **OpenAI** ↔ **Claude** ↔ **Gemini** ↔ **Cursor** ↔ **Kiro** ↔ **Vertex** ↔ **Antigravity** ↔ **Ollama** ↔ **OpenAI Responses**
- Your CLI tool sends OpenAI format → 9Router translates → Provider receives native format
- Works with any tool that supports custom OpenAI endpoints

### 👥 Multi-Account Support

- Add multiple accounts per provider
- Auto round-robin or priority-based routing
- Fallback to next account when one hits quota

### 🔄 Auto Token Refresh

- OAuth tokens automatically refresh before expiration
- No manual re-authentication needed
- Seamless experience across all providers

### 🎨 Custom Combos

- Create unlimited model combinations
- Mix subscription, cheap, and free tiers
- Name your combos for easy access
- Share combos across devices with Cloud Sync

### 📝 Request Logging

- Enable debug mode for full request/response logs
- Track API calls, headers, and payloads
- Troubleshoot integration issues
- Export logs for analysis

### 💾 Cloud Sync

- Sync providers, combos, and settings across devices
- Automatic background sync
- Secure encrypted storage
- Access your setup from anywhere

#### Cloud Runtime Notes

- Prefer server-side cloud variables in production:
  - `BASE_URL` (internal callback URL used by sync scheduler)
  - `CLOUD_URL` (cloud sync endpoint base)
- `NEXT_PUBLIC_BASE_URL` and `NEXT_PUBLIC_CLOUD_URL` are still supported for compatibility/UI, but server runtime now prioritizes `BASE_URL`/`CLOUD_URL`.
- Cloud sync requests now use timeout + fail-fast behavior to avoid UI hanging when cloud DNS/network is unavailable.

### 📊 Usage Analytics

- Track token usage per provider and model
- Cost estimation and spending trends
- Monthly reports and insights
- Optimize your AI spending
- [Retrieve per-key usage with the dashboard API](docs/usage-by-key.md)

> **💡 IMPORTANT - Understanding Dashboard Costs:**
>
> The "cost" displayed in Usage Analytics is **for tracking and comparison purposes only**.
> 9Router itself **never charges** you anything. You only pay providers directly (if using paid services).
>
> **Example:** If your dashboard shows "$290 total cost" while using Kiro free models, this represents
> what you would have paid using paid APIs directly. Your actual cost = **$0** (Kiro free tier: ~50 credits/mo).
>
> Think of it as a "savings tracker" showing how much you're saving by using free models or
> routing through 9Router!

### 🌐 Deploy Anywhere

- 💻 **Localhost** - Default, works offline
- ☁️ **VPS/Cloud** - Share across devices
- 🐳 **Docker** - One-command deployment
- 🚀 **Cloudflare Workers** - Global edge network

</details>

---

## 💰 Pricing at a Glance

| Tier                | Provider              | Cost         | Quota Reset      | Best For                                |
| ------------------- | --------------------- | ------------ | ---------------- | --------------------------------------- |
| **🚀 TOKEN SAVER**  | **RTK (built-in)**    | **FREE**     | Always on        | **Save 20-40% tokens on EVERY request** |
| **💳 SUBSCRIPTION** | Claude Code (Pro/Max) | $20-200/mo   | 5h + weekly      | Already subscribed                      |
|                     | Codex (Plus/Pro)      | $20-200/mo   | 5h + weekly      | OpenAI users                            |
|                     | GitHub Copilot        | $10-19/mo    | Monthly          | GitHub users                            |
|                     | Cursor IDE            | $20/mo       | Monthly          | Cursor users                            |
| **💰 CHEAP**        | GLM-5.1 / GLM-4.7     | $0.6/1M      | Daily 10AM       | Budget backup                           |
|                     | MiniMax M2.7          | $0.2/1M      | 5-hour rolling   | Cheapest option                         |
|                     | Kimi K2.5             | $9/mo flat   | 10M tokens/mo    | Predictable cost                        |
 | **🆓 FREE**         | Kiro AI               | $0           | 50 credits/mo    | Claude 4.5 + GLM-5 + MiniMax free (paid tiers above) |
 |                     | OpenCode Free         | $0           | Varies*          | No auth, auto-fetch models (list changes over time) |
 |                     | Vertex AI             | $300 credits | New GCP accounts | Gemini 3 Pro + DeepSeek + GLM-5 (use Vertex AI Studio endpoint for free credits) |

**💡 Pro Tip:** RTK + Kiro AI + OpenCode Free combo = **$0 cost + 20-40% token savings**!

---

### 📊 Understanding 9Router Costs & Billing

**9Router Billing Reality:**

✅ **9Router software = FREE forever** (open source, never charges)  
✅ **Dashboard "costs" = Display/tracking only** (not actual bills)  
✅ **You pay providers directly** (subscriptions or API fees)  
✅ **FREE providers stay FREE** (Kiro ~50 credits/mo, OpenCode Free, Vertex $300 credits = $0 within free-tier limits) — note iFlow/Qwen/Gemini CLI free tiers were discontinued in 2026
❌ **9Router never sends invoices** or charges your card

**How Cost Display Works:**

The dashboard shows **estimated costs** as if you were using paid APIs directly. This is **not billing** - it's a comparison tool to show your savings.

**Example Scenario:**

```
Dashboard Display:
• Total Requests: 1,662
• Total Tokens: 47M
• Display Cost: $290

Reality Check:
• Provider: Kiro (free tier: ~50 credits/mo)
• Actual Payment: $0.00
• What $290 Means: Amount you SAVED by using free models!
```

**Payment Rules:**

- **Subscription providers** (Claude Code, Codex): Pay them directly via their websites
- **Cheap providers** (GLM, MiniMax): Pay them directly, 9Router just routes
- **FREE providers** (Kiro, OpenCode Free, Vertex): Genuinely free within their free-tier limits, no hidden charges
- **9Router**: Never charges anything, ever

---

## 🎯 Use Cases

### Case 1: "I have Claude Pro subscription"

**Problem:** Quota expires unused, rate limits during heavy coding

**Solution:**

```
Combo: "maximize-claude"
  1. cc/claude-opus-4-7        (use subscription fully)
  2. glm/glm-5.1               (cheap backup when quota out)
  3. kr/claude-sonnet-4.5      (free emergency fallback)

Monthly cost: $20 (subscription) + ~$5 (backup) = $25 total
vs. $20 + hitting limits = frustration
```

### Case 2: "I want zero cost"

**Problem:** Can't afford subscriptions, need reliable AI coding

**Solution:**

```
Combo: "free-forever"
  1. kr/claude-sonnet-4.5      (Claude 4.5 free via Kiro, ~50 credits/mo)
  2. kr/glm-5                  (GLM-5 free via Kiro)
  3. oc/<auto>                 (OpenCode Free, no auth)

Monthly cost: $0
Quality: Production-ready models + RTK saves 20-40% tokens
```

### Case 3: "I need 24/7 coding, no interruptions"

**Problem:** Deadlines, can't afford downtime

**Solution:**

```
Combo: "always-on"
  1. cc/claude-opus-4-7        (best quality)
  2. cx/gpt-5.5                (second subscription)
  3. glm/glm-5.1               (cheap, resets daily)
  4. minimax/MiniMax-M2.7      (cheapest, 5h reset)
  5. kr/claude-sonnet-4.5      (free via Kiro, ~50 credits/mo)

Result: 5 layers of fallback = zero downtime
Monthly cost: $20-200 (subscriptions) + $10-20 (backup)
```

### Case 4: "I want FREE AI in OpenClaw"

**Problem:** Need AI assistant in messaging apps (WhatsApp, Telegram, Slack...), completely free

**Solution:**

```
Combo: "openclaw-free"
  1. kr/claude-sonnet-4.5      (Claude 4.5 free)
  2. kr/glm-5                  (GLM-5 free)
  3. kr/MiniMax-M2.5           (MiniMax free)

Monthly cost: $0
Access via: WhatsApp, Telegram, Slack, Discord, iMessage, Signal...
```

---

## ❓ Frequently Asked Questions

<details>
<summary><b>📊 Why does my dashboard show high costs?</b></summary>

The dashboard tracks your token usage and displays **estimated costs** as if you were using paid APIs directly. This is **not actual billing** - it's a reference to show how much you're saving by using free models or existing subscriptions through 9Router.

**Example:**

- **Dashboard shows:** "$290 total cost"
- **Reality:** You're using Kiro free models (~50 credits/mo)
- **Your actual cost:** **$0.00**
- **What $290 means:** Amount you **saved** by using free models instead of paid APIs!

The cost display is a "savings tracker" to help you understand your usage patterns and optimization opportunities.

</details>

<details>
<summary><b>💳 Will I be charged by 9Router?</b></summary>

**No.** 9Router is free, open-source software that runs on your own computer. It never charges you anything.

**You only pay:**

- ✅ **Subscription providers** (Claude Code $20/mo, Codex $20-200/mo) → Pay them directly on their websites
- ✅ **Cheap providers** (GLM, MiniMax) → Pay them directly, 9Router just routes your requests
- ❌ **9Router itself** → **Never charges anything, ever**

9Router is a local proxy/router. It doesn't have your credit card, can't send invoices, and has no billing system. It's completely free software.

</details>

<details>
<summary><b>🆓 Are FREE providers really unlimited?</b></summary>

**Mostly!** The current FREE providers (Kiro, OpenCode Free, Vertex) are genuinely free, but free tiers have limits:

These are free services offered by those respective companies:

- **Kiro AI**: ~50 credits/month free (plus 500 trial credits for new accounts in the first 30 days) via AWS Builder ID / Google / GitHub OAuth. Paid tiers available above that.
- **OpenCode Free**: No-auth passthrough proxy, models auto-fetched from `opencode.ai/zen/v1/models`. The free model list fluctuates over time (some models free only for limited promos) — subject to change without notice.
- **Vertex AI**: $300 free credits for new Google Cloud accounts (90 days). Since Mar 2026 the Gemini API endpoint no longer consumes these credits — use the **Vertex AI Studio** endpoint instead.

9Router just routes your requests to them - there's no "catch" or future billing from 9Router itself. They're truly free services, and 9Router makes them easy to use with fallback support.

**Discontinued free tiers (no longer recommended):**

- ❌ **iFlow**: Was free unlimited, now changed to paid (2026)
- ❌ **Qwen Code**: Free OAuth tier fully discontinued by Alibaba on 2026-04-15
- ❌ **Gemini CLI**: Service fully shut down by Google on 2026-06-18 (replaced by the closed-source Antigravity CLI). Discontinued — do not use.

</details>

<details>
<summary><b>💰 How do I minimize my actual AI costs?</b></summary>

**Free-First Strategy:**

1. **Start with 100% free combo:**

   ```
   1. kr/glm-5 (GLM-5 free via Kiro, ~50 credits/mo)
   2. OpenCode Free models (no auth, auto-fetched)
   3. Vertex AI Gemini 3 Pro (using the Vertex AI Studio endpoint with $300 credits)
   ```

   **Cost: $0/month** (within Kiro's free credit cap; OpenCode/Vertex subject to their free-tier limits)

2. **Add cheap backup** only if you need it:

   ```
   4. glm/glm-4.7 ($0.6/1M tokens)
   ```

   **Additional cost: Only pay for what you actually use**

3. **Use subscription providers last:**
   - Only if you already have them
   - 9Router helps maximize their value through quota tracking

**Result:** Most users can operate at $0/month using only free tiers!

</details>

<details>
<summary><b>📈 What if my usage suddenly spikes?</b></summary>

9Router's smart fallback prevents surprise charges:

**Scenario:** You're on a coding sprint and blow through your quotas

**Without 9Router:**

- ❌ Hit rate limit → Work stops → Frustration
- ❌ Or: Accidentally rack up huge API bills

**With 9Router:**

- ✅ Subscription hits limit → Auto-fallback to cheap tier
- ✅ Cheap tier gets expensive → Auto-fallback to free tier
- ✅ Never stop coding → Predictable costs

**You're in control:** Set spending limits per provider in dashboard, and 9Router respects them.

</details>

---

## 📖 Setup Guide

<details>
<summary><b>🔐 Subscription Providers (Maximize Value)</b></summary>

### Claude Code (Pro/Max)

```bash
Dashboard → Providers → Connect Claude Code
→ OAuth login → Auto token refresh
→ 5-hour + weekly quota tracking

Models:
  cc/claude-opus-4-7
  cc/claude-opus-4-6
  cc/claude-sonnet-4-6
  cc/claude-haiku-4-5-20251001
```

**Pro Tip:** Use Opus for complex tasks, Sonnet for speed. 9Router tracks quota per model!

### Provider-native context compaction

**Discovery.** `GET /v1/models` and `GET /v1/models/{provider}/{model}` publish `capabilities.compaction` for each visible language model. `protocol` selects the wire format. `endpoint` is the gateway path for an explicit request, or `null` for automatic-only or unsupported models. `trigger` indicates Responses V2, `streaming` indicates streaming compaction, and `automatic` indicates threshold support. A combo never advertises native compaction: different seats may not be able to read each other's checkpoints.

**Providers → Available Models** shows these capabilities. Select **Auto** for the gateway's provider/model defaults, **Off** to block native compaction for that model, or **On** to opt in a compatible deployment. Only opt in after confirming upstream support. Discovery is not a live probe and does not guarantee your account has access. Custom OpenAI-compatible Responses providers are off by default because many gateways (for example Sail Research) implement `/v1/responses` without `/v1/responses/compact`.

**CLI Tools → Oh My Pi → Manual Config** offers two setups. Choose **omp · 9Router extension** for automatic discovery and compaction updates. **Standard model setup**, Apply Settings and `9router connect` generate static settings for use without the extension. Regenerate static profiles after changing keys or overrides. omp uses Responses for eligible models, streaming V2 only with a trigger, and Anthropic Messages for Claude. Other models keep local summarization. Pi uses its Responses adapter where supported, not omp's `remoteCompaction` options.

Send `POST /v1/responses/compact` (also `/v1/compact`) before the history exceeds the model's context window. Use a single provider/model, not a combo. The gateway requests a checkpoint from the provider; it does not generate a text summary or switch to a chat model. Model permissions, key budgets and usage accounting apply.

```bash
curl -fsS http://localhost:20127/v1/responses/compact \
  -H "Authorization: Bearer $NINEROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"openai/gpt-5.4","input":[{"role":"user","content":"Remember the deployment is blue."},{"role":"assistant","content":"Understood."}]}'
```

Use `cx/gpt-5.4` for Codex OAuth. Keep the returned `output` array intact, including opaque `compaction` items. Use that array plus your next message as `input` on `/v1/responses` with the same provider, account and model. Never log or decode checkpoints. For stored history, only gateway-owned `resp_9r_…` IDs are accepted as `previous_response_id`. Standalone compact returns JSON; use the normal Responses route for streaming.

- [OpenAI](https://developers.openai.com/api/docs/guides/compaction): `/v1/responses` also accepts `context_management: [{"type":"compaction","compact_threshold":200000}]` or a final `{"type":"compaction_trigger"}` input item. [Codex](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact_remote_v2_attempt.rs) can use the trigger when the standalone endpoint is unavailable.
- [Azure](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses#compact-a-response), [xAI](https://docs.grok.com/developers/advanced-api-usage/context-compaction), [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis/responses/compaction) and custom nodes configured for Responses use their own endpoints. Support depends on the deployment. Use standalone compaction for xAI. For OpenRouter, use `context_management` on `/v1/responses` with an OpenAI model pinned to OpenAI or Azure, not standalone compact.
- [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand) and [Bedrock Claude](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-compaction.html) use `/v1/messages` instead. Send `"compaction":{"type":"summarize"}` or `"context_management":{"edits":[{"type":"compact_20260112"}]}` on supported models. For on-demand compaction, check `stop_reason` is `compaction` and a nonempty summary was returned before replacing history. Replay the exact signed block as assistant content. 9Router supplies the corresponding beta flag.

### OpenAI Codex (Plus/Pro)

```bash
Dashboard → Providers → Connect Codex
→ OAuth login (port 1455)
→ 5-hour + weekly reset

Models:
  cx/gpt-5.5
  cx/gpt-5.4
  cx/gpt-5.3-codex
  cx/gpt-5.2-codex
```

### GitHub Copilot

```bash
Dashboard → Providers → Connect GitHub
→ OAuth via GitHub
→ Monthly reset (1st of month)

Models:
  gh/gpt-5.4
  gh/claude-opus-4.7
  gh/claude-sonnet-4.6
  gh/gemini-3.1-pro-preview
  gh/grok-code-fast-1
```

### Cursor IDE

```bash
Dashboard → Providers → Connect Cursor
→ OAuth login
→ Monthly subscription

Models:
  cu/claude-4.6-opus-max
  cu/claude-4.5-sonnet-thinking
  cu/gpt-5.3-codex
```

</details>

<details>
<summary><b>💰 Cheap Providers (Backup)</b></summary>

### GLM-5.1 / GLM-4.7 (Daily reset, $0.6/1M)

1. Sign up: [Zhipu AI](https://open.bigmodel.cn/)
2. Get API key from Coding Plan
3. Dashboard → Add API Key:
   - Provider: `glm`
   - API Key: `your-key`

**Use:** `glm/glm-5.1`, `glm/glm-5`, `glm/glm-4.7`

**Pro Tip:** Coding Plan offers 3× quota at 1/7 cost! Reset daily 10:00 AM.

### MiniMax M2.7 (5h reset, $0.20/1M)

1. Sign up: [MiniMax](https://www.minimax.io/)
2. Get API key
3. Dashboard → Add API Key

**Use:** `minimax/MiniMax-M2.7`, `minimax/MiniMax-M2.5`

**Pro Tip:** Cheapest option for long context (1M tokens)!

### Kimi K2.5 ($9/month flat)

1. Subscribe: [Moonshot AI](https://platform.moonshot.ai/)
2. Get API key
3. Dashboard → Add API Key

**Use:** `kimi/kimi-k2.5`, `kimi/kimi-k2.5-thinking`

**Pro Tip:** Fixed $9/month for 10M tokens = $0.90/1M effective cost!

</details>

<details>
<summary><b>🆓 FREE Providers (Recommended)</b></summary>

### Kiro AI (Claude 4.5 + GLM-5 + MiniMax FREE)

```bash
Dashboard → Connect Kiro
→ AWS Builder ID, AWS IAM Identity Center, Google, or GitHub
→ ~50 free credits/month (paid tiers above)

Models:
  kr/claude-sonnet-4.5
  kr/claude-haiku-4.5
  kr/glm-5
  kr/MiniMax-M2.5
  kr/qwen3-coder-next
  kr/deepseek-3.2
```

**Pro Tip:** Best free option for Claude. No API key, no payment (free tier: ~50 credits/month, paid tiers above).

### OpenCode Free (No auth, auto-fetch models)

```bash
Dashboard → Connect OpenCode Free
→ No login required (passthrough proxy)
→ Models auto-fetched from opencode.ai/zen/v1/models
```

**Pro Tip:** Fastest setup. Just connect and start coding.

### Vertex AI ($300 free credits for new GCP accounts)

```bash
Dashboard → Connect Vertex AI
→ Upload Google Cloud Service Account JSON
→ Enable Vertex AI API in your GCP project

Models:
  vertex/gemini-3.1-pro-preview
  vertex/gemini-3-flash-preview
  vertex/gemini-2.5-flash

Vertex Partner (Anthropic / DeepSeek / GLM / Qwen via Vertex):
  vertex-partner/glm-5-maas
  vertex-partner/deepseek-v3.2-maas
  vertex-partner/qwen3-next-80b-a3b-thinking-maas
```

For a raw Google Cloud API-key connection, set the following through
`PUT /api/providers/<connection-id>` to select the global endpoint:

```json
{
  "providerSpecificData": {
    "projectId": "YOUR_GOOGLE_CLOUD_PROJECT_ID",
    "location": "global"
  }
}
```

With an explicit project, API-key requests honor `location` and default to
`global` when it is omitted. Connections without an explicit project retain
the projectless endpoint. Gemini 4 Argon supports `global`, `us`, and `eu`,
not regional locations such as `europe-west1`; see
[Google's supported locations](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-argon).

**Pro Tip:** New Google Cloud accounts get $300 credits free for 90 days. Plenty for daily coding.

</details>

<details>
<summary><b>🎨 Create Combos</b></summary>

### Example 1: Maximize Subscription → Cheap Backup

```
Dashboard → Combos → Create New

Name: premium-coding
Models:
  1. cc/claude-opus-4-7 (Subscription primary)
  2. glm/glm-5.1 (Cheap backup, $0.6/1M)
  3. minimax/MiniMax-M2.7 (Cheapest fallback, $0.20/1M)

Use in CLI: premium-coding

Monthly cost example (100M tokens):
  80M via Claude (subscription): $0 extra
  15M via GLM: $9
  5M via MiniMax: $1
  Total: $10 + your subscription
```

### Example 2: Free-Only (Zero Cost)

```
Name: free-combo
Models:
  1. kr/claude-sonnet-4.5 (Claude 4.5 free via Kiro, ~50 credits/mo)
  2. kr/glm-5 (GLM-5 free via Kiro)
  3. vertex/gemini-3.1-pro-preview ($300 free credits)

Cost: $0 forever (+ 20-40% token savings via RTK)!
```

</details>

<details>
<summary><b>🔧 CLI Integration</b></summary>

### Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20128/v1
  OpenAI API Key: [from 9router dashboard]
  Model: cc/claude-opus-4-7
```

Or use combo: `premium-coding`

### Claude Code

Edit `~/.claude/config.json`:

```json
{
  "anthropic_api_base": "http://localhost:20128/v1",
  "anthropic_api_key": "your-9router-api-key"
}
```

### Codex CLI

```bash
export OPENAI_BASE_URL="http://localhost:20128"
export OPENAI_API_KEY="your-9router-api-key"

codex "your prompt"
```

### OpenClaw

**Option 1 — Dashboard (recommended):**

```
Dashboard → CLI Tools → OpenClaw → Select Model → Apply
```

**Option 2 — Manual:** Edit `~/.openclaw/openclaw.json`:

```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "9router/kr/claude-sonnet-4.5"
      }
    }
  },
  "models": {
    "providers": {
      "9router": {
        "baseUrl": "http://127.0.0.1:20128/v1",
        "apiKey": "sk_9router",
        "api": "openai-completions",
        "models": [
          {
            "id": "kr/claude-sonnet-4.5",
            "name": "Claude Sonnet 4.5 (Kiro Free)"
          }
        ]
      }
    }
  }
}
```

> **Note:** OpenClaw only works with local 9Router. Use `127.0.0.1` instead of `localhost` to avoid IPv6 resolution issues.

### Cline / Continue / RooCode

```
Provider: OpenAI Compatible
Base URL: http://localhost:20128/v1
API Key: [from dashboard]
Model: cc/claude-opus-4-7
```

</details>

<details>
<summary><b>🚀 Deployment</b></summary>

### VPS Deployment

```bash
# Clone and install
git clone https://github.com/decolua/9router.git
cd 9router
npm install
npm run build

# Configure
export JWT_SECRET="your-secure-secret-change-this"
export INITIAL_PASSWORD="your-password"
export DATA_DIR="/var/lib/9router"
export PORT="20128"
export HOSTNAME="0.0.0.0"
export NODE_ENV="production"
export NEXT_PUBLIC_BASE_URL="http://localhost:20128"
export NEXT_PUBLIC_CLOUD_URL="https://9router.com"
export API_KEY_SECRET="endpoint-proxy-api-key-secret"
export MACHINE_ID_SALT="endpoint-proxy-salt"

# Start
npm run start

# Or use PM2
npm install -g pm2
pm2 start npm --name 9router -- start
pm2 save
pm2 startup
```

### Docker

Published images (multi-platform `linux/amd64` + `linux/arm64`):

- Docker Hub: [`decolua/9router`](https://hub.docker.com/r/decolua/9router)
- GHCR: [`ghcr.io/decolua/9router`](https://github.com/decolua/9router/pkgs/container/9router)

**Quick start (use published image):**

```bash
docker run -d \
  --name 9router \
  -p 20128:20128 \
  -v "$HOME/.9router:/app/data" \
  -e DATA_DIR=/app/data \
  decolua/9router:latest
```

→ Open http://localhost:20128

**Build from source (dev):**

```bash
git clone https://github.com/decolua/9router.git
cd 9router/app
docker build -t 9router .
docker run -d --name 9router -p 20128:20128 \
  -v "$HOME/.9router:/app/data" -e DATA_DIR=/app/data 9router
```

**Container defaults:**

- `PORT=20128`
- `HOSTNAME=0.0.0.0`

**Useful commands:**

```bash
docker logs -f 9router
docker restart 9router
docker stop 9router && docker rm 9router
docker pull decolua/9router:latest   # update to latest
```

**Data persistence:** `$HOME/.9router/db/data.sqlite` on host ↔ `/app/data/db/data.sqlite` in container.

### Environment Variables

| Variable                                             | Default                                  | Description                                                                         |
| ---------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| `JWT_SECRET`                                         | Auto-generated (`~/.9router/jwt-secret`) | JWT signing secret for dashboard auth cookie (override to share across instances)   |
| `INITIAL_PASSWORD`                                   | `123456`                                 | First login password when no saved hash exists                                      |
| `DISABLE_TUNNEL_CREATION` | `false` | Set to `true` to hide and block new Cloudflare Tunnel and Tailscale setup without stopping existing connections or recovery. |
| `DATA_DIR`                                           | `~/.9router`                             | Main app data location (SQLite at `$DATA_DIR/db/data.sqlite`)                       |
| `PORT`                                               | framework default                        | Service port (`20128` in examples)                                                  |
| `HOSTNAME`                                           | framework default                        | Bind host (Docker defaults to `0.0.0.0`)                                            |
| `NODE_ENV`                                           | runtime default                          | Set `production` for deploy                                                         |
| `BASE_URL`                                           | `http://localhost:20128`                 | Server-side internal base URL used by cloud sync jobs                               |
| `CLOUD_URL`                                          | `https://9router.com`                    | Server-side cloud sync endpoint base URL                                            |
| `NEXT_PUBLIC_BASE_URL`                               | `http://localhost:3000`                  | Backward-compatible/public base URL (prefer `BASE_URL` for server runtime)          |
| `NEXT_PUBLIC_CLOUD_URL`                              | `https://9router.com`                    | Backward-compatible/public cloud URL (prefer `CLOUD_URL` for server runtime)        |
| `API_KEY_SECRET`                                     | `endpoint-proxy-api-key-secret`          | HMAC secret for generated API keys                                                  |
| `MACHINE_ID_SALT`                                    | `endpoint-proxy-salt`                    | Salt for stable machine ID hashing                                                  |
| `ENABLE_REQUEST_LOGS`                                | `false`                                  | Enables request/response logs under `logs/`                                         |
| `AUTH_COOKIE_SECURE`                                 | `false`                                  | Force `Secure` auth cookie (set `true` behind HTTPS reverse proxy)                  |
| `REQUIRE_API_KEY`                                    | `false`                                  | Enforce Bearer API key on `/v1/*` routes (recommended for internet-exposed deploys) |
| `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` | empty                                    | Optional outbound proxy for upstream provider calls                                 |
| `SEARXNG_URL`                                        | `http://localhost:8888/search`           | Endpoint for the built-in unauthenticated SearXNG web-search provider               |

Notes:

- Lowercase proxy variables are also supported: `http_proxy`, `https_proxy`, `all_proxy`, `no_proxy`.
- `.env` is not baked into Docker image (`.dockerignore`); inject runtime config with `--env-file` or `-e`.
- On Windows, `APPDATA` can be used for local storage path resolution.
- `INSTANCE_NAME` appears in older docs/env templates, but is currently not used at runtime.

### Runtime Files and Storage

- Main app state: `${DATA_DIR}/db/data.sqlite` (SQLite — providers, combos, aliases, keys, settings, usage history)
- Auto backups: `${DATA_DIR}/db/backups/`
- Optional request/translator logs: `<repo>/logs/...` when `ENABLE_REQUEST_LOGS=true`
- Both `${DATA_DIR}` and `~/.9router` resolve to the same location in a Docker container — the symlink `/root/.9router -> /app/data` is created at build time.

</details>

---

## 📊 Available Models

<details>
<summary><b>View all available models</b></summary>

**Claude Code (`cc/`)** - Pro/Max:

- `cc/claude-opus-4-7`
- `cc/claude-opus-4-6`
- `cc/claude-sonnet-4-6`
- `cc/claude-sonnet-4-5-20250929`
- `cc/claude-haiku-4-5-20251001`

**Codex (`cx/`)** - Plus/Pro:

- `cx/gpt-5.5`
- `cx/gpt-5.4`
- `cx/gpt-5.3-codex`
- `cx/gpt-5.2-codex`
- `cx/gpt-5.1-codex-max`

**GitHub Copilot (`gh/`)**:

- `gh/gpt-5.4`
- `gh/claude-opus-4.7`
- `gh/claude-sonnet-4.6`
- `gh/gemini-3.1-pro-preview`
- `gh/grok-code-fast-1`

**Cursor (`cu/`)** - Subscription:

- `cu/claude-4.6-opus-max`
- `cu/claude-4.5-sonnet-thinking`
- `cu/gpt-5.3-codex`
- `cu/kimi-k2.5`

**GLM (`glm/`)** - $0.6/1M:

- `glm/glm-5.1`
- `glm/glm-5`
- `glm/glm-4.7`

**MiniMax (`minimax/`)** - $0.2/1M:

- `minimax/MiniMax-M2.7`
- `minimax/MiniMax-M2.5`

**Kimi (`kimi/`)** - $9/mo flat:

- `kimi/kimi-k2.5`
- `kimi/kimi-k2.5-thinking`

**Kiro (`kr/`)** - Free (~50 credits/month, paid tiers above):

- `kr/claude-sonnet-4.5`
- `kr/claude-haiku-4.5`
- `kr/glm-5`
- `kr/MiniMax-M2.5`
- `kr/qwen3-coder-next`
- `kr/deepseek-3.2`

**OpenCode Free (`oc/`)** - FREE no-auth:

- Auto-fetched from `opencode.ai/zen/v1/models`

**Vertex AI (`vertex/`)** - $300 free credits:

- `vertex/gemini-3.1-pro-preview`
- `vertex/gemini-3-flash-preview`
- `vertex/gemini-2.5-flash`
- `vertex-partner/glm-5-maas`
- `vertex-partner/deepseek-v3.2-maas`

</details>

---

## 🐛 Troubleshooting

**"Language model did not provide messages"**

- Provider quota exhausted → Check dashboard quota tracker
- Solution: Use combo fallback or switch to cheaper tier

**Rate limiting**

- Subscription quota out → Fallback to GLM/MiniMax
- Add combo: `cc/claude-opus-4-7 → glm/glm-5.1 → kr/claude-sonnet-4.5`

**OAuth token expired**

- Auto-refreshed by 9Router
- If issues persist: Dashboard → Provider → Reconnect

**High costs**

- Enable RTK in Dashboard → Endpoint settings (default ON, saves 20-40% tokens)
- Check usage stats in Dashboard
- Switch primary model to GLM/MiniMax
- Use free tier (Kiro, OpenCode Free, Vertex) for non-critical tasks

**Dashboard opens on wrong port**

- Set `PORT=20128` and `NEXT_PUBLIC_BASE_URL=http://localhost:20128`

**First login not working**

- Check `INITIAL_PASSWORD` in `.env`
- If unset, fallback password is `123456`

**No request logs under `logs/`**

- Set `ENABLE_REQUEST_LOGS=true`

---

## 🛠️ Tech Stack

- **Runtime**: Node.js 20.18.1+ (22 LTS recommended)
- **Framework**: Next.js 16
- **UI**: React 19 + Tailwind CSS 4
- **Database**: SQLite (better-sqlite3 / node:sqlite / sql.js fallback)
- **Streaming**: Server-Sent Events (SSE)
- **Auth**: OAuth 2.0 (PKCE) + JWT + API Keys

---

## 📝 API Reference

### Chat Completions

```bash
POST http://localhost:20128/v1/chat/completions
Authorization: Bearer your-api-key
Content-Type: application/json

{
  "model": "cc/claude-opus-4-6",
  "messages": [
    {"role": "user", "content": "Write a function to..."}
  ],
  "stream": true
}
```

### Free web providers

In **Media Providers → Web**, choose a search or fetch provider. Use its ID as `model` with `POST /v1/search` or `POST /v1/web/fetch`. `GET /v1/models/web` lists the routes available to your 9Router key. Anonymous means no **upstream** key; 9Router authentication and model restrictions still apply.

| Provider ID | Search | Fetch | Access |
| --- | --- | --- | --- |
| `exa-mcp` | Web | Markdown | [Anonymous MCP](https://exa.ai/docs/get-started/exa-mcp), one page segment per call |
| `keenable` | Web | Markdown | [Keyless](https://docs.keenable.ai/guides/keyless-access), shared per-IP allowance |
| `firecrawl-free` | Web, news | Markdown, HTML | [Anonymous v2](https://docs.firecrawl.dev/authentication), variable daily limits |
| `jina-reader-free` | — | Markdown, text, HTML | [Anonymous](https://jina.ai/api-dashboard/rate-limit), 20 requests/minute per IP |
| `hackernews` | Stories and comments | — | [Algolia](https://hn.algolia.com/api), up to two requests per search |
| `duckduckgo`, `startpage` | Web | — | Public HTML forms; results depend on site layout and blocking policies |
| `keenable-api` | Web | Markdown | [Free key](https://docs.keenable.ai/pricing), up to 100,000 requests/month per organization |
| `sofya` | Web, news | Markdown | [2,000 credits every 30 days](https://sofya.co/pricing) for signup via a GitHub account at least one year old; not email signup |
| `firecrawl` | Web, news | Markdown, HTML | [Free key](https://docs.firecrawl.dev/billing), 1,000 credits/month shared with scraping |
| `jina-reader` | Web | Markdown, text, HTML | [Key required](https://jina.ai/reader/), one-time token grant shared with search |

Only the selected provider receives your query or public URL. Anonymous adapters never switch to a connected key. A combo can explicitly fall back to another provider. Keyed accounts may spend purchased credits after free allowances; use anonymous IDs for no-billing access. On HTTP 429 wait before retrying. HTML challenges are not solved automatically.

```bash
curl "$NINEROUTER_URL/v1/search" -H "Authorization: Bearer $NINEROUTER_API_KEY" \
  -H 'Content-Type: application/json' -d '{"model":"keenable","query":"IANA example domains","max_results":3}'
curl "$NINEROUTER_URL/v1/web/fetch" -H "Authorization: Bearer $NINEROUTER_API_KEY" \
  -H 'Content-Type: application/json' -d '{"model":"jina-reader-free","url":"https://example.com","format":"markdown"}'
```

### Sail Research and Inference.net

On either provider page, **Refresh models** reloads the connected account's catalog. **Add Model** registers a custom ID alongside discovered models. The built-in catalog remains available if discovery fails.

#### Batch processing

Choose **Media Providers → Batch** or call `GET /v1/batches/models` with a 9Router key. Submit one model per job to `POST /v1/batches`. Poll `GET /v1/batches/{id}` with the same key and read `GET /v1/batches/{id}/results` using `next_cursor` as the next `cursor`.

```json
{"model":"sail/zai-org/GLM-5.3","requests":[{"custom_id":"first","body":{"input":"Summarize this article..."}}]}
```

[Sail batches](https://docs.sailresearch.com/batch) accept Responses inputs and always run on Flex. Sail does not support cancellation. [Inference.net batches](https://inference.net/docs/api/async/batch) require a project key without Zero Data Retention. Use `messages` for Chat Completions or `prompt` for Completions. Do not mix formats in one job. The gateway uploads JSONL to `batch.inference.net` (10 MB per upload); split larger inputs across jobs. Inference.net determines final batch eligibility and supports `POST /v1/batches/{id}/cancel`.

```json
{"model":"inference-net/kimi-k3-fast","requests":[{"custom_id":"first","body":{"messages":[{"role":"user","content":"Summarize this article..."}]}}]}
```

Batch usage uses Sail Flex pricing or the minimum documented Inference.net discount (25%) when the upstream response omits the charge. Reported costs take precedence.

#### Connections and quotas

Sail reports organization-wide credit and spend for the available reporting period. Inference Pass reports allowance windows, resets and overage. For Inference.net prepaid keys, check the provider billing dashboard; the Pass API does not return a prepaid balance.

Add **Sail Research** or **Inference.net** under Providers using a project API key. Both support Chat Completions, Messages and Responses. Use the full model ID, including the model owner's namespace for Sail: `sail/zai-org/GLM-5.3` or `inference-net/deepseek-v4.1-flash-1017`. Model availability depends on your account. Connection tests use `GET /v1/models` rather than generating text.

**[Sail service tiers](https://docs.sailresearch.com/service-tiers)** are per request. Read `service_tiers` and `pricing_by_tier` on each model from `GET /v1/models` (foreground) or `GET /v1/models/async` (background). Prices are USD per token. For an individual model, use `GET /v1/models/info?id=sail/zai-org/GLM-5.3&kind=async`. The foreground list also reports `background_service_tiers` and omits Flex-only models.

| Request | Tiers | First-turn queue |
|---|---|---|
| Foreground Chat, Messages or Responses | `asap` (usual default), `balanced` | No queue for ASAP; up to 5 minutes for Balanced |
| Background Responses | `balanced`, `flex` on supported models | Up to 1 hour for Flex |

To use Balanced, set `"service_tier":"balanced"` in the request body. To queue a Flex job, submit an authenticated `POST /v1/responses` with a 9Router key. For keys with quotas, enable **Allow async jobs with quotas** first.

```json
{"model":"sail/Qwen/Qwen3.6-35B-A3B","input":"Summarize these notes...","background":true,"service_tier":"flex"}
```

Poll `GET /v1/responses/{id}` with the same 9Router key and the gateway ID returned on submission. Save the completed output when you receive it: [Sail may expire it after 10 minutes](https://docs.sailresearch.com/api-reference/responses-api/retrieve-a-response). Sail background jobs do not support streaming, cancellation, deletion or stored continuations through this endpoint.

### Token Harbor usage costs

When a response omits the billed amount, 9Router estimates usage from the public [Token Harbor model page](https://tokenharbor.ai/models) for that exact model ID, including published cache and long-context rates. If the page is unavailable, the existing estimate is used. An explicit pricing override still takes precedence. Token Harbor exact response-cache hits are recorded as **Billed $0.00**, not as estimates.

### NanoGPT media, decisions and batches

NanoGPT has two providers with separate keys. **NanoGPT Pro** uses a subscription key whose billing mode is **Subscription only**, so a request can't spend your balance. **NanoGPT Pay-As-You-Go** bills your balance and needs a key that isn't Subscription only.

| Service | NanoGPT Pro | NanoGPT Pay-As-You-Go | 9Router endpoint |
|---|---|---|---|
| Text-to-image | Included models, daily image allowance | Balance-billed generation models | `POST /v1/images/generations` |
| System One decisions | Included decision models, weekly input allowance | Balance-billed decision models | `POST /v1/systemone` |
| Embeddings | Not included | All embedding models | `POST /v1/embeddings` |
| Text to speech | Not included | Speech models | `POST /v1/audio/speech` |
| Speech to text | Not included | Transcription models | `POST /v1/audio/transcriptions` |
| Video generation | Not included | Balance-billed generation models | `POST /v1/videos/generations` |
| Batch | Not included | Chat Completions, Responses and OpenAI embeddings | `POST /v1/batches` |

Each service lists its own catalog, for example `GET /v1/models/image` or `GET /v1/models/systemone`. Use the full model ID: `nanogpt/hidream` or `nanogpt-payg/flux-pro`. Pro lists only included models. Before each request, the gateway checks the model against that list and the key's billing mode and remaining allowance. Nothing is sent if a check fails.

Video submissions return a job ID. Poll `GET /v1/videos/{id}` with the same 9Router key to retrieve the result and settle usage. Batch submissions and results also require the same key. Keys with quotas must opt in to async jobs.

For NanoGPT Batch, include `max_completion_tokens` (or `max_tokens`) on chat rows and `max_output_tokens` on Responses rows. Embedding rows need no output limit.

If NanoGPT transcription is still pending after two minutes, 9Router returns HTTP 202 and a `run_id`. Poll `GET /v1/audio/transcriptions/{run_id}` with the same 9Router key. Resubmitting the audio starts a separate paid job.

Usage uses the provider's reported USD charge where available, or a listed-price estimate when possible. The Pro quota view shows the weekly input allowance and daily images.

### Custom System One endpoints

Under **Media Providers → System One**, add a custom provider, choose a unique prefix and enter its API root (for example `https://host.example/v1`) or full `/systemone` endpoint. Add a Bearer key and your provider's decision model ID. The optional key test checks `/models`; if the provider does not list models, save the key and test the model itself. For [Inference.net System One](https://inference.net/docs/api/system-one), use the built-in provider and add a decision ID available to your account. Regular chat model IDs cannot answer decision requests.

For a provider using prefix `scorer` and a registered model `rank`, send this to `POST /v1/systemone`:

```json
{"model":"scorer/rank","state":"I was charged twice.","questions":{"billing":{"type":"noul","instructions":"Is this a billing request?"}}}
```

Decision models are listed under `GET /v1/models/systemone`, not the chat catalog. Smart routing requires a model that accepts `choice` questions; selecting one sends prompt context to that provider.

### Reranking and document parsing

`POST /v1/rerank` accepts `{ "model", "query", "documents", "top_n" }`, with `top_n` optional. Find models in **Media Providers → Rerank** or `GET /v1/models/rerank`:

| Provider | Example model | Documents |
| --- | --- | --- |
| [Cohere](https://docs.cohere.com/v2/reference/rerank) | `cohere/rerank-v5.0-pro` | Strings or `{ "text": "..." }`; optional `max_tokens_per_doc` and `relevant_spans` |
| [OpenRouter](https://openrouter.ai/docs/api/api-reference/rerank/submit-a-rerank-request) | `openrouter/cohere/rerank-v3.5` | Strings or `{ "text": "...", "image": "..." }` as supported by the model |
| [NVIDIA](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3_5-rerank-8b-infer) | `nvidia/nemotron-3.5-rerank-8b` | Text and/or PNG or JPEG data URLs; optional `truncate: "NONE"` or `"END"` |

Results retain the zero-based index of each original document. NVIDIA returns raw logits in `relevance_score` and marks them with `score_type: "logit"`. Scores are not comparable across providers. Reranking is not streamed.

`POST /v1/parse` accepts a JSON `model` and `document` (for example `{"type":"document_url","document_url":"https://example.com/report.pdf"}`), or a multipart `model` and `file`. Use `image_url` as both the type and field name for images. Find models in **Media Providers → Document Parse** or `GET /v1/models/parse`.

| Provider | Example model | Input |
| --- | --- | --- |
| [Cohere Parse](https://docs.cohere.com/reference/parse) | `cohere/parse-v5.1` | Images only; URL, data URL, or upload. Supports `output_format: "blocks"`. |
| [Mistral OCR](https://docs.mistral.ai/api/endpoint/ocr) | `mistral/mistral-ocr-latest` | Images, PDFs and supported office documents. Supports zero-based `pages` selection and `output_format: "blocks"`. |
| [Firecrawl Parse](https://docs.firecrawl.dev/api-reference/endpoint/parse) | `firecrawl/parse` | PDF, HTML and supported office documents; multipart upload or public document URL. Markdown only. |

```sh
curl http://localhost:20127/v1/parse \
  -H "Authorization: Bearer $ROUTER_KEY" \
  -F model=mistral/mistral-ocr-latest -F file=@report.pdf
```

Parsing is synchronous and returns `pages` with zero-based source indices and plain Markdown or provider-specific blocks. If Firecrawl only returns whole-document Markdown, the response has `markdown` instead of invented page boundaries. Files and URLs are sent to the selected provider; 9Router does not download document URLs itself.

For [Open WebUI External Extraction](https://docs.openwebui.com/features/knowledge/external-extraction), set **Settings → Documents → Content Extraction Engine** to **External**:

- **Document Loader URL:** `http://<9router-host>:20127/v1/parse` (use an address reachable from the Open WebUI server; do not add `/process`).
- **API Key:** a 9Router API key with access to the selected parse model.
- **Headers:** `{"X-9Router-Model":"mistral/mistral-ocr-latest"}`. Use Mistral for PDFs and images, Cohere for images only, or Firecrawl for supported document uploads.

Open WebUI sends raw bytes to `PUT /v1/parse/process`; 9Router returns one `page_content` entry per non-blank parsed page, or one entry for whole-document Markdown.

### Parallel Decisions Fast via System One

Select **Media Providers → System One → Parallel → Decisions Fast** or use `parallel/decisions-fast` directly. This built-in model uses the anonymous `web_decisions` MCP tool. No Parallel key or model configuration is required. **Only send public information:** Parallel uses the state and questions for web research. This also applies if you explicitly choose this model for smart routing, which shares prompt context.

```bash
curl "$NINEROUTER_URL/v1/systemone" \
  -H "Authorization: Bearer $NINEROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"parallel/decisions-fast","state":{"website":"example.com"},"questions":{
    "reserved":{"type":"noul","instructions":"Is this domain reserved for documentation?"},
    "owner":{"type":"choice","instructions":"Who maintains the domain?","criteria":{"iana":"IANA","other":"Another organization"}},
    "fit":{"type":"score","instructions":"Rate suitability for documentation.","criteria":["Unsuitable","Intended for examples"]}
  }}'
```

Send 1–100 [named questions](https://docs.parallel.ai/decisions/question-types) together. Read `answers` by name: `noul` is a probability, `choice` selects one of 2–255 options, and `score` is a fractional zero-based index over 2–10 levels. A `refusal` is not a negative answer. Citations apply to the whole request. Optional `advanced_settings` supports `location`, `after_date` and `include_excerpts`. Anonymous limits apply; there is no paid fallback.

### Free web search and fetch with Parallel

Choose **Media Providers → Web → Parallel** under either Web Search or Web Fetch. No Parallel account, API key, or MCP client is needed. The optional **Proxy Pool** setting applies to both tools. Use your **9Router** key if your server requires one; it is not sent to Parallel.

```bash
curl http://localhost:20128/v1/search \
  -H "Authorization: Bearer $NINEROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"parallel","query":"IANA example domains","max_results":3}'

curl http://localhost:20128/v1/web/fetch \
  -H "Authorization: Bearer $NINEROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"parallel","url":"https://example.com","format":"markdown","max_characters":5000}'
```

`GET /v1/models/web` lists `parallel/search` and `parallel/fetch`. Both use [Parallel's anonymous MCP tools](https://parallel.ai/mcp), not the billed REST APIs. Queries and public URLs go to Parallel. Search returns ranked `results` with excerpt snippets (default 5, up to 10 from one response); fetch returns Markdown in `content.text`. Anonymous access has variable limits. If you receive HTTP 429, wait before retrying. The adapter never retries through another proxy or switches to a paid API. A combo you configure can still fall back to its other providers.

### Parallel search modes, images and verticals

Use **Media Providers → Web Search** or send the JSON below to `POST /v1/search`. `parallel` stays anonymous. To use [other search modes](https://docs.parallel.ai/search/modes), add a **Parallel API** connection with your Parallel key and allow `parallel-api` on the calling 9Router key. These are separate providers: selecting a paid mode on the free provider returns HTTP 400, never an automatic upgrade. Authenticated calls can incur charges. The dashboard checks the key by listing tools, without running a search.

| `search_type` | `parallel` | `parallel-api` |
|---|---|---|
| `web` (default) | `fast` | `turbo`, `fast`, `basic`, `advanced` |
| `images` | `fast` | `fast`, `advanced` |
| `verticals` | Discover available sources | Discover sources for your account |
| `vertical` | Use a returned ID and schema | Use a returned ID and schema |

Web and image searches default to `fast` on both providers. For web, `turbo` prioritizes latency, `basic` gives longer snippets, and `advanced` favors depth. `GET /v1/models/info?id=parallel-api/search` lists available modes. The `usage.search_cost_usd` field shows the account charge when reported; `cost_source: "estimate"` marks a list-price estimate. Decisions remain fast-only.

```json
{"model":"parallel-api","query":"London museum architecture","mode":"basic"}
```

For images, `results[].url` is the source page and `results[].metadata` contains `image_url`, `width` and `height`. Dimensions can be null. The gateway returns links rather than downloading images.

```json
{"model":"parallel","search_type":"images","query":"Mount Fuji spring flowers","max_results":3}
```

For structured data, first discover [Parallel verticals](https://docs.parallel.ai/integrations/mcp/quickstart) with an objective. Inspect `verticals[].id`, `input_schema` and `price_per_call_usd`, or click **Use vertical** in the dashboard. Only the best matches include an input schema. If it's null, try a more specific query. Availability and supported arguments depend on the source and account.

```json
{"model":"parallel","search_type":"verticals","query":"Find museums in London and their opening hours"}
```

Then send the chosen ID with its `arguments` instead of a top-level query. Put source-specific controls such as `mode` inside `arguments`. The response preserves `citations` and returns the source's `content` as structured JSON when available, otherwise as text. For `places.search`, read `content.results`.

```json
{"model":"parallel","search_type":"vertical","vertical_id":"places.search","arguments":{"query":"museums","location":{"near":"London","country_code":"GB"},"mode":"fast"}}
```

### List Models

```bash
GET http://localhost:20128/v1/models
Authorization: Bearer your-api-key

→ Returns all models + combos in OpenAI format
```

## 📧 Support

- **Website**: [9router.com](https://9router.com)
- **GitHub**: [github.com/decolua/9router](https://github.com/decolua/9router)
- **Issues**: [github.com/decolua/9router/issues](https://github.com/decolua/9router/issues)

---

## 👥 Contributors

Thanks to all contributors who helped make 9Router better!

[![Contributors](https://contrib.rocks/image?repo=decolua/9router&max=150&columns=15&anon=1&v=20260309)](https://github.com/decolua/9router/graphs/contributors)

---

## 📊 Star Chart

[![Star Chart](https://starchart.cc/decolua/9router.svg?variant=adaptive)](https://starchart.cc/decolua/9router)

## 🔀 Forks

**[OmniRoute](https://github.com/diegosouzapw/OmniRoute)** — A full-featured TypeScript fork of 9Router. Adds 36+ providers, 4-tier auto-fallback, multi-modal APIs (images, embeddings, audio, TTS), circuit breaker, semantic cache, LLM evaluations, and a polished dashboard. 368+ unit tests. Available via npm and Docker.

---

## 🙏 Acknowledgments

Built on the shoulders of giants:

- **[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)** — original Go implementation that inspired this JavaScript port.
- **[RTK](https://github.com/rtk-ai/rtk)** ![Stars](https://img.shields.io/github/stars/rtk-ai/rtk?style=flat&color=yellow) — Rust token-saver. 9Router ports its compression pipeline to JS → **−20-40% input tokens** on every request.
- **[Caveman](https://github.com/JuliusBrussee/caveman)** ![Stars](https://img.shields.io/github/stars/JuliusBrussee/caveman?style=flat&color=yellow) by **[@JuliusBrussee](https://github.com/JuliusBrussee)** — viral _"why use many token when few token do trick"_. 9Router adapts its prompt → **−65% output tokens**.
- **[Ponytail](https://github.com/DietrichGebert/ponytail)** ![Stars](https://img.shields.io/github/stars/DietrichGebert/ponytail?style=flat&color=yellow) by **[@DietrichGebert](https://github.com/DietrichGebert)** — _"lazy senior dev"_ skill. 9Router injects its YAGNI-first ladder → **fewer tokens, less code, shorter diffs**.

Huge thanks to these authors — without their work, 9Router's token-saving features wouldn't exist. ⭐ them on GitHub!

---

## 📄 License

MIT License - see [LICENSE](LICENSE) for details.

---

<div align="center">
  <sub>Built with ❤️ for developers who code 24/7</sub>
</div>
