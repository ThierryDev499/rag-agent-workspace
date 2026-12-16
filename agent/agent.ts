import { defineAgent } from "eve";
import { liveModel } from "./model.js";

export default defineAgent({
  model: liveModel,
  defaultTools: false,
  tool: false,
  limits: {
    sessionTimeoutMs: 600_000,
    sessionUsage: ({ window }) => window.inputTokens - window.cacheReadTokens >= 30_000 || window.outputTokens >= 4000 || (window.costUsd ?? 0) >= 0.10,
  },
});
