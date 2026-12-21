/**
 * Adds the three resume projects (Clip-Forge, Multi-Agent, RAG) and the LLMOps
 * About text to the portfolio database. Existing projects are kept and moved
 * after them. Safe to run again: projects are matched by slug.
 *
 *   npx tsx scripts/add-llmops-projects.ts            # show what would change
 *   npx tsx scripts/add-llmops-projects.ts --apply    # write it
 *
 * It writes to whatever DATABASE_URL points at. The live site needs the
 * production DATABASE_URL, and public/snapshots/ must be deployed first.
 */
import { config } from "dotenv";
import { resolve } from "path";
import { PrismaClient } from "@prisma/client";

config({ path: resolve(process.cwd(), ".env") });

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");

const ABOUT =
  "I build LLM systems and the operations around them. That means agents and RAG pipelines, and also the parts that keep them honest in production: evaluation sets, tracing, cost tracking, provider fallback, approval gates and safe re-indexing.\n\nI spent six months as a Cloud and Platform Engineering intern at GolfAI, moving a live site from Azure to Google Cloud Run and cutting projected cloud cost by about half. I also contribute to AI infrastructure projects, with merged pull requests at FalkorDB and Cognee.";

const PROJECTS = [
  {
    slug: "clip-forge",
    title: "Clip-Forge",
    description:
      "AI tool that turns long videos into short vertical clips. It picks the strongest moments, reframes them to 9:16 with face tracking, adds word-synced captions, and lets you edit by typing plain English.",
    techStack: "Python, LLM Evaluation, NVIDIA NIM, Gemini, faster-whisper, OpenCV, FFmpeg, Next.js",
    image: "/snapshots/clip-forge-discovery.webp",
    link: null as string | null, // add https://github.com/ParthBhardwaj7/Clip-Forge once the repo is public
    problem:
      "Finding the good minutes in a two-hour video is slow manual work, and a model that picks clips is hard to trust without a way to measure it.",
    solution:
      "A pipeline that combines transcript, voice energy, audio events and scene changes to rank moments, scored on a 24-video benchmark split by channel. On the 8 held-out videos, clip edges that cut into a word went from 4.9% to 0%. The plain-English editor understood 80% of 35 unseen requests, against 14% for fixed rules.",
    architecture:
      "Next.js UI → Node API with SQLite → Python workers for speech-to-text, moment ranking, reframing and captions → FFmpeg render with quality checks. LLM calls go through one client with six providers, retries, rate limits and automatic fallback.",
    images: [] as { url: string; caption: string }[],
  },
  {
    slug: "multi-agent-orchestration",
    title: "Multi-Agent Orchestration System",
    description:
      "LangGraph backend that routes each request to a search, database or general agent, pauses risky actions for human approval, and records every step.",
    techStack: "LangGraph, FastAPI, OpenTelemetry, Prometheus, PostgreSQL, Redis, Docker, Python",
    image: "/snapshots/multi-agent-playground.webp",
    link: "https://github.com/ParthBhardwaj7/Multi-Agent-System-",
    problem:
      "An agent that can touch a database needs limits the model cannot talk its way around, and a record of what it did when something goes wrong.",
    solution:
      "The model proposes and code decides. A deterministic policy checks the router's confidence and the user's role. Destructive requests stop at an approval gate signed with HMAC that expires after 15 minutes. The database agent never writes raw SQL: it fills a query plan that is checked against an allow-list and run on a read-only role.",
    architecture:
      "FastAPI (auth, rate limits) → LangGraph: router → policy → approval gate → specialist → synthesizer → SSE stream. State is checkpointed in PostgreSQL. Redis handles locks and limits. Prometheus and OpenTelemetry cover latency, tokens and cost.",
    images: [
      {
        url: "/snapshots/multi-agent-security.webp",
        caption: "Security lab: query compiler and access checks",
      },
    ],
  },
  {
    slug: "rag-document-intelligence",
    title: "RAG Document Intelligence Platform",
    description:
      "Upload PDFs, ask questions, and get answers that cite the page they came from. Each user's documents stay separate.",
    techStack: "RAG, FastAPI, ChromaDB, PostgreSQL, Redis Streams, Langfuse, Prometheus, Python",
    image: "/snapshots/rag-retrieval.webp",
    link: "https://github.com/ParthBhardwaj7/RAG-Intelligence-",
    problem:
      "A RAG answer is only as good as the passage it retrieved, and most demos never measure that step.",
    solution:
      "Vector and BM25 keyword results are merged with reciprocal rank fusion and can be reranked. On 90 questions with a known source page, cross-encoder reranking put the right page first 96.7% of the time, up from 88.9% without it. The benchmark uses one 10-page report and runs locally with a single command.",
    architecture:
      "FastAPI → Redis Streams → ingestion worker (parse, OCR fallback, chunk, embed) → ChromaDB with one collection per user, and PostgreSQL. Re-indexing builds a new version next to the live one, then switches. Prometheus metrics and Langfuse traces cover each query.",
    images: [
      { url: "/snapshots/rag-ask.webp", caption: "Answer with its source page" },
      { url: "/snapshots/rag-documents.webp", caption: "Documents after ingestion" },
    ],
  },
];

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "postgresql://unset").host;
  console.log(`Database: ${host} | ${APPLY ? "APPLYING" : "dry run, nothing written"}`);

  const slugs = PROJECTS.map((p) => p.slug);
  const others = (await prisma.portfolio.findMany({ orderBy: { sortOrder: "asc" } })).filter(
    (p) => !p.slug || !slugs.includes(p.slug)
  );
  PROJECTS.forEach((p, i) => console.log(`  ${i + 1}. ${p.title}`));
  others.forEach((p, i) => console.log(`  ${PROJECTS.length + i + 1}. ${p.title} (existing, kept)`));
  if (!APPLY) return;

  await prisma.$transaction(async (tx) => {
    for (const [i, { images, slug, ...data }] of Array.from(PROJECTS.entries())) {
      const fields = { ...data, sortOrder: i, featured: true };
      const row = await tx.portfolio.upsert({
        where: { slug },
        update: fields,
        create: { slug, ...fields },
      });
      await tx.portfolioImage.deleteMany({ where: { portfolioId: row.id } });
      await tx.portfolioImage.createMany({
        data: images.map((img, n) => ({ ...img, portfolioId: row.id, sortOrder: n })),
      });
    }
    for (const [i, p] of Array.from(others.entries())) {
      await tx.portfolio.update({
        where: { id: p.id },
        data: { sortOrder: PROJECTS.length + i, featured: false },
      });
    }
    const about = await tx.about.findFirst();
    if (about) {
      console.log(`Previous About text:\n${about.content}\n`);
      await tx.about.update({ where: { id: about.id }, data: { content: ABOUT } });
    } else {
      await tx.about.create({ data: { content: ABOUT } });
    }
  });
  console.log("Done.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
