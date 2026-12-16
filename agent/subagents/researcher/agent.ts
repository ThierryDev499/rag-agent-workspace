import { defineAgent } from "eve";
import { liveModel } from "../../model.js";
export default defineAgent({ description: "Select relevant evidence from the request scope. Search and read approved passages; return source IDs and exact supporting excerpts.", model: liveModel, defaultTools: false });
