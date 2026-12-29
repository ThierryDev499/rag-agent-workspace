# Atlas - RAG Agent Workspace

An evidence-first document workspace: ask a question, inspect the retrieval process, and open the exact source passage behind an answer.

[Open the interactive demo](https://thierrydev499.github.io/rag-agent-workspace/) · [Explore the portfolio](https://thierrydev499.github.io/Portifolio/)

Built by [Thierry de Matos Azevedo](https://github.com/ThierryDev499) with JavaScript, TypeScript, Node.js, and [Eve](https://eve.dev). The dark interface includes conversations, a document library, numbered source links, and a visible execution trace.

**Try it without an API key.** The default demo performs real local BM25 retrieval and extracts sentences from seven fictional documents. It does not call an LLM or run autonomous agents. Optional live mode is implemented separately with an Eve coordinator, researcher, and reviewer.

<details>
<summary>View the workspace with a cited response</summary>

![Atlas workspace running with fictional documents and an uploaded demonstration source](media/workspace.jpg)

</details>

## Run locally

Requires Node.js **24 or newer**.

```sh
npm ci
npm start
```

Open **http://127.0.0.1:4181**. No account, model download, provider key, or paid request is required. The server binds to loopback only.

Try these questions:

- What are the steps to release a change, and when should we roll back?
- What guardrails apply to AI-generated answers and citations?
- Compare retention periods for chat history, uploaded documents, logs, and backups.
- Who won the Mars football championship? (demonstrates insufficient evidence)

Add a `.txt` or `.md` document, select the documents to search, and ask a question about its contents. Citation links open the source excerpt, section, and line range.

New answers label application citations with a reserved format such as `[atlas:1]`, separately from ordinary references such as `[7]` inside a document. Source text stays unchanged. The demo and live citation gates check the Atlas references against the selected evidence; original document references do not count as application citations. Saved conversations using the earlier numeric labels remain readable.

## Demo and live mode

| Capability | Local server demo | Static site demo | Optional live Eve |
| --- | --- | --- | --- |
| Retrieval | Real BM25 | Same BM25 in browser | BM25 evidence gate, then scoped tools |
| Answer | Extracted source sentences | Extracted source sentences | Configured AI Gateway model |
| Agents | None; deterministic pipeline | None; deterministic pipeline | Eve coordinator + two specialists |
| History | Atomic local JSON | Browser localStorage | App history + Eve session/runtime state |
| Credentials | None | None | Explicit server configuration |
| Network model requests | None | None | Only after explicit live-mode opt-in |

The demo trace labels actual function stages: query planning, retrieval, extractive response assembly, and citation validation. Timings are measured locally; no simulated agent activity or artificial waiting is presented as model reasoning.

## Architecture

```mermaid
flowchart LR
    UI[Chat + document library] --> Adapter[Workspace client]
    Adapter --> Local[Loopback Node API]
    Adapter --> Static[Static browser adapter]
    Local --> RAG[Shared chunking + BM25]
    Static --> RAG
    RAG --> Demo[Extractive answer + citation check]
    Local --> Gate[Opt-in live gate]
    Gate --> Eve[Eve coordinator]
    Eve --> Researcher[Researcher specialist]
    Eve --> Reviewer[Reviewer specialist]
    Researcher --> Tools[Scoped search / read tools]
    Reviewer --> Tools
    Eve --> Gateway[Explicit AI Gateway model]
    Gateway --> Validate[Server citation ID gate]
```

Retrieval splits documents into 110-word chunks with 22-word overlap. Each chunk carries a stable document ID, section, and original line range. BM25 uses document frequency, term frequency, and length normalization. Up to two chunks per document are returned, with a relative score floor to reduce weak matches. No embedding model, vector database, or semantic search is claimed.

## Optional live mode

Live mode is disabled by default. Do not enable it to try the portfolio demo.

1. Copy `.env.example` to `.env.local`.
2. Set `ENABLE_LIVE_MODE=true`, your own `AI_GATEWAY_API_KEY`, and a valid `AI_GATEWAY_MODEL`.
3. Keep `EVE_SERVER_URL=http://127.0.0.1:4184` and run both services from this project directory:

```sh
# Terminal one: local Eve runtime, no default development extensions
npm run agent:dev

# Terminal two: workspace interface and API
npm start
```

Only then select Live in the interface. Live requests can incur provider charges. This project does not provision keys, reuse saved provider logins, or make paid requests during setup and tests. The explicit `createGateway({ apiKey })` configuration prevents automatic fallback to a locally saved provider credential.

The application creates a short-lived, random evidence scope from the selected documents. The researcher and reviewer use genuine Eve `defineAgent` definitions and typed `defineTool` tools. Tools accept a scope ID and known source IDs, not arbitrary filesystem paths or URLs. Built-in tools and the root-agent copy tool are disabled. A local audit limits scoped tool calls to 12; Eve session usage limits and a 90-second client timeout add bounds. Usage checks occur between model calls and are not a billing guarantee.

The adapter uses Eve's documented `Client`, `sessions.create`, `session.send`, streamed events, and structured `outputSchema` result. A missing configuration, unavailable runtime, failed turn, or invalid citation produces an explicit error. It never silently substitutes a demo response.

**Validation boundary:** the live adapter has been tested against a stub of the documented Eve client contract, and the authored agents have been typechecked and compiled with Eve. A real live model turn has not been run without a user-provided key. The model is instructed to delegate to both specialists; its actual calls, when run, are surfaced from Eve events.

## Documents and persistence

The seven Northstar documents are synthetic examples, not real customer or company policies. They cover releases, AI grounding, retention, incidents, access, onboarding, and this application's architecture.

- Uploads: plain `.txt` and `.md`, up to 50,000 characters each; maximum 30 documents including the samples.
- Questions: up to 1,500 characters. A conversation holds up to 100 questions; up to 50 conversations per workspace.
- Local server: `.data/workspace.json`, written through a serialized queue and atomic rename. Data survives server restarts. Invalid existing data causes a clear error instead of a silent reset.
- Static site: localStorage in that browser. New conversations, uploads and chat turns become visible to the client only after the complete workspace is saved successfully. A failed write leaves the client's previous documents, conversation titles and history intact, so retrying does not keep a partial operation. Documents and chat content do not leave the browser. Clearing browser data clears that workspace.
- Optional live mode: scoped passages are sent to the selected model through AI Gateway. Eve keeps its own runtime session data. Review your provider's data-processing settings before using real information.

Local data and audit files remain until the person running the application removes them. Sample retention periods describe the fictional Northstar service, not automated retention in this portfolio app.

## Static build / GitHub Pages

```sh
npm run build
```

This creates `docs/` with the frontend, shared retrieval code, synthetic documents, `.nojekyll`, and `site-config.json` set to `staticDemo: true`. Publish that directory through GitHub Pages. All module URLs are relative to the project path. The static build cannot call a live model; it is explicitly a browser-only demonstration.

Only authored public assets and synthetic sample documents enter the build. `.env` files, `.data`, Eve output, and server code are not copied. Rebuild after changing the frontend or shared retrieval code.

## API

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Demo/live configuration flags; no credentials |
| GET / POST | `/api/documents` | Document metadata / bounded text ingestion |
| GET | `/api/documents/:id` | Full source document |
| GET / POST | `/api/sessions` | Conversation summaries / new conversation |
| GET | `/api/sessions/:id` | Persisted conversation |
| POST | `/api/search` | Ranked source passages |
| POST | `/api/chat` | Demo or explicitly configured live response |

Chat input: `{ "sessionId": "...", "message": "...", "mode": "demo", "documentIds": ["..."] }`. Omit `documentIds` to search all workspace documents. Empty or unknown document selections are rejected.

## Verification

```sh
npm run check
npm run agent:build -- --skip-sandbox-prewarm
```

The local checks cover source line alignment, retrieval ranking, unrelated-question refusal, ingestion limits, source references versus Atlas citations, invalid citations, API validation, loopback Host and cross-site protections, durable/concurrent persistence, corrupted-data handling, static browser persistence, failed browser writes with safe retry, and live success/failure through a stub. Browser regressions inject storage failures for conversation creation, document upload and chat, including an existing conversation; they check unchanged saved data and in-memory state, then successful retry and reload. CI uses pinned checkout/setup-node actions and runs with read-only repository permissions. No test calls a paid model.

## Limits and deployment boundaries

This is a single-user portfolio application, not an authenticated hosted service. Do not expose the local live API publicly without authentication, authorization, tenant isolation, request quotas, abuse controls, and provider spend limits.

Lexical search can miss synonyms. Sentence extraction can be incomplete or miss important context. The demo's citations identify retrieved passages; the live citation gate verifies IDs and reference mapping, not whether every generated claim is entailed by its source. A model-driven reviewer can also make mistakes. Review consequential answers against the original documents.

Documents are untrusted data. The UI renders them as text; tools never execute document instructions. No arbitrary shell, filesystem, web browsing, or external write tools are provided. The local API rejects non-loopback Host headers, cross-site API requests, and cross-origin writes. These controls do not replace authentication for deployment.

## Project layout

```text
agent/           Eve coordinator, scoped tools, researcher and reviewer
lib/             Durable store and optional Eve client adapter
shared/          Browser/Node retrieval engine and synthetic documents
public/          English interface and server/browser client adapter
server.mjs       Loopback HTTP API and static asset server
scripts/         Reproducible static build
tests/           Retrieval, API, storage, static adapter and live stub checks
docs/            Generated GitHub Pages demonstration
```

MIT licensed. Third-party dependencies retain their own licenses.
