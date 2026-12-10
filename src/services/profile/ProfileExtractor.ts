import { env } from "../../config/env.ts";
import { getProfileCache, saveProfileCache } from "../../db/database.ts";
import type { ChatMessage, LLMProvider } from "../llm/LLMProvider.ts";
import { sha256 } from "../../utils/hash.ts";
import { cleanText, truncate, uniq } from "../../utils/text.ts";

export interface CandidateProfile {
  /** Candidate-agnostic target roles extracted from the resume. */
  targetPositions: string[];
  /** Seniority inferred only when supported by the resume. */
  seniority: string;
  /** Technical stack, tools, frameworks, languages and skills. */
  stackSkills: string[];
  /** Natural languages and proficiency details, when present. */
  languages: string[];
  /** Preferred cities, countries, regions, remote preferences. */
  preferredLocations: string[];
  /** Concise professional summary. */
  professionalSummary: string;
  /** Additional search terms generated from the resume. */
  searchKeywords: string[];
  name?: string;
}

export const emptyCandidateProfile: CandidateProfile = {
  targetPositions: [],
  seniority: "",
  stackSkills: [],
  languages: [],
  preferredLocations: [],
  professionalSummary: "",
  searchKeywords: [],
};

export const candidateProfileSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    targetPositions: { type: "array", items: { type: "string" } },
    seniority: { type: "string" },
    stackSkills: { type: "array", items: { type: "string" } },
    languages: { type: "array", items: { type: "string" } },
    preferredLocations: { type: "array", items: { type: "string" } },
    professionalSummary: { type: "string" },
    searchKeywords: { type: "array", items: { type: "string" } },
  },
  required: [
    "targetPositions",
    "seniority",
    "stackSkills",
    "languages",
    "preferredLocations",
    "professionalSummary",
  ],
  additionalProperties: false,
} as const;

export type ProfileUpdateHandler = (
  profile: CandidateProfile,
  cvMarkdown: string,
) => void | Promise<void>;

export class ProfileExtractor {
  #profile: CandidateProfile = { ...emptyCandidateProfile };
  #cvMarkdown = "";
  #suppressWatcherReloadUntil = 0;

  constructor(
    private readonly llm: LLMProvider | null,
    private readonly cvPath = env.CV_MD_PATH,
    private readonly onUpdate?: ProfileUpdateHandler,
  ) {}

  get profile(): CandidateProfile {
    return this.#profile;
  }

  get cvMarkdown(): string {
    return this.#cvMarkdown;
  }

  suppressWatcherReloads(durationMs = 5000): void {
    this.#suppressWatcherReloadUntil = Date.now() + durationMs;
  }

  isWatcherReloadSuppressed(): boolean {
    return Date.now() < this.#suppressWatcherReloadUntil;
  }

  async readCvMarkdown(): Promise<string> {
    try {
      return await Deno.readTextFile(this.cvPath);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return "";
      throw error;
    }
  }

  async reload(options?: { force?: boolean }): Promise<CandidateProfile> {
    const cvMarkdown = await this.readCvMarkdown();
    this.#cvMarkdown = cvMarkdown;

    if (!cvMarkdown.trim()) {
      this.#profile = { ...emptyCandidateProfile };
      await this.onUpdate?.(this.#profile, cvMarkdown);
      return this.#profile;
    }

    const cvHash = await sha256(cvMarkdown);
    if (!options?.force) {
      const cached = getProfileCache();
      if (cached?.cv_hash === cvHash) {
        try {
          this.#profile = sanitizeCandidateProfile(
            JSON.parse(cached.profile_json),
          );
          return this.#profile;
        } catch {
          // Re-extract corrupt cache.
        }
      }
    }

    let profile: CandidateProfile;
    let source = "llm";
    if (this.llm) {
      try {
        profile = await extractProfileWithLLM(this.llm, cvMarkdown);
      } catch (error) {
        source = "heuristic";
        console.warn(
          `Profile LLM extraction failed; using heuristic profile: ${
            formatError(error)
          }`,
        );
        profile = heuristicProfile(cvMarkdown);
      }
    } else {
      source = "heuristic";
      console.warn(
        "No LLM provider configured; using heuristic profile extraction.",
      );
      profile = heuristicProfile(cvMarkdown);
    }

    this.#profile = profile;
    try {
      saveProfileCache(
        cvHash,
        JSON.stringify(profile),
        source === "llm" ? env.LLM_PROVIDER : source,
      );
    } catch (error) {
      console.warn(`Could not save profile cache: ${formatError(error)}`);
    }
    await this.onUpdate?.(this.#profile, cvMarkdown);
    return this.#profile;
  }

  async getProfile(): Promise<CandidateProfile> {
    if (
      !this.#profile.professionalSummary &&
      !this.#profile.targetPositions.length
    ) await this.reload();
    return this.#profile;
  }

  getSearchKeywords(query?: string): string[] {
    return buildSearchKeywords(this.#profile, query);
  }
}

export async function extractProfileWithLLM(
  llm: LLMProvider,
  cvMarkdown: string,
): Promise<CandidateProfile> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        `You extract candidate profiles from resumes for a white-label job-search agent.
Return only facts supported by the resume. Do not invent name, employers, skills, seniority, languages, locations or preferences.
- targetPositions: suitable job titles / target roles.
- seniority: explicit or strongly inferred seniority, otherwise "".
- stackSkills: technical stack, frameworks, languages, tools, methodologies and skills.
- languages: human/natural languages and proficiency if available.
- preferredLocations: preferred city/country/region/remote locations if stated; include Brazil/abroad only if supported.
- professionalSummary: concise professional summary, not marketing fluff.
- searchKeywords: useful job-board search keywords derived from roles, stack, domain and location.
Respond in JSON matching the schema.`,
    },
    { role: "user", content: truncate(cvMarkdown, 60_000) },
  ];

  const result = await llm.generateStructuredJSON<unknown>(
    messages,
    candidateProfileSchema,
    { temperature: 0 },
  );
  const root = typeof result === "object" && result !== null
    ? result as Record<string, unknown>
    : {};
  const nested = typeof root.profile === "object" && root.profile !== null
    ? root.profile
    : root;
  return sanitizeCandidateProfile(nested);
}

