/**
 * The compliance gate on a scene plan.
 *
 * This is the cheapest place in the whole pipeline to catch a defect and the
 * most expensive one to skip: past this point a plan becomes narration, and
 * narration becomes a 1080p file with the mistake burned into it. A published
 * video is replaced, not edited — every link and share points at the old one.
 *
 * No network and no database: everything here is pure. Run with `npm run test:video`.
 */
import { checkPlan, narrationChars, parsePlan, repairInstruction, type PlanPolicy, type VideoPlan } from "@/lib/video/plan";
import { NEUTRAL_PROFILE } from "@/lib/content/editorial";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const STEPS = ["open", "upload", "set-author", "run", "step-through", "open-export"];

const policy = (over: Partial<PlanPolicy> = {}): PlanPolicy => ({
  editorial: NEUTRAL_PROFILE,
  routeStepIds: STEPS,
  forbidMoney: false,
  allowedCtaHosts: ["erp.io", "dev.co"],
  maxNarrationChars: 3000,
  ...over,
});

const plan = (over: Partial<VideoPlan> = {}): VideoPlan => ({
  format: "WALKTHROUGH",
  routeId: "legal-redline",
  routeVersion: 1,
  scenes: [
    { id: "s1", stepIds: ["open", "upload"], narration: "A contract the other side has marked up." },
    { id: "s2", stepIds: ["run", "step-through"], narration: "Every change gets an answer you approve." },
  ],
  title: "Answering the other side's redline",
  description: "How contract review works, end to end.",
  tags: ["legal", "contracts"],
  thumbnailText: "Their redline, answered",
  ctaText: "See it on your own contract",
  ctaUrl: "https://app.erp.io/legal",
  syntheticVoice: true,
  ...over,
});

const codes = (p: VideoPlan, pol = policy()) => checkPlan(p, pol).map((d) => d.code);

// ── A good plan passes ──────────────────────────────────────────────────────
check("a well-formed plan has no defects", checkPlan(plan(), policy()).length === 0, checkPlan(plan(), policy()));
{
  const expected = plan().scenes.reduce((n, sc) => n + sc.narration.trim().length, 0);
  check("narrationChars counts what TTS will bill for", narrationChars(plan()) === expected, narrationChars(plan()));
}

// The default profile bans "very". "Every change gets an answer" must survive it.
check(
  "a banned word is not matched inside an innocent word",
  !codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "Every change gets an answer." }] })).includes("banned_word"),
);
check(
  "a banned phrase is still matched on substring, which is what phrases are for",
  codes(
    plan({ description: "It is a game changer for teams." }),
    policy({ editorial: { ...NEUTRAL_PROFILE, bannedPhrases: ["game changer"] } }),
  ).includes("banned_word"),
);

// ── Structure ───────────────────────────────────────────────────────────────
check("an empty plan is refused", codes(plan({ scenes: [] })).includes("no_scenes"));
check(
  "a scene that says nothing is refused",
  codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "   " }] })).includes("empty_narration"),
);
check(
  "narrating a step the route does not define is refused",
  codes(plan({ scenes: [{ id: "s1", stepIds: ["nope"], narration: "x" }] })).includes("unknown_step"),
);
check(
  "going backwards through the recording is refused, because the renderer will not reorder footage",
  codes(
    plan({
      scenes: [
        { id: "s1", stepIds: ["run"], narration: "later" },
        { id: "s2", stepIds: ["open"], narration: "earlier" },
      ],
    }),
  ).includes("step_out_of_order"),
);
check(
  "narrating several steps in route order is fine",
  !codes(plan({ scenes: [{ id: "s1", stepIds: ["open", "upload", "run"], narration: "fine" }] })).includes(
    "step_out_of_order",
  ),
);

// ── Figures on screen ───────────────────────────────────────────────────────
check(
  "a figure in an on-screen callout is refused: a number in a frame carries no source",
  codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "ok", callout: "40% faster" }] })).includes(
    "figure_in_callout",
  ),
);
check(
  "a figure in the thumbnail is refused for the same reason",
  codes(plan({ thumbnailText: "Save 12 hours" })).includes("figure_in_thumbnail"),
);
check(
  "a callout with no figure is fine",
  !codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "ok", callout: "Tracked changes, answered" }] })).includes(
    "figure_in_callout",
  ),
);

// ── Money, for the brands that forbid it ────────────────────────────────────
for (const money of ["$4,000 a month", "USD 4000", "4,000 dollars", "€20 per seat"]) {
  check(
    `money is refused where the brand forbids it: "${money}"`,
    codes(
      plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: `It costs ${money}.` }] }),
      policy({ forbidMoney: true }),
    ).includes("money_forbidden"),
  );
}
check(
  "the same narration passes for a brand that does publish figures",
  !codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "It costs $4,000." }] })).includes("money_forbidden"),
);
check(
  "money in the title is caught too, not just in narration",
  codes(plan({ title: "Cut $50,000 from your legal spend" }), policy({ forbidMoney: true })).includes("money_forbidden"),
);

