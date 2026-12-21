// Deterministic label-manifest compilation (issue #220, D-0019).
//
// Pure, no DB, no DOM — the route layer resolves assets into the input shape
// below, so compilation is unit-testable against plain rows (the
// continuity.ts / score_suggestion.ts lineage). Same inputs always produce
// byte-identical manifests.
//
// Label taxonomy (locked by D-0008, detailed by D-0019):
// - The seven content roles carry role labels with independent per-role
//   counters: subject → <Subject n>, character → <Character n>, item → <Item n>,
//   outfit → <Outfit n>, location → <Location n>, style → <Style n>, motion →
//   <Motion n>.
// - The three source roles (reference, video, audio) carry no role label; their
//   taxonomy expression is the media-kind slot.
// - Media slots are numbered independently per kind, in the presentation order
//   of the job inputs (images → videos → audio, #218): image → <Picture n>,
//   video → <Video n>, audio → <Audio n>.

/** One role-tagged reference on its way into a manifest. */
export interface ReferenceManifestInput {
  /** Asset slug — the @token name. */
  slug: string;
  /** Prompt-facing alias when present (alias priority); null/absent = none. */
  alias?: string | null;
  /** Canonical role (the REFERENCE_ROLES vocabulary). */
  role: string;
  /** Media kind of the resolved version; null/absent = unknown. */
  media_kind?: string | null;
  /** Version number when pinned/resolved; null/absent = not pinned. */
  version_number?: number | null;
}

/** A compiled manifest entry — one label/slot binding per reference. */
export interface ReferenceManifestEntry {
  /** 1-based position in the compiled (presentation-ordered) manifest. */
  position: number;
  role: string;
  /** Role label ("<Character 1>"); null for the source roles. */
  label: string | null;
  /** Media slot ("<Picture 1>"); null when the media kind is unknown. */
  slot: string | null;
  /** Identity key: alias-when-present else slug (D-0008 decision 3). */
  key: string;
  slug: string;
  alias: string | null;
  version_number: number | null;
  media_kind: string | null;
}

export interface CompiledReferenceManifest {
  entries: ReferenceManifestEntry[];
  /** Deterministic text block; "" when there are no entries. */
  text: string;
}

/** Content roles → their role-label noun (D-0019). */
const ROLE_LABELS: Record<string, string> = {
  subject: "Subject",
  character: "Character",
  item: "Item",
  outfit: "Outfit",
  location: "Location",
  style: "Style",
  motion: "Motion",
};

/** Source roles — no role label; the media slot is their expression. */
const SOURCE_ROLES = new Set(["reference", "video", "audio"]);

/** Media kind → slot noun (D-0019). */
const SLOT_LABELS: Record<string, string> = {
  image: "Picture",
  video: "Video",
  audio: "Audio",
};

/** Presentation order of job inputs (images → videos → audio), #218. */
const MEDIA_KIND_RANK: Record<string, number> = { image: 0, video: 1, audio: 2 };

const MANIFEST_HEADER =
  "Reference label manifest (deterministic — use these labels verbatim for the " +
  "referenced content; do not invent competing subject definitions or renumber):";

function mediaRank(kind: string | null): number {
  if (!kind) return 3;
  return MEDIA_KIND_RANK[kind] ?? 3;
}

function entryLine(entry: ReferenceManifestEntry): string {
  const version = entry.version_number !== null ? `:v${entry.version_number}` : "";
  const alias = entry.alias ? ` (alias "${entry.alias}")` : "";
  const head = entry.label
    ? `${entry.label} = asset \`${entry.slug}${version}\`${alias}`
    : `asset \`${entry.slug}${version}\`${alias}`;
  const slot = entry.slot ? `, slot: ${entry.slot}` : "";
  return `- ${head} — role: ${entry.role}${slot}`;
}

/**
 * Compile the ordered role-tagged references into a deterministic label
 * manifest. Inputs may arrive in any order; the manifest numbers labels in
 * presentation order (images → videos → audio, stable within a kind — the
 * same canonicalization composeGenerationReferences applies to job inputs),
 * so the same set of references always compiles to the same manifest.
 */
export function compileReferenceManifest(
  inputs: ReferenceManifestInput[],
): CompiledReferenceManifest {
  if (!Array.isArray(inputs)) {
    throw new Error("reference_compilation: inputs must be an array");
  }
  const validated = inputs.map((input, order) => {
    if (typeof input.slug !== "string" || !input.slug) {
      throw new Error("reference_compilation: every input needs a non-empty slug");
    }
    const role = typeof input.role === "string" ? input.role : "";
    if (!ROLE_LABELS[role] && !SOURCE_ROLES.has(role)) {
      throw new Error(`reference_compilation: unknown role "${role}"`);
    }
    return { input, order };
  });
  // Stable presentation sort: media kind rank first, input order within a kind
  // (Array#sort is stable; the explicit tiebreak keeps the rule readable).
  validated.sort(
    (a, b) =>
      mediaRank(a.input.media_kind ?? null) - mediaRank(b.input.media_kind ?? null) ||
      a.order - b.order,
  );

  const counters = new Map<string, number>();
  const nextIn = (family: string): number => {
    const n = (counters.get(family) ?? 0) + 1;
    counters.set(family, n);
    return n;
  };

  const entries: ReferenceManifestEntry[] = validated.map(({ input }, index) => {
    const role = input.role;
    const label = ROLE_LABELS[role] ? `<${ROLE_LABELS[role]} ${nextIn(`role:${role}`)}>` : null;
    const mediaKind = input.media_kind ?? null;
    const slot = mediaKind && SLOT_LABELS[mediaKind]
      ? `<${SLOT_LABELS[mediaKind]} ${nextIn(`slot:${mediaKind}`)}>`
      : null;
    const alias = input.alias ?? null;
    return {
      position: index + 1,
      role,
      label,
      slot,
      key: alias || input.slug,
      slug: input.slug,
      alias,
      version_number: input.version_number ?? null,
      media_kind: mediaKind,
    };
  });

  return {
    entries,
    text: entries.length === 0 ? "" : [MANIFEST_HEADER, ...entries.map(entryLine)].join("\n"),
  };
}