export function sanitizeCandidateProfile(value: unknown): CandidateProfile {
  const root = typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
  const targetPositions = stringArray(
    root.targetPositions ?? root.target_positions ?? root.roles,
  );
  const stackSkills = stringArray(
    root.stackSkills ?? root.stack_skills ?? root.skills ?? root.stack,
  );
  const languages = stringArray(root.languages);
  const preferredLocations = stringArray(
    root.preferredLocations ?? root.preferred_locations ?? root.locations,
  );
  const professionalSummary = cleanText(
    root.professionalSummary ?? root.professional_summary ?? root.summary,
  );
  const seniority = cleanText(root.seniority ?? root.level);
  const name = cleanText(root.name);
  const suppliedKeywords = stringArray(
    root.searchKeywords ?? root.search_keywords ?? root.keywords,
  );
  const derivedKeywords = uniq([
    ...targetPositions,
    ...stackSkills.slice(0, 10),
    ...suppliedKeywords,
  ]).slice(0, 20);

  return {
    ...(name ? { name } : {}),
    targetPositions,
    seniority,
    stackSkills,
    languages,
    preferredLocations,
    professionalSummary,
    searchKeywords: derivedKeywords,
  };
}

export function buildSearchKeywords(
  profile: CandidateProfile,
  query?: string,
): string[] {
  const terms = [
    ...(query?.trim() ? [query.trim()] : []),
    ...profile.targetPositions,
    ...profile.searchKeywords,
    ...profile.stackSkills.slice(0, 8),
    ...profile.languages.slice(0, 3).map((language) =>
      language.replace(/\s*[-—].*$/, "").trim()
    ),
  ];

  // Include a few role + stack combinations useful for narrower job boards.
  const role = profile.targetPositions[0];
  for (const skill of profile.stackSkills.slice(0, 3)) {
    if (role) terms.push(`${role} ${skill}`);
  }

  return uniq(terms.map((term) => truncate(term, 120))).slice(0, 16);
}

