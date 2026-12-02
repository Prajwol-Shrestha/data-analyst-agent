import OpenAI from "openai";

export const MODEL = "openai/gpt-oss-120b";

let client: OpenAI | undefined;

// Created on first use: the client throws without a key, and code that only imports this file
// (builds, tool scripts) shouldn't need one.
export function groq() {
  return (client ??= new OpenAI({
    // Groq speaks the OpenAI API, so the official client works with a different base URL.
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1",
    // A 429 should reach the user as "busy", not as a silent wait while the client retries.
    maxRetries: 0,
    timeout: 30_000,
  }));
}