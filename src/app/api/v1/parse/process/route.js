import { documentServiceHandler, documentServiceOptions } from "@/sse/handlers/documentServices.js";

export const OPTIONS = () => documentServiceOptions("PUT");
export const PUT = documentServiceHandler("parse", { externalExtraction: true });
