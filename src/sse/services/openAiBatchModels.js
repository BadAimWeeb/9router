// OpenAI's /models API doesn't expose Batch eligibility. Keep this list to
// IDs documented as Batch-capable in https://developers.openai.com/api/docs/models.
export const openAiBatchModels = [
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", name: "GPT-6 Luna" },
  { id: "gpt-5.4", name: "GPT-5.4" },
  { id: "gpt-5.2", name: "GPT-5.2" },
  { id: "gpt-4.1", name: "GPT-4.1" },
  { id: "gpt-4o-mini", name: "GPT-4o Mini" },
  { id: "text-embedding-3-large", name: "Text Embedding 3 Large", endpoints: ["/v1/embeddings"] },
  { id: "text-embedding-3-small", name: "Text Embedding 3 Small", endpoints: ["/v1/embeddings"] },
  { id: "omni-moderation-latest", name: "Omni Moderation", endpoints: ["/v1/moderations"] },
  // The gateway does not support multipart image edits inside JSONL rows.
  { id: "gpt-image-2.5-flare", name: "GPT Image 2.5 Flare", endpoints: ["/v1/images/generations"] },
  { id: "gpt-image-2.5-sunburst", name: "GPT Image 2.5 Sunburst", endpoints: ["/v1/images/generations"] },
];