export function heuristicProfile(cvMarkdown: string): CandidateProfile {
  const targetPositions = sectionList(cvMarkdown, [
    "target positions",
    "objetivo",
    "objetivos",
    "cargo alvo",
    "cargos",
  ]);
  const stackSkills = sectionList(cvMarkdown, [
    "stack & skills",
    "stack and skills",
    "skills",
    "stack",
    "technologies",
    "tecnologias",
    "habilidades",
  ]);
  const languages = sectionList(cvMarkdown, [
    "languages",
    "idiomas",
    "linguagens",
  ]);
  const preferredLocations = sectionList(cvMarkdown, [
    "preferred locations",
    "locations",
    "localização preferida",
    "localizacao preferida",
    "location preferences",
  ]);
  const professionalSummary = sectionText(cvMarkdown, [
    "professional summary",
    "summary",
    "resumo profissional",
    "resumo",
    "sobre",
  ]);
  const name = sectionText(cvMarkdown, ["name", "nome"]) ||
    cvMarkdown.match(/^#\s+(.+)$/m)?.[1] || "";

  const fallbackSkills = KNOWN_SKILLS.filter((skill) =>
    new RegExp(`\\b${escapeRegExp(skill)}\\b`, "i").test(cvMarkdown)
  );
  const seniorityMatch = cvMarkdown.match(
    /\b(senior|sênior|sr\.?|staff|lead|principal|pleno|junior|júnior|jr\.?)\b/i,
  );

  return sanitizeCandidateProfile({
    name,
    targetPositions: targetPositions.length
      ? targetPositions
      : inferPositions(cvMarkdown),
    seniority: seniorityMatch?.[1] ?? "",
    stackSkills: stackSkills.length ? stackSkills : fallbackSkills,
    languages: languages.length ? languages : inferLanguages(cvMarkdown),
    preferredLocations,
    professionalSummary: professionalSummary || firstParagraph(cvMarkdown),
  });
}

export function startCvWatcher(
  extractor: ProfileExtractor,
  cvPath = env.CV_MD_PATH,
  onUpdate?: ProfileUpdateHandler,
): Deno.FsWatcher {
  const directory = dirname(cvPath);
  const filename = basename(cvPath);
  const watcher = Deno.watchFs(directory);
  let timer: ReturnType<typeof setTimeout> | undefined;

  void (async () => {
    try {
      for await (const event of watcher) {
        const touchesCv = event.paths.some((path) =>
          basename(path) === filename
        );
        if (!touchesCv) continue;
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          if (extractor.isWatcherReloadSuppressed()) {
            console.info("[cv-watcher] reload suprimido após /refresh");
            return;
          }
          extractor.reload().then(async (profile) => {
            await onUpdate?.(profile, extractor.cvMarkdown);
          }).catch((error) => {
            console.warn(`CV reload failed: ${formatError(error)}`);
          });
        }, 500);
      }
    } catch (error) {
      console.warn(`CV watcher stopped: ${formatError(error)}`);
    }
  })();

  return watcher;
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return uniq(value.map((item) => cleanText(item)).filter(Boolean)).slice(
      0,
      50,
    );
  }
  if (typeof value === "string") {
    return uniq(
      value.split(/[,;\n]/).map((item) =>
        cleanText(item.replace(/^[-*]\s*/, ""))
      ),
    ).slice(0, 50);
  }
  return [];
}

function sectionList(markdown: string, headings: string[]): string[] {
  const text = sectionText(markdown, headings);
  return text
    .split(/\r?\n/)
    .map((line) =>
      cleanText(line.replace(/^[-*+]\s*/, "").replace(/^\d+\.\s*/, ""))
    )
    .filter((line) => line && !line.startsWith("#"));
}

function sectionText(markdown: string, headings: string[]): string {
  const wanted = new Set(headings.map((heading) => heading.toLowerCase()));
  const lines = markdown.split(/\r?\n/);
  let collecting = false;
  const output: string[] = [];

  for (const line of lines) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) {
      if (collecting) break;
      const title = heading[1].trim().toLowerCase();
      collecting = wanted.has(title);
      continue;
    }
    if (collecting) output.push(line);
  }

  return output.join("\n").trim();
}

function inferPositions(cvMarkdown: string): string[] {
  const known = [
    "full-stack",
    "full stack",
    "fullstack",
    "backend",
    "frontend",
    "front-end",
    "back-end",
    "software engineer",
    "software developer",
    "desenvolvedor",
    "desenvolvedora",
    "engenheiro",
    "product manager",
    "data engineer",
    "data scientist",
    "devops",
    "qa",
    "mobile",
  ].filter((term) => new RegExp(escapeRegExp(term), "i").test(cvMarkdown));
  return known.slice(0, 6).map((term) => titleCase(term));
}

function inferLanguages(cvMarkdown: string): string[] {
  const found: string[] = [];
  for (
    const language of [
      "Portuguese",
      "Português",
      "English",
      "Inglês",
      "Spanish",
      "Espanhol",
      "French",
      "Francês",
      "German",
      "Alemão",
      "Italian",
      "Italiano",
    ]
  ) {
    if (new RegExp(`\\b${escapeRegExp(language)}\\b`, "i").test(cvMarkdown)) {
      found.push(language);
    }
  }
  return uniq(found);
}

function firstParagraph(markdown: string): string {
  return markdown
    .replace(/^#.+$/m, "")
    .split(/\n\s*\n/)
    .map((part) => part.replace(/^[-*]\s*/gm, "").trim())
    .find((part) => part.length > 40)?.slice(0, 800) ?? "";
}

function titleCase(value: string): string {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dirname(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  if (index === -1) return ".";
  if (index === 0) return "/";
  return normalized.slice(0, index);
}

function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? path;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const KNOWN_SKILLS = [
  "TypeScript",
  "JavaScript",
  "Node.js",
  "Deno",
  "React",
  "Vue",
  "Angular",
  "Next.js",
  "Svelte",
  "Python",
  "Java",
  "Kotlin",
  "Go",
  "Rust",
  "PHP",
  "Ruby",
  "C#",
  "C++",
  "SQL",
  "PostgreSQL",
  "MySQL",
  "MongoDB",
  "Redis",
  "Docker",
  "Kubernetes",
  "AWS",
  "Azure",
  "GCP",
  "GraphQL",
  "REST",
  "NestJS",
  "Express",
  "Django",
  "Flask",
  "Laravel",
  "Spring",
  "Terraform",
  "CI/CD",
  "Linux",
  "Git",
  "Jest",
  "Playwright",
  "Cypress",
];
