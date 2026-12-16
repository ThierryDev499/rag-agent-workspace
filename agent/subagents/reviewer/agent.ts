import { defineAgent } from "eve";
import { liveModel } from "../../model.js";
export default defineAgent({ description: "Review an answer against scoped evidence. Check identifiers and numbered citations, flag unsupported claims, and suggest a grounded revision.", model: liveModel, defaultTools: false });
