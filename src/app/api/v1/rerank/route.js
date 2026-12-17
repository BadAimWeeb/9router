import { documentServiceHandler, documentServiceOptions } from "@/sse/handlers/documentServices.js";

export const OPTIONS = () => documentServiceOptions();
export const POST = documentServiceHandler("rerank");