// ── The workspace's own rules ───────────────────────────────────────────────
check(
  "a banned word from the workspace's editorial profile is refused",
  codes(
    plan({ description: "A seamless experience." }),
    policy({ editorial: { ...NEUTRAL_PROFILE, bannedWords: ["seamless"] } }),
  ).includes("banned_word"),
);
check(
  "a required disclaimer missing from the description is refused",
  codes(plan(), policy({ requiredDisclaimer: "Not legal advice." })).includes("missing_disclaimer"),
);
check(
  "the disclaimer present satisfies it",
  !codes(
    plan({ description: "How it works. Not legal advice." }),
    policy({ requiredDisclaimer: "Not legal advice." }),
  ).includes("missing_disclaimer"),
);

// ── Destinations ────────────────────────────────────────────────────────────
check("a CTA to an unapproved host is refused", codes(plan({ ctaUrl: "https://example.com/x" })).includes("cta_not_allowed"));
check("a subdomain of an approved host is allowed", !codes(plan({ ctaUrl: "https://app.erp.io/legal" })).includes("cta_not_allowed"));
check("a host that merely ends with the approved one is still refused", codes(plan({ ctaUrl: "https://noterp.io/x" })).includes("cta_not_allowed"));
check("a malformed CTA url is refused rather than thrown on", codes(plan({ ctaUrl: "not a url" })).includes("cta_not_allowed"));

// ── Platform limits ─────────────────────────────────────────────────────────
check("a title past YouTube's limit is refused", codes(plan({ title: "x".repeat(101) })).includes("title_too_long"));
check("thumbnail text too long to read at gallery size is refused", codes(plan({ thumbnailText: "x".repeat(43) })).includes("thumbnail_text_too_long"));
check(
  "narration past the TTS budget is refused before synthesis, not after",
  codes(plan({ scenes: [{ id: "s1", stepIds: ["open"], narration: "x".repeat(3001) }] })).includes("narration_too_long"),
);

// ── Every defect at once ────────────────────────────────────────────────────
{
  // A repair round that fixed one defect per pass would cost a model call per
  // defect, which is the lesson the article pipeline already learned.
  const bad = plan({ title: "x".repeat(101), thumbnailText: "Save 90%", ctaUrl: "https://example.com" });
  const found = checkPlan(bad, policy());
  check("all defects come back at once, not just the first", found.length >= 3, found.map((d) => d.code));
  check("a scene-level defect names its scene", checkPlan(
    plan({ scenes: [{ id: "s7", stepIds: ["open"], narration: "ok", callout: "40%" }] }),
    policy(),
  ).some((d) => d.sceneId === "s7"));
}

// ── Reading a plan off a tool call ──────────────────────────────────────────
// strict:true is set, and the payload is still not trusted: this estate has
// seen an array field arrive as a bare string and a required field vanish, all
// with stop_reason "tool_use" and nothing in the logs.
{
  const fb = { routeId: "legal-redline", routeVersion: 1 };
  const good = {
    scenes: [{ id: "s1", stepIds: ["open"], narration: "Hello." }],
    title: "T", description: "D", tags: ["a"], thumbnailText: "TT", ctaText: "Go", ctaUrl: "https://erp.io",
  };
  check("a well-formed tool call parses", parsePlan(good, fb)?.scenes.length === 1);

  check("nothing at all is refused, not thrown on", parsePlan(null, fb) === null);
  check("a bare string instead of an object is refused", parsePlan("scenes", fb) === null);
  check(
    "a bare value where an array was asked for is tolerated, not crashed on",
    parsePlan({ ...good, tags: "legal" }, fb)?.tags.join() === "legal",
  );
  check(
    "a scene whose stepIds arrived as a bare string still parses",
    parsePlan({ ...good, scenes: [{ id: "s1", stepIds: "open", narration: "x" }] }, fb)?.scenes[0].stepIds.join() === "open",
  );
  check(
    "a submission with no scenes is treated as not submitted, not as a short video",
    parsePlan({ ...good, scenes: [] }, fb) === null,
  );
  check(
    "scenes that are all silent are treated as a serialisation failure",
    parsePlan({ ...good, scenes: [{ id: "s1", stepIds: ["open"], narration: "  " }] }, fb) === null,
  );
  check(
    "a missing route falls back to the one the run was given, rather than an empty string",
    parsePlan({ ...good, routeId: undefined }, fb)?.routeId === "legal-redline",
  );
  check(
    "an unknown format falls back to WALKTHROUGH rather than being passed through",
    parsePlan({ ...good, format: "SOMETHING" }, fb)?.format === "WALKTHROUGH",
  );
  check(
    "the model does not get to decide the synthetic-voice disclosure",
    parsePlan({ ...good, syntheticVoice: false }, fb)?.syntheticVoice === true,
  );
  check(
    "a scene with no id is given one rather than colliding on empty string",
    parsePlan({ ...good, scenes: [{ stepIds: ["open"], narration: "x" }, { stepIds: ["run"], narration: "y" }] }, fb)
      ?.scenes.map((sc) => sc.id).join() === "s1,s2",
  );
}

// ── The repair round ────────────────────────────────────────────────────────
{
  const defects = checkPlan(plan({ title: "x".repeat(101), ctaUrl: "https://example.com" }), policy());
  const instruction = repairInstruction(defects);
  check("the repair instruction names every defect by code", defects.every((d) => instruction.includes(d.code)), instruction);
  check("the repair instruction asks for the COMPLETE plan, not a patch", instruction.includes("COMPLETE"));
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
