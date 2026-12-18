import { defineTool } from "eve/tools";
import { z } from "zod";
import { verifyCitations } from "../../shared/rag.mjs";
import { scopedEvidence } from "../lib/scope.js";

export default defineTool({
  description: "Verify Atlas citation references such as [atlas:1] and source IDs against the fixed evidence scope. Ordinary source brackets such as [7] are literal text. Identifier validation does not prove factual support.",
  inputSchema: z.object({ requestId: z.string().uuid(), content: z.string().min(1).max(12000), citationIds: z.array(z.string()).min(1).max(6) }),
  async execute({ requestId, content, citationIds }) {
    const scope = await scopedEvidence(requestId, "verify_citations");
    const unknown = citationIds.filter(id => !scope.evidence.some((item: { id: string }) => item.id === id));
    return { ...verifyCitations(content, scope.evidence), unknownIds: unknown, identifiersValid: unknown.length === 0 };
  },
});
