import { callParallelTool, parallelToolRequest } from "./parallelMcp.js";
import { createErrorResult } from "../utils/error.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const description = value => typeof value === "string" && value.trim().length > 0;
const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;

export function validateParallelQuestions({ questions, fields, mode, advanced_settings: settings }) {
  if (fields !== undefined) return "Parallel Decisions accepts questions, not fields";
  if (mode !== undefined && mode !== "fast") return "Parallel MCP supports only fast mode";
  if (!record(questions)) return "Missing required field: questions";
  const names = Object.keys(questions);
  if (!names.length || names.length > 100) return "Provide 1 to 100 questions";
  for (const name of names) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) return "Question names must use letters, digits, underscores or hyphens";
    const question = questions[name];
    if (!record(question) || !description(question.instructions)) return "Each question requires non-empty instructions";
    const { type, criteria } = question;
    if (type === "noul") {
      if (criteria != null && (!record(criteria) || Object.keys(criteria).length !== 2 ||
          !description(criteria.true) || !description(criteria.false))) return "noul criteria must describe both true and false";
    } else if (type === "choice") {
      const keys = record(criteria) ? Object.keys(criteria) : [];
      if (keys.length < 2 || keys.length > 255 || !keys.every(k => description(k) && description(criteria[k]))) {
        return "choice requires 2 to 255 named options with descriptions";
      }
    } else if (type === "score") {
      if (!Array.isArray(criteria) || criteria.length < 2 || criteria.length > 10 || !criteria.every(description)) {
        return "score requires 2 to 10 ordered descriptions";
      }
    } else return "Question type must be noul, choice or score";
  }
  if (settings != null) {
    if (!record(settings) || Object.keys(settings).some(key => !["location", "after_date", "include_excerpts"].includes(key))) {
      return "Unsupported Parallel advanced_settings";
    }
    if (settings.location != null && (typeof settings.location !== "string" || !/^[a-z]{2}$/i.test(settings.location))) return "Invalid location";
    if (settings.after_date != null && (typeof settings.after_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(settings.after_date) ||
        !Number.isFinite(Date.parse(settings.after_date)) || new Date(settings.after_date).toISOString().slice(0, 10) !== settings.after_date)) return "Invalid after_date";
    if (settings.include_excerpts !== undefined && typeof settings.include_excerpts !== "boolean") return "include_excerpts must be boolean";
  }
  return null;
}

function validAnswer(answer, question) {
  if (!record(answer)) return false;
  if (answer.type === "refusal") return true;
  if (answer.type !== question.type) return false;
  if (answer.type === "noul") return probability(answer.noul);
  const { criteria } = question;
  if (!record(answer.probabilities) || !Object.keys(criteria).every(key => probability(answer.probabilities[key]))) return false;
  if (answer.type === "choice") return typeof answer.choice === "string" && Object.hasOwn(criteria, answer.choice);
  return Number.isFinite(answer.score) && answer.score >= 0 && answer.score <= criteria.length - 1 && record(answer.legend);
}

export async function parallelDecisions(body, options) {
  // Model IDs are local names, not MCP parameters. Do not forward router credentials or client options.
  const { state, questions, advanced_settings } = body;
  const request = parallelToolRequest("web_decisions", { state, questions, advanced_settings });
  const result = await callParallelTool(request, options, data => record(data?.answers));
  if (!result.success) {
    return createErrorResult(result.status, result.error, undefined, result.retryAfter ? { "Retry-After": result.retryAfter } : null);
  }
  const { answers } = result.data;
  if (!Object.keys(questions).every(key => Object.hasOwn(answers, key) && validAnswer(answers[key], questions[key]))) {
    return createErrorResult(502, "Invalid Parallel decision answers");
  }
  return result;
}
