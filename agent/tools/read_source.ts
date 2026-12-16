import { defineTool } from "eve/tools";
import { z } from "zod";
import { scopedEvidence } from "../lib/scope.js";

export default defineTool({
  description: "Read one exact passage from this request's allowlisted source IDs. Arbitrary paths and network addresses are not accepted.",
  inputSchema: z.object({ requestId: z.string().uuid(), sourceId: z.string().min(1).max(160) }),
  async execute({ requestId, sourceId }) {
    const scope = await scopedEvidence(requestId, "read_source");
    const source = scope.evidence.find((item: { id: string }) => item.id === sourceId);
    if (!source) throw new Error("Source ID is outside this request's evidence scope.");
    return source;
  },
});
